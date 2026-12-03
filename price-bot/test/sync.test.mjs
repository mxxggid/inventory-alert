import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSnapshot, collectPrices, fetchRetail } from '../src/sync.mjs';
import { createLemon } from '../src/lemon.mjs';
import { now } from './fixtures.mjs';
const order = (id, time, price, quantity = 1) => ({ out_order_fid: id, out_branch_num: 99, state_code: 3, business_date: '2026-11-27 00:00:00', audit_time: time, branch_name: '合成测试门店', items: [{ item_num: 1, item_code: '001', basic_price: price, item_unit: '公斤', unit_price: 111, use_unit: '件', out_quantity: quantity }] });
test('latest positive row, numeric tie break, no average and null prices kept', () => {
  const orders = [order('S9', '2026-11-26 23:00:00', 10), order('S10', '2026-11-26 23:00:00', 75.76), order('S11', '2026-11-27 01:00:00', 1, -1)];
  const eligible = new Set(['1:2026-11-27']);
  const [row] = collectPrices([...orders, ...orders], eligible, '2026-11-21', '2026-11-27');
  assert.equal(row.basicPrice, 75.76); assert.equal(row.order, 'S10'); assert.equal(row.variantCount, 2);
  orders.push(order('S12', '2026-11-27 02:00:00', null));
  assert.equal(collectPrices(orders, eligible, '2026-11-21', '2026-11-27')[0].basicPrice, null);
});
test('sync uses operation dates, advance-night audits, real prices and exact spec codes', async () => {
  const calls = [];
  const call = async (ability, body) => {
    calls.push({ ability, body });
    if (ability.includes('purchasegross')) return { total_count: 1, rows: [{ item_num: 1, item_code: '001', item_name: '测试品', out_amount: 1, bizday: '2026-11-27' }] };
    if (ability.includes('out.order')) return [order('S1', '2026-11-26 23:00:00', 75.76)];
    if (ability.includes('base.ai')) return { content: [{ item_num: 1, item_category: { category_name: '测试分类' } }] };
    return [{ branch_num: 3, item_num: 1, branch_item_regular_real_price: 116, branch_item_regular_price: 0, pos_variant: { spec_code: '001', item_code: 'parent', spec_unit: '公斤', item_unit: '公斤', spec_rate: 1 } }];
  };
  const s = await buildSnapshot(call, { now });
  assert.equal(s.anchorDate, '2026-11-27'); assert.equal(s.validThrough, '2026-11-28');
  assert.equal(s.products[0].category, '测试分类'); assert.equal(s.prices[0].basicPrice, 75.76);
  assert.equal(s.retail.rows[0].code, '001'); assert.equal(s.retail.rows[0].price, 116);
  assert.equal(calls[0].body.date_type, '操作时间');
  assert.equal(s.startDate, '2026-10-29');
  assert.equal(calls.find(c => c.ability.includes('out.order')).body.date_start, '2026-10-28');
});
test('truncation, missing documents and API permission failures fail whole refresh', async () => {
  const report = { total_count: 1, rows: [{ item_num: 1, item_code: '001', item_name: '测试品', out_amount: 1, bizday: '2026-11-27' }] };
  const call = async a => a.includes('purchasegross') ? report : a.includes('out.order') ? [] : { content: [] };
  await assert.rejects(buildSnapshot(call, { now }), /COVERAGE_INCOMPLETE/);
  await assert.rejects(buildSnapshot(async () => ({ total_count: 2, rows: [] }), { now }), /TRUNCATED/);
  await assert.rejects(createLemon('FAKE', async () => ({ ok: true, json: async () => ({ code: 10007, msg: 'not logged' }) }))('nhsoft.base.ai.item.find', {}), /LEMON_CODE_10007/);
  await assert.rejects(createLemon('FAKE')('nhsoft.ama.ai.transfer.out.order.save', {}), /Unsupported/);
});
test('retail never falls back from absent grade spec code to parent code', async () => {
  const r = await fetchRetail(async () => [{ branch_num: 3, item_num: 1, item_grade_num: 2, pos_variant: { item_code: 'parent', spec_num: 99 } }], [1]);
  assert.equal(r.rows[0].code, '');
});
