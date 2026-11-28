// Synthetic products/prices only. No production export or customer records.
export const now = Date.parse('2026-11-28T04:00:00Z');
export function snapshot() {
  return {
    anchorDate: '2026-11-27', startDate: '2026-11-21', validThrough: '2026-11-28',
    products: [
      { num: 1, code: '001', name: '3A-金枕榴莲', spec: '8公斤/件', category: '榴莲', aliases: [] },
      { num: 2, code: '002', name: '4A-金枕榴莲', spec: '9公斤/件', category: '榴莲', aliases: [] },
      { num: 3, code: '003', name: '「耗材」榴莲肉吸油纸', spec: '500张/包', category: '耗材', aliases: [] },
      { num: 4, code: '004', name: '进口车厘子（双J）', spec: '5公斤/件', category: '车厘子', aliases: [] },
      { num: 5, code: '005', name: '全脂牛奶', spec: '1盒/盒', category: '牛奶', aliases: [] },
    ],
    shipments: [{ num: 1, date: '2026-11-24' }, { num: 2, date: '2026-11-24' }, { num: 3, date: '2026-11-27' }, { num: 4, date: '2026-11-27' }, { num: 5, date: '2026-11-27' }],
    prices: [
      { num: 1, date: '2026-11-24', basicPrice: 75.76, basicUnit: '公斤', price: 125.01, unit: '件', spec: '8公斤/件', useRate: 1.65, quantity: 3.3, time: '2026-11-23 23:00:00', order: 'SAMPLE10', targetName: '测试门店甲', variantCount: 2 },
      { num: 2, date: '2026-11-24', basicPrice: 80, basicUnit: '公斤', price: 800, unit: '件', quantity: 10, time: '2026-11-23 23:00:00', order: 'SAMPLE11' },
      { num: 3, date: '2026-11-27', basicPrice: 20, basicUnit: '包', price: 20, unit: '包', quantity: 1, time: '2026-11-26 23:00:00', order: 'SAMPLE12' },
      { num: 4, date: '2026-11-27', basicPrice: 120, basicUnit: '公斤', price: 600, unit: '件', quantity: 5, time: '2026-11-26 23:00:00', order: 'SAMPLE13' },
    ],
    retail: { branchNum: 3, queriedAt: '2026-11-28T03:55:00Z', rows: [
      { num: 1, code: '001', unit: '公斤', basicUnit: '公斤', useRate: 1, price: 116 },
      { num: 1, code: '001-activity', unit: '公斤', price: 9.9 },
      { num: 3, code: '003', unit: '包', price: 0 },
    ] },
  };
}
