import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const FEISHU = 'https://open.feishu.cn/open-apis';
const LEMON = 'https://cloud.nhsoft.cn/agi/api/nhsoft.ama.ai.inventory.find';
const BRANCH = 99;
const PAGE_SIZE = 200;
const CHECKED_AT = '最近成功检查时间';
const DELIVERY = '通知状态';

class Refused extends Error {}
class NotConnected extends Error {}
const PRECONNECT_ERRORS = new Set([
  'ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH',
  'EHOSTUNREACH', 'UND_ERR_CONNECT_TIMEOUT',
]);

async function request(url, { body, token, form = false } = {}) {
  let res;
  try {
    res = await fetch(url, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined && !form ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body === undefined ? undefined : form ? new URLSearchParams(body) : JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
      redirect: 'error',
    });
  } catch (error) {
    // Only classify known pre-connection failures as safe to retry.
    if (PRECONNECT_ERRORS.has(error?.cause?.code)) {
      throw new NotConnected('连接未建立');
    }
    throw new Error('连接失败或请求超时');
  }
  try {
    return { ok: res.ok, status: res.status, data: await res.json() };
  } catch {
    throw new Error(`HTTP ${res.status}，未返回可识别的 JSON`);
  }
}

function checked(result, label) {
  if (!result.ok || result.data?.code !== 0) {
    const code = result.data?.code;
    throw new Error(`${label}失败（HTTP ${result.status}，业务码 ${Number.isInteger(code) ? code : '未知'}）`);
  }
  return result.data;
}

function identifier(value, label) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(value)) {
    throw new Error(`${label}缺失或格式不正确`);
  }
  return value;
}

export class Feishu {
  constructor(config) {
    this.config = config;
  }

  async token() {
    if (this.accessToken && Date.now() < this.refreshAt) return this.accessToken;
    const data = checked(await request('https://accounts.feishu.cn/oauth/v3/token', {
      form: true,
      body: {
        grant_type: 'client_credentials',
        client_id: this.config.feishuAppId,
        client_secret: this.config.feishuSecret,
      },
    }), '飞书应用鉴权');
    if (!data.access_token) throw new Error('飞书没有返回访问令牌');
    this.accessToken = data.access_token;
    this.refreshAt = Date.now() + Math.max(0, Number(data.expires_in || 0) - 120) * 1000;
    return this.accessToken;
  }

  async tableEndpoint() {
    const url = new URL(this.config.feishuUrl);
    const [, kind, id] = url.pathname.split('/');
    if (url.protocol !== 'https:' || !url.hostname.endsWith('.feishu.cn') ||
        !['wiki', 'base'].includes(kind)) throw new Error('需要飞书知识库或多维表格链接');
    let appToken = identifier(id, '飞书文档标识');
    const table = identifier(url.searchParams.get('table'), '飞书数据表标识');
    const token = await this.token();
    if (kind === 'wiki') {
      const result = checked(await request(`${FEISHU}/wiki/v2/spaces/get_node?token=${appToken}`,
        { token }), '读取飞书知识库节点');
      const node = result.data?.node;
      if (node?.obj_type !== 'bitable') throw new Error('该知识库节点不是多维表格');
      appToken = identifier(node.obj_token, '多维表格标识');
    }
    return `${FEISHU}/bitable/v1/apps/${appToken}/tables/${table}`;
  }

  async setupFields() {
    const endpoint = `${await this.tableEndpoint()}/fields`;
    const token = await this.token();
    const fields = new Map();
    const seen = new Set();
    let cursor;
    do {
      const query = new URLSearchParams({ page_size: '100' });
      if (cursor) query.set('page_token', cursor);
      const { data } = checked(await request(`${endpoint}?${query}`, { token }), '读取飞书字段');
      if (!Array.isArray(data?.items) || typeof data.has_more !== 'boolean') {
        throw new Error('飞书字段列表格式不正确');
      }
      for (const field of data.items) fields.set(field.field_name, field.type);
      cursor = data.has_more ? identifier(data.page_token, '飞书字段分页标识') : null;
      if (cursor && seen.has(cursor)) throw new Error('飞书字段分页标识重复');
      seen.add(cursor);
    } while (cursor);

    for (const [name, type] of [[CHECKED_AT, 5], [DELIVERY, 1]]) {
      if (fields.has(name) && fields.get(name) !== type) {
        throw new Error(`飞书字段「${name}」已存在，字段类型不匹配`);
      }
    }
    if (!fields.has(CHECKED_AT)) {
      checked(await request(endpoint, { token, body: {
        field_name: CHECKED_AT, type: 5,
        property: { date_formatter: 'yyyy-MM-dd HH:mm', auto_fill: false },
      } }), `创建飞书字段「${CHECKED_AT}」`);
    }
    if (!fields.has(DELIVERY)) {
      checked(await request(endpoint, { token, body: { field_name: DELIVERY, type: 1 } }),
        `创建飞书字段「${DELIVERY}」`);
    }
  }

  async records() {
    const endpoint = `${await this.tableEndpoint()}/records`;
    const token = await this.token();
    const records = [];
    const seen = new Set();
    let cursor;
    do {
      const query = new URLSearchParams({ page_size: '100' });
      if (cursor) query.set('page_token', cursor);
      const result = checked(await request(`${endpoint}?${query}`, { token }), '读取飞书表格记录');
      const data = result.data;
      if (!data || typeof data.has_more !== 'boolean' || !Array.isArray(data.items ?? [])) {
        throw new Error('飞书表格响应格式不正确');
      }
      records.push(...(data.items ?? []).map(record => ({
        ...record.fields,
        recordId: identifier(record.record_id, '飞书记录标识'),
      })));
      cursor = data.has_more ? identifier(data.page_token, '飞书分页标识') : null;
      if (cursor && seen.has(cursor)) throw new Error('飞书分页标识重复');
      seen.add(cursor);
    } while (cursor);
    return { records, endpoint };
  }

  async updateStatuses(endpoint, updates) {
    for (let start = 0; start < updates.length; start += 100) {
      const records = updates.slice(start, start + 100);
      const result = checked(await request(`${endpoint}/batch_update`, {
        token: await this.token(), body: { records },
      }), '回写飞书状态');
      if (result.data?.records?.length !== records.length) {
        throw new Error('飞书返回的状态更新数量与请求不一致');
      }
    }
  }
}

async function inventory(code, token) {
  const rows = [];
  for (let page = 1; page <= 50; page++) {
    const data = checked(await request(LEMON, { token, body: {
      keyword: code, branch_nums: [BRANCH], exclude_zero_inventory: false,
      page_number: page, page_size: PAGE_SIZE,
    } }), '乐檬库存查询');
    if (!Array.isArray(data.result)) throw new Error('乐檬没有返回库存列表');
    rows.push(...data.result.filter(row =>
      String(row.item_code) === code && Number(row.branch_num) === BRANCH));
    if (data.result.length < PAGE_SIZE) return rows;
  }
  throw new Error('乐檬库存查询超出分页上限');
}

function cell(value) {
  if (Array.isArray(value)) {
    return value.map(part => typeof part === 'string' ? part : part?.text ?? '').join('').trim();
  }
  return ['string', 'number', 'boolean'].includes(typeof value) ? String(value).trim() : '';
}

function numeric(value) {
  const text = cell(value);
  return /^-?(?:\d+(?:\.\d+)?|\.\d+)$/.test(text) && Number.isFinite(Number(text))
    ? Number(text) : NaN;
}

function compareStock(items, unit, limit) {
  const baseUnit = cell(items[0].item_unit);
  if (!baseUnit || items.some(item => cell(item.item_unit) !== baseUnit)) {
    throw new Error('乐檬返回的基本单位缺失或不一致');
  }
  const baseQuantity = items.reduce((sum, item) => sum + numeric(item.inventory_amount), 0);
  if (!Number.isFinite(baseQuantity)) throw new Error('库存数量无效');
  if (baseUnit === unit) return { display: `${baseQuantity} ${unit}`, low: baseQuantity < limit };

  // The inventory API returns basic units. Only use explicit pack sizes.
  const factors = items.map(item => {
    const match = /^(?:一|1)件([1-9][0-9]*)(盒|袋)$/.exec(
      cell(item.item_spec).normalize('NFKC').replace(/\s+/g, ''),
    );
    return match && match[2] === baseUnit ? Number(match[1]) : NaN;
  });
  const factor = factors[0];
  if (unit !== '件' || !Number.isSafeInteger(factor) || factors.some(value => value !== factor)) {
    throw new Error(`乐檬基本单位「${baseUnit}」无法按统一包装规格换算成「${unit}」`);
  }
  const baseLimit = limit * factor;
  if (!Number.isFinite(baseLimit)) throw new Error('换算后的警戒值无效');
  const quantity = baseQuantity / factor;
  const rounded = Number(quantity.toFixed(3));
  const display = `${rounded === quantity ? '' : '约 '}${rounded} 件（${baseQuantity} ${baseUnit}，${factor} ${baseUnit}/件）`;
  const tolerance = Number.EPSILON * Math.max(Math.abs(baseQuantity), baseLimit) * 2;
  return { display, low: baseLimit - baseQuantity > tolerance };
}

class AlertState {
  constructor(filename) {
    if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true });
    this.db = new DatabaseSync(filename);
    this.db.exec(`PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS low_stock (
        code TEXT PRIMARY KEY, status TEXT NOT NULL
      )`);
    this.get = this.db.prepare('SELECT status FROM low_stock WHERE code = ?');
    this.claim = this.db.prepare("INSERT OR IGNORE INTO low_stock VALUES (?, 'uncertain')");
    this.sent = this.db.prepare("UPDATE low_stock SET status = 'sent' WHERE code = ?");
    this.clear = this.db.prepare('DELETE FROM low_stock WHERE code = ?');
  }
}

export async function checkRound(records, lookup, { state, send, onStatus, log = console.log } = {}) {
  const rows = records.filter(row => /^(是|启用|true|1)$/i.test(cell(row['是否启用'])));
  const counts = new Map();
  for (const row of rows) {
    const code = cell(row['商品编码']);
    counts.set(code, (counts.get(code) ?? 0) + 1);
  }
  log(`飞书记录 ${records.length} 条，启用 ${rows.length} 条`);
  let issues = 0;
  for (const row of rows) {
    const code = cell(row['商品编码']);
    const limit = numeric(row['警戒库存']);
    const unit = cell(row['单位']);
    const members = [...new Set(cell(row['提醒成员']).split(/[\s,，;；、]+/).filter(Boolean))];
    let status;
    let checkedAt;
    let delivery;
    try {
      if (!code || counts.get(code) !== 1 || !unit || !Number.isFinite(limit) || limit < 0) {
        throw new Error('配置无效，检查商品编码是否为空或重复、警戒值及单位');
      }
      const items = await lookup(code);
      if (!items.length) throw new Error('管理中心没有返回该商品的库存记录');
      const stock = compareStock(items, unit, limit);
      status = stock.low ? '报警' : '正常';
      checkedAt = Date.now();
      const title = cell(row['商品名称']) || cell(items[0].item_name) || code;
      const message = `【库存预警】管理中心｜${title}（${code}）\n库存 ${stock.display}，低于警戒值 ${limit} ${unit}。请跟进补货。`;
      const prefix = `${code} ${title}：库存 ${stock.display}，警戒值 ${limit} ${unit}`;
      if (!stock.low) {
        state?.clear.run(code);
        if (send) delivery = '无需通知';
        log(`${prefix}｜正常`);
        continue;
      }
      const previous = state?.get.get(code)?.status;
      if (previous) {
        delivery = previous === 'sent' ? '已发送' : '待确认';
        log(`${prefix}｜${delivery === '待确认' ? '上次送达结果不明，请核对群消息' : '持续低库存，跳过重复提醒'}`);
        continue;
      }
      if (onStatus && !send) {
        log(`${prefix}｜报警`);
        continue;
      }
      if (members.some(id => !/^[\w.@-]+$/.test(id) || id.toLowerCase() === '@all')) {
        if (send) delivery = '提醒成员配置有误';
        throw new Error(`低库存，提醒成员需填写有效的企业微信成员 userid，或留空（库存 ${stock.display}，警戒值 ${limit} ${unit}）`);
      }
      if (!send) {
        log(`${prefix}｜${members.length ? '将 @ ' + members.join('、') : '将发送普通群消息'}`);
        continue;
      }
      if (Buffer.byteLength(message) > 2048) throw new Error('告警文本超过企业微信长度限制');
      if (!state.claim.run(code).changes) continue;
      try {
        await send(message, members);
      } catch (error) {
        if (error instanceof Refused) {
          state.clear.run(code);
          delivery = '待重试';
        } else {
          delivery = '待确认';
        }
        throw error;
      }
      state.sent.run(code);
      delivery = '已发送';
      log(`${prefix}｜已发送`);
    } catch (error) {
      issues++;
      log(`${code || '空商品编码'}｜${error.message}`);
    } finally {
      if (status) onStatus?.(row, status, checkedAt, delivery);
    }
  }
  return issues;
}

function sender(webhook) {
  const url = new URL(webhook);
  if (url.origin !== 'https://qyapi.weixin.qq.com' || url.username || url.password ||
      url.pathname !== '/cgi-bin/webhook/send' || !url.searchParams.get('key')) {
    throw new Error('企业微信群机器人的 Webhook 地址无效');
  }
  let nextAt = 0;
  return async (content, mentioned_list) => {
    await sleep(Math.max(0, nextAt - Date.now()));
    let result;
    try {
      const text = mentioned_list.length ? { content, mentioned_list } : { content };
      result = await request(url, { body: { msgtype: 'text', text } });
    } catch (error) {
      if (error instanceof NotConnected) throw new Refused('企微连接未建立，下轮可重试');
      throw new Error('企微发送结果未知，已暂停该商品的重复发送');
    } finally {
      nextAt = Date.now() + 3200;
    }
    const code = result.data?.errcode;
    if (result.ok && code === 0) return;
    if (result.status < 500 && Number.isInteger(code) && code !== 0) {
      throw new Refused(`企微拒绝发送（业务码 ${code}），下轮可重试`);
    }
    throw new Error(`企微发送结果未知（HTTP ${result.status}），已暂停重复发送`);
  };
}

async function main() {
  const [mode, filename = 'settings.json', ...extra] = process.argv.slice(2);
  if (!['--setup-fields', '--preview', '--sync-status', '--send-once', '--watch'].includes(mode) || extra.length) {
    throw new Error('用法：node monitor.mjs --setup-fields|--preview|--sync-status|--send-once|--watch [settings.json]');
  }
  const config = JSON.parse(readFileSync(filename, 'utf8').replace(/^\uFEFF/, ''));
  config.feishuSecret = process.env.FEISHU_APP_SECRET;
  const lemonToken = process.env.LEMON_AGI_TOKEN;
  if (!config.feishuSecret?.trim() || (mode !== '--setup-fields' && !lemonToken?.trim())) {
    throw new Error('请设置 FEISHU_APP_SECRET，库存检查还需要 LEMON_AGI_TOKEN');
  }
  identifier(config.feishuAppId, '飞书 App ID');
  const seconds = config.intervalSeconds ?? 600;
  if (!Number.isSafeInteger(seconds) || seconds < 60 || seconds > 86_400) {
    throw new Error('intervalSeconds 必须是 60 至 86400 的整数');
  }
  const feishu = new Feishu(config);
  if (mode === '--setup-fields') {
    await feishu.setupFields();
    console.log('飞书「最近成功检查时间」和「通知状态」字段已就绪');
    return;
  }
  const send = ['--send-once', '--watch'].includes(mode)
    ? sender(process.env.WECOM_ALERT_WEBHOOK || 'about:blank') : undefined;
  const state = send ? new AlertState(resolve(dirname(filename), config.stateFile ?? 'data/alerts.sqlite')) : undefined;
  try {
    do {
      const started = Date.now();
      try {
        const { records, endpoint } = await feishu.records();
        const updates = [];
        let measured = 0;
        const onStatus = mode === '--preview' ? undefined : (row, status, checkedAt, delivery) => {
          measured++;
          const fields = { [CHECKED_AT]: checkedAt };
          if (cell(row['状态']) !== status) fields['状态'] = status;
          if (delivery !== undefined && cell(row[DELIVERY]) !== delivery) {
            fields[DELIVERY] = delivery;
          }
          updates.push({ record_id: row.recordId, fields });
        };
        const issues = await checkRound(records, code => inventory(code, lemonToken), { send, state, onStatus });
        if (onStatus) {
          await feishu.updateStatuses(endpoint, updates);
          console.log(`飞书状态：已检查 ${measured} 条，回写 ${updates.length} 条，发现 ${issues} 条异常`);
        }
        if (mode !== '--watch' && issues) process.exitCode = 1;
      } catch (error) {
        if (mode !== '--watch') throw error;
        console.error(`本轮未完成：${error.message}`);
      }
      if (mode === '--watch') await sleep(Math.max(1000, seconds * 1000 - (Date.now() - started)));
    } while (mode === '--watch');
  } finally {
    state?.db.close();
  }
}

export { AlertState };

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
