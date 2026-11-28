import { test } from 'node:test';
import assert from 'node:assert/strict';
import { presentPrices } from '../src/product-price-units.mjs';
test('basic price is authoritative; weight and independent retail units', () => {
  const show = (basicPrice, basicUnit) => presentPrices({ basicPrice, basicUnit, price: 9999, unit: '件', useRate: 999, spec: '100公斤/件' }, null).shipping?.display;
  assert.equal(show(75.76, '公斤'), '37.88元/斤');
  assert.equal(show(20, 'KG'), '10.00元/斤');
  assert.equal(show(.02, '克'), '10.00元/斤');
  assert.equal(show(30, '盒'), '30.00元/盒');
  assert.equal(show(12, '斤'), '12.00元/斤');
  assert.equal(show(null, '公斤'), undefined);
  assert.equal(show(-10, '公斤'), undefined);
  assert.notEqual(show(.0001, '个'), '0.00元/个');
  const p = presentPrices({ basicPrice: 20, basicUnit: '公斤', useRate: 5 }, { price: 30, unit: '盒', basicUnit: '公斤', useRate: .5 });
  assert.equal(p.shipping.display, '10.00元/斤');
  assert.equal(p.selling.display, '30.00元/斤');
});
