import { createLemon } from '../src/lemon.mjs';
import { buildSnapshot, atomicJson } from '../src/sync.mjs';
import { snapshotPath } from '../src/config.mjs';
const snapshot = await buildSnapshot(createLemon(process.env.LEMON_AGI_TOKEN), { earliest: process.env.LEMON_EARLIEST_DATE || '2024-11-01' });
await atomicJson(snapshotPath, snapshot);
console.log(JSON.stringify({ dataAsOf: snapshot.anchorDate, products: snapshot.products.length, rows: snapshot.prices.length }));
