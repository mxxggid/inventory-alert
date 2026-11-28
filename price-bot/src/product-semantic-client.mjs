import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

export async function createSemanticRetriever() {
  const python = process.env.PRICE_BOT_PYTHON || 'python3';
  const worker = spawn(python, ['-u', fileURLToPath(new URL('./product-semantic-worker.py', import.meta.url))], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const pending = new Map();
  let alive = true;
  const cache = new Map();
  let resolveReady, rejectReady;
  const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  const timeout = setTimeout(() => { rejectReady(new Error('Semantic model startup timed out')); worker.kill(); }, 90000);
  const lines = createInterface({ input: worker.stdout });
  let stderr = '';
  worker.stderr.on('data', data => { stderr = (stderr + data.toString()).slice(-4000); });
  worker.on('error', error => rejectReady(error));
  worker.on('exit', () => {
    alive = false;
    clearTimeout(timeout);
    rejectReady(new Error('Semantic worker exited: ' + stderr));
    for (const item of pending.values()) { clearTimeout(item.timeout); item.reject(new Error('Semantic worker stopped')); }
    pending.clear();
  });
  lines.on('line', line => {
    let value;
    try { value = JSON.parse(line); } catch { return; }
    if (value.event === 'ready') { clearTimeout(timeout); resolveReady(value); return; }
    const item = pending.get(value.id);
    if (!item) return;
    clearTimeout(item.timeout); pending.delete(value.id);
    if (value.error) item.reject(new Error('Semantic query failed'));
    else item.resolve(value.ranking);
  });
  const info = await ready;
  const cleanup = () => worker.kill();
  process.once('exit', cleanup);
  return {
    info,
    get alive() { return alive; },
    async search(query) {
      if (!alive) throw new Error('Semantic worker stopped');
      if (cache.has(query)) return cache.get(query);
      const id = randomUUID();
      const ranking = await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => { pending.delete(id); reject(new Error('Semantic search timed out')); }, 10000);
        pending.set(id, { resolve, reject, timeout });
        worker.stdin.write(JSON.stringify({ id, query }) + '\n');
      });
      if (cache.size >= 200) cache.delete(cache.keys().next().value);
      cache.set(query, ranking);
      return ranking;
    },
    async dispose() {
      process.removeListener('exit', cleanup);
      if (worker.exitCode !== null || worker.signalCode !== null) return;
      const exited = new Promise(resolve => worker.once('exit', resolve));
      worker.kill();
      await exited;
    },
  };
}
