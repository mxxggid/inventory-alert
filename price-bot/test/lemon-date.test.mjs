import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLemon } from '../src/lemon.mjs';
const ability = 'nhsoft.retail.ai.branchitem.realprice.find';
const response = value => ({ ok: true, json: async () => value });
test('moving server date boundary is retried and cached across price chunks and month rollover', async () => {
  const seen = []; let minimum = '2024-12-01 00:00:00';
  const client = createLemon('FAKE', async (_, init) => {
    const body = JSON.parse(init.body); seen.push(body);
    return response(body.last_edit_time < minimum ? { code: 10310217, msg: '查询时间超出当前用户可查询范围，最早可查询时间:' + minimum.replace(' ', 'T') } : { code: 0, result: [] });
  });
  const body = { branch_nums: [3], item_nums: [1], last_edit_time: '2024-11-01 00:00:00' };
  assert.deepEqual(await client(ability, body), []);
  assert.equal(seen.length, 2); assert.equal(seen[1].last_edit_time, minimum);
  await client(ability, body); assert.equal(seen.length, 3);
  minimum = '2025-01-01 00:00:00'; await client(ability, body);
  assert.equal(seen.length, 5); assert.equal(seen[4].last_edit_time, minimum);
  assert.equal(body.last_edit_time, '2024-11-01 00:00:00');
  assert.deepEqual(seen[4].item_nums, [1]);
});
test('invalid date, permission failure and repeated date refusal never silently truncate queries', async () => {
  for (const msg of ['日期无效', '最早可查询时间:2025-02-30T00:00']) {
    let count = 0; const call = createLemon('FAKE', async () => { count++; return response({ code: 10310217, msg }); });
    await assert.rejects(call(ability, {last_edit_time:'2024-11-01 00:00:00'}), /LEMON_CODE_10310217/); assert.equal(count, 1);
  }
  let count = 0;
  const call = createLemon('FAKE', async () => { count++; return response({ code: 10310217, msg:'最早可查询时间:2024-12-01T00:00' }); });
  await assert.rejects(call(ability, {last_edit_time:'2024-11-01 00:00:00'}), /LEMON_CODE_10310217/); assert.equal(count, 2);
  await assert.rejects(call('nhsoft.ama.ai.transfer.out.order.find', {date_start:'2024-11-01'}), /LEMON_CODE_10310217/); assert.equal(count, 3);
});
