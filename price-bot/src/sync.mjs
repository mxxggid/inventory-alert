import { writeFile, rename, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { shanghaiDay, shiftDay } from './config.mjs';

const chunks = (values, size = 200) => Array.from({ length: Math.ceil(values.length / size) }, (_, i) => values.slice(i * size, (i + 1) * size));
const array = (value, label) => { if (!Array.isArray(value)) throw new Error('INVALID_' + label); return value; };
const valueOrNull = value => value == null || !Number.isFinite(Number(value)) ? null : Number(value);

export async function atomicJson(path, value) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = path + '.' + randomUUID() + '.tmp';
  await writeFile(tmp, JSON.stringify(value), { mode: 0o600 });
  await rename(tmp, path);
}

// Keeps the newest audited positive row, never averages stores and never
// reverses a rounded common-unit price to reconstruct basic_price.
export function collectPrices(orders, eligible, startDate, anchorDate) {
  const selected = new Map(), variants = new Map(), seenOrders = new Set();
  for (const order of orders) {
    if (seenOrders.has(order.out_order_fid)) continue;
    seenOrders.add(order.out_order_fid);
    const date = String(order.business_date || '').slice(0, 10);
    if (Number(order.out_branch_num) !== 99 || Number(order.state_code) !== 3 || date < startDate || date > anchorDate) continue;
    if (!Array.isArray(order.items) || order.items.length >= 200) throw new Error('ORDER_ITEMS_POSSIBLY_TRUNCATED');
    for (const item of order.items) {
      const num = Number(item.item_num), key = `${num}:${date}`;
      if (!eligible.has(key) || !(Number(item.out_quantity ?? item.quantity) > 0)) continue;
      const row = {
        num, date, quantity: Number(item.out_quantity ?? item.quantity), name: item.item_name,
        price: valueOrNull(item.unit_price), unit: item.use_unit || item.item_unit,
        basicPrice: valueOrNull(item.basic_price), basicUnit: item.item_unit,
        spec: item.item_spec || '', useRate: valueOrNull(item.use_rate),
        time: order.audit_time || '', order: String(order.out_order_fid), targetName: order.branch_name || '',
      };
      if (!row.time || !row.order || row.order === 'undefined') throw new Error('MISSING_ORDER_SOURCE');
      if (!variants.has(key)) variants.set(key, new Set());
      variants.get(key).add(JSON.stringify([row.basicPrice, row.basicUnit, row.spec]));
      const prev = selected.get(key);
      if (!prev || row.time > prev.time || row.time === prev.time && row.order.localeCompare(prev.order, undefined, { numeric: true }) > 0) selected.set(key, row);
    }
  }
  return [...selected.entries()].map(([key, row]) => ({ ...row, variantCount: variants.get(key).size }));
}

export async function fetchRetail(call, nums, earliest = '2024-11-01', now = Date.now()) {
  const rows = [];
  for (const group of chunks(nums)) {
    const result = array(await call('nhsoft.retail.ai.branchitem.realprice.find', {
      branch_nums: [3], item_nums: group, last_edit_time: earliest + ' 00:00:00',
    }), 'RETAIL');
    for (const row of result) {
      if (Number(row.branch_num) !== 3 || !group.includes(Number(row.item_num))) throw new Error('INVALID_RETAIL_SCOPE');
      const v = row.pos_variant || {};
      rows.push({ num: Number(row.item_num), code: String(v.spec_code || (!v.spec_num && !row.item_grade_num ? v.item_code : '') || ''),
        parentCode: v.item_code, gradeNum: row.item_grade_num, specNum: v.spec_num,
        name: v.spec_name || v.item_name, unit: v.spec_unit || v.item_unit,
        basicUnit: v.item_unit, useRate: valueOrNull(v.spec_rate),
        price: valueOrNull(row.branch_item_regular_real_price), configuredPrice: valueOrNull(row.branch_item_regular_price),
        lastEditTime: row.last_edit_time, saleCeased: Boolean(v.spec_sale_cease_flag || v.item_sale_cease_flag),
      });
    }
  }
  return { branchNum: 3, branchName: '咸阳市秦都区玉泉路店', queriedAt: new Date(now).toISOString(), priceBasis: '最终应用标准售价', rows };
}

export async function buildSnapshot(call, { now = Date.now(), earliest = '2024-11-01', log = () => {} } = {}) {
  const today = shanghaiDay(now), anchorDate = shiftDay(today, -1), startDate = shiftDay(anchorDate, -29);
  if (startDate < earliest) throw new Error('QUERY_START_BEFORE_ALLOWED_DATE');
  const report = await call('nhsoft.report.ai.purchasegrossanalysis.find', {
    bizday_start: startDate, bizday_end: anchorDate, branch_nums: [99], summary_types: ['item', 'bizday'],
    date_type: '操作时间', unit_type: '配送单位', deep_index: -1, show_start_end: false,
    show_pos_item_log: false, del_tag: false, query_cf: false, query_zd: false,
  });
  const rows = array(report.rows, 'REPORT');
  if (Number(report.total_count) !== rows.length) throw new Error('REPORT_POSSIBLY_TRUNCATED');
  const products = new Map(), shipments = [], eligible = new Set();
  for (const r of rows) {
    const num = Number(r.item_num), date = String(r.bizday || '').slice(0, 10);
    if (!(Number(r.out_amount) > 0)) continue;
    if (!Number.isInteger(num) || !r.item_code || !r.item_name || date < startDate || date > anchorDate) throw new Error('INVALID_REPORT_ROW');
    const key = `${num}:${date}`;
    if (!eligible.has(key)) shipments.push({ num, name: r.item_name, date });
    eligible.add(key);
    products.set(num, { num, code: String(r.item_code), name: r.item_name, spec: r.item_spec || '', category: r.category_name || '', aliases: r.item_en_name ? [r.item_en_name] : [] });
  }
  const nums = [...products.keys()], orders = [];
  // Use audit dates including the prior night (advance business-date documents).
  // Query creation dates too so older audits modified later remain discoverable.
  for (const date_type of ['审核时间', '制单时间']) {
    let complete = false;
    const pages = new Set();
    for (let page = 1; page <= 10000; page++) {
      const batch = array(await call('nhsoft.ama.ai.transfer.out.order.find', {
        date_start: shiftDay(startDate, -1) < earliest ? earliest : shiftDay(startDate, -1), date_end: today,
        date_type, branch_nums: [99], state_codes: [3], page_number: page, page_size: 100,
      }), 'ORDERS');
      const pageKey = batch.map(r => r.out_order_fid).join(',');
      if (batch.length && pages.has(pageKey)) throw new Error('REPEATED_ORDER_PAGE');
      pages.add(pageKey);
      orders.push(...batch);
      if (page % 5 === 0) log('orders_page', { page, date_type });
      if (batch.length < 100) { complete = true; break; }
    }
    if (!complete) throw new Error('ORDER_PAGINATION_LIMIT');
  }
  for (const group of chunks(nums)) {
    for (let page = 1; ; page++) {
      if (page > 100) throw new Error('ITEM_PAGINATION_LIMIT');
      const result = await call('nhsoft.base.ai.item.find', { item_nums: group, page_number: page, page_size: 200 });
      const items = array(result.content, 'ITEMS');
      for (const item of items) {
        const product = products.get(Number(item.item_num));
        if (!product) throw new Error('INVALID_ITEM_SCOPE');
        product.category = item.item_category?.category_name || product.category;
        if (item.item_en_name) product.aliases = [...new Set([...product.aliases, item.item_en_name])];
      }
      if (items.length < 200) break;
    }
  }
  const prices = collectPrices(orders, eligible, startDate, anchorDate);
  // A missing basic_price stays missing; never manufacture a substitute quote.
  // If whole item/day documents are absent, keep previous complete snapshot.
  if (prices.length !== eligible.size) throw new Error('SHIPMENT_DOCUMENT_COVERAGE_INCOMPLETE');
  const retail = await fetchRetail(call, nums, earliest, now);
  return { version: 1, anchorDate, startDate, validThrough: today, refreshedAt: new Date(now).toISOString(), products: [...products.values()], shipments, prices, retail };
}
