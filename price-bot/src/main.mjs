import { readFile, mkdir } from 'node:fs/promises';
import { randomUUID, createHash } from 'node:crypto';
import WebSocket from 'ws';
import { createProductEngine } from './product-bot-engine.mjs';
import { createSemanticRetriever } from './product-semantic-client.mjs';
import { createLemon } from './lemon.mjs';
import { buildSnapshot, fetchRetail, atomicJson } from './sync.mjs';
import { dataDir, snapshotPath, statusPath, shanghaiDay, shiftDay } from './config.mjs';

for (const key of ['WECOM_BOT_ID', 'WECOM_BOT_SECRET', 'LEMON_AGI_TOKEN']) {
  if (!process.env[key]) throw new Error('Missing environment variable: ' + key);
}
process.env.PRICE_BOT_DATA = dataDir;
await mkdir(dataDir, { recursive: true, mode: 0o700 });
const call = createLemon(process.env.LEMON_AGI_TOKEN);
const earliest = process.env.LEMON_EARLIEST_DATE || '2024-11-01';
const log = (event, fields = {}) => console.log(JSON.stringify({ time: new Date().toISOString(), event, ...fields }));
const state = { pid: process.pid, phase: 'starting', received: 0, repliesAccepted: 0, accessManagedBy: 'wecom' };
let snapshot, engine, semantic, stopped = false, refreshing = false, loadingModel = false, heartbeat, refreshTimer, ws;
const saveStatus = () => atomicJson(statusPath, { ...state, updated: new Date().toISOString() });
const fingerprint = value => createHash('sha256').update(JSON.stringify(value.products)).digest('hex');
async function activate(next) {
  const changed = !snapshot || fingerprint(next) !== fingerprint(snapshot);
  // The worker and engine must use the same product ordering/identities.
  if (changed) {
    // Release the old ONNX sessions before loading another copy on 2GB hosts.
    engine = null;
    loadingModel = true;
    try {
      await semantic?.dispose();
      semantic = await createSemanticRetriever();
    } finally { loadingModel = false; }
  }
  snapshot = next;
  engine = createProductEngine(snapshot, () => Date.now(), query => semantic.search(query));
  Object.assign(state, { dataAsOf: next.anchorDate, validThrough: next.validThrough, productCount: next.products.length,
    retailQueriedAt: next.retail?.queriedAt, semanticModel: semantic.info.model });
}
async function refresh(force = false) {
  if (refreshing || stopped) return;
  refreshing = true;
  try {
    let next;
    if (force || !snapshot || snapshot.anchorDate !== shiftDay(shanghaiDay(), -1) || Date.now() - Date.parse(snapshot.refreshedAt || 0) > 6 * 3600000) {
      log('shipment_sync_started');
      next = await buildSnapshot(call, { earliest, log });
    } else {
      next = { ...snapshot, retail: await fetchRetail(call, snapshot.products.map(p => p.num), earliest) };
    }
    await atomicJson(snapshotPath, next);
    if (stopped) return;
    await activate(next);
    state.lastSync = new Date().toISOString(); delete state.syncError;
    log('sync_complete', { products: next.products.length, dataAsOf: next.anchorDate });
  } catch (error) {
    // Errors contain only controlled codes; no HTTP response body or token.
    state.syncError = error.message; log('sync_failed', { code: error.message });
    if (!snapshot) throw error;
  } finally { refreshing = false; await saveStatus(); }
}
try { const saved = JSON.parse(await readFile(snapshotPath, 'utf8')); await activate(saved); }
catch { await refresh(true); }

function stop(reason, code = 1) {
  if (stopped) return;
  stopped = true; state.phase = reason; log(reason);
  clearInterval(heartbeat); clearInterval(refreshTimer);
  semantic?.dispose();
  try { ws?.close(); } catch {}
  void saveStatus().finally(() => setTimeout(() => process.exit(code), 100));
  setTimeout(() => process.exit(code), 2000).unref();
}
process.on('SIGINT', () => stop('stopped', 0));
process.on('SIGTERM', () => stop('stopped', 0));
process.on('uncaughtException', () => stop('uncaught_exception'));
process.on('unhandledRejection', () => stop('unhandled_rejection'));
const queues = new Map(), seen = new Set(), pending = new Map();
ws = new WebSocket('wss://openws.work.weixin.qq.com', { handshakeTimeout: 20000 });
const authId = 'aibot_subscribe_' + randomUUID();
let authenticated = false, lastPong = Date.now();
const authTimeout = setTimeout(() => stop('authentication_timeout'), 20000);
const send = (cmd, reqId, body) => {
  if (ws.readyState !== WebSocket.OPEN) throw new Error('WEBSOCKET_CLOSED');
  ws.send(JSON.stringify({ cmd, headers: { req_id: reqId }, ...(body ? { body } : {}) }));
};
ws.on('open', () => {
  state.phase = 'authenticating';
  send('aibot_subscribe', authId, { bot_id: process.env.WECOM_BOT_ID, secret: process.env.WECOM_BOT_SECRET });
});
ws.on('message', async data => {
  let frame;
  try { frame = JSON.parse(String(data)); } catch { return; }
  const reqId = frame.headers?.req_id;
  if (!frame.cmd && reqId === authId) {
    clearTimeout(authTimeout);
    if (frame.errcode !== 0) return stop('authentication_failed');
    authenticated = true; state.phase = 'authenticated'; log('authenticated'); await saveStatus();
    heartbeat = setInterval(() => {
      if (!loadingModel && !semantic.alive) return stop('semantic_worker_stopped');
      if (Date.now() - lastPong > 95000) return stop('heartbeat_timeout');
      send('ping', 'ping_' + randomUUID());
    }, 30000);
    refreshTimer = setInterval(() => { void refresh(); }, 15 * 60000);
    void refresh();
    return;
  }
  if (!frame.cmd && reqId?.startsWith('ping_')) {
    if (frame.errcode === 0) { lastPong = Date.now(); state.lastHeartbeat = new Date().toISOString(); await saveStatus(); }
    return;
  }
  if (!frame.cmd && pending.has(reqId)) {
    clearTimeout(pending.get(reqId)); pending.delete(reqId);
    if (frame.errcode === 0) { state.repliesAccepted++; log('reply_accepted'); }
    else log('reply_rejected', { code: frame.errcode });
    return;
  }
  if (frame.cmd === 'aibot_event_callback') {
    if (frame.body?.event?.eventtype === 'disconnected_event') stop('replaced_by_another_connection');
    return;
  }
  if (frame.cmd !== 'aibot_msg_callback' || !authenticated || !reqId) return;
  const body = frame.body || {}, msgId = body.msgid || reqId;
  if (seen.has(msgId)) return;
  seen.add(msgId); if (seen.size > 2000) seen.delete(seen.values().next().value);
  if (body.msgtype !== 'text') return;
  state.received++;
  const key = body.from?.userid ? `${body.chatid || 'single'}:${body.from.userid}` : null;
  const previous = queues.get(key) || Promise.resolve();
  const task = previous.catch(() => {}).then(async () => {
    let content;
    try {
      const retailAge = Date.now() - Date.parse(snapshot.retail?.queriedAt || '');
      if (!engine) content = '商品数据正在更新，请稍后重新输入商品名称。';
      else if (key) content = await engine.handle(body.text?.content, key);
      else content = '未识别到会话，请重新输入商品名称。';
      if ((!Number.isFinite(retailAge) || retailAge > 30 * 60000) && /玉泉路(?:店)?售价：.*元\//.test(content)) content += '\n提示：门店售价刷新延迟，上方售价以标注的查询时间为准。';
    } catch { content = '本次查询处理失败，请重新输入商品关键词。'; log('query_failed'); }
    if (stopped || ws.readyState !== WebSocket.OPEN) return;
    pending.set(reqId, setTimeout(() => { pending.delete(reqId); log('reply_ack_timeout'); }, 8000));
    send('aibot_respond_msg', reqId, { msgtype: 'stream', stream: { id: 'stream_' + randomUUID(), finish: true, content } });
  });
  queues.set(key, task);
  try { await task; } finally { if (queues.get(key) === task) queues.delete(key); }
});
ws.on('error', () => stop('network_error'));
ws.on('close', () => stop('disconnected'));
await saveStatus();
