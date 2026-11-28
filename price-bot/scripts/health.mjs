import { readFile } from 'node:fs/promises';
import { statusPath, shanghaiDay } from '../src/config.mjs';
try {
  const state = JSON.parse(await readFile(statusPath, 'utf8'));
  const healthy = state.phase === 'authenticated' && Date.now() - Date.parse(state.lastHeartbeat || state.updated) < 95000 && state.validThrough >= shanghaiDay() && Date.now() - Date.parse(state.retailQueriedAt || '') < 30 * 60000;
  console.log(JSON.stringify({ healthy, phase: state.phase, dataAsOf: state.dataAsOf, retailQueriedAt: state.retailQueriedAt, syncError: state.syncError }));
  if (!healthy) process.exitCode = 1;
} catch { console.error('Status unavailable'); process.exitCode = 1; }
