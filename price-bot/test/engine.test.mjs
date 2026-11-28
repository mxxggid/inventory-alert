import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createProductEngine, matchProductQuery, hasRequiredAttributes, retailPriceForProduct } from '../src/product-bot-engine.mjs';
import { snapshot, now } from './fixtures.mjs';

test('abbreviations, NFKC and grades preserve identity', () => {
  for (const q of ['3a榴莲', '3 A榴莲', '３Ａ榴莲', '榴莲3a']) {
    assert.ok(matchProductQuery(q, ['3A-金枕榴莲']));
    assert.ok(!matchProductQuery(q, ['4A-金枕榴莲']));
    assert.ok(!matchProductQuery(q, ['13A-金枕榴莲']));
  }
  assert.ok(matchProductQuery('2j车厘子', ['进口车厘子（双J）']));
  assert.ok(!hasRequiredAttributes('脱脂奶', ['全脂牛奶']));
});
test('list shows both prices, fallback date, details and per-person selection', async () => {
  const bot = createProductEngine(snapshot(), () => now);
  const text = await bot.handle('3a榴莲', 'alice');
  assert.match(text, /2026-11-24（较近日期无匹配）/);
  assert.match(text, /配店价：37.88元\/斤/);
  assert.match(text, /玉泉路售价：58.00元\/斤/);
  assert.doesNotMatch(text, /来源单号：/);
  assert.match(await bot.handle('1', 'bob'), /没有待确认/);
  const details = await bot.handle('1', 'alice');
  assert.match(details, /系统基本单价：75.76元\/公斤/);
  assert.match(details, /原始配送单价：125.01元\/件/);
  assert.match(details, /来源单号：SAMPLE10/);
  assert.match(details, /调入门店：测试门店甲/);
});
test('hybrid semantic matches are labelled and cannot override grade/sugar/fat', async () => {
  const bot = createProductEngine(snapshot(), () => now, async () => [
    { num: 3, score: .95, embeddingScore: .8 },
    { num: 2, score: .94, embeddingScore: .8 },
    { num: 5, score: .96, embeddingScore: .8 },
  ]);
  assert.match(await bot.handle('给榴莲吸油的纸', 'a'), /榴莲肉吸油纸（语义相近）/);
  assert.doesNotMatch(await bot.handle('3a榴莲', 'b'), /4A-金枕榴莲/);
  assert.match(await bot.handle('脱脂奶', 'c'), /没有找到/);
});
test('retail matches exact code; zero/missing and expired snapshots do not invent prices', async () => {
  const s = snapshot();
  assert.equal(retailPriceForProduct(s, s.products[0]).price, 116);
  assert.equal(retailPriceForProduct(s, { num: 1, code: 'absent' }), null);
  const bot = createProductEngine(s, () => now);
  assert.match(await bot.handle('吸油纸', 'a'), /系统返回0，待核实/);
  assert.match(await bot.handle('4a榴莲', 'a'), /玉泉路售价：未查到/);
  assert.match(await createProductEngine(s, () => now + 86400000).handle('榴莲', 'a'), /发货数据已过期/);
});
