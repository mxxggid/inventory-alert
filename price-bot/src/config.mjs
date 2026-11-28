import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
export const root = fileURLToPath(new URL('../', import.meta.url));
export const dataDir = resolve(process.env.PRICE_BOT_DATA || resolve(root, 'data'));
export const snapshotPath = resolve(dataDir, 'product-bot-snapshot.json');
export const statusPath = resolve(dataDir, 'status.json');
export const shanghaiDay = (time = Date.now()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date(time));
export const shiftDay = (day, amount) => new Date(Date.parse(day + 'T00:00:00Z') + amount * 86400000).toISOString().slice(0, 10);
