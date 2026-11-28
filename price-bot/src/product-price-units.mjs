const aliases = new Map([['kg','公斤'],['千克','公斤'],['g','克'],['市斤','斤']]);
const weightInJin = new Map([['吨',2000],['公斤',2],['斤',1],['克',0.002],['两',0.1]]);
const canonical = unit => {
  const text = String(unit || '').normalize('NFKC').trim().toLowerCase();
  return aliases.get(text) || text;
};
export function formatPrice(value) {
  const amount = Number(value);
  if (amount > 0 && amount < 0.005) return amount.toFixed(8).replace(/0+$/, '').replace(/\.$/, '');
  return new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false }).format(amount);
}
function present(value, unit, factor = 1, target = unit) {
  if (value == null || !Number.isFinite(Number(value)) || Number(value) < 0 || !unit || !(factor > 0)) return null;
  const price = Number(value) / factor;
  return { price, unit: target, display: `${formatPrice(price)}元/${target}`, originalUnit: unit, factor, converted: unit !== target };
}

export function presentPrices(shipment, retail) {
  const basis = [];
  // basicPrice/item_unit are the authoritative pair. The shipment's common
  // unit_price, use_rate and archive specification never reconstruct this.
  const basicUnit = canonical(shipment?.basicUnit);
  const basicFactor = weightInJin.get(basicUnit) || 1;
  const shipping = present(shipment?.basicPrice, basicUnit, basicFactor, weightInJin.has(basicUnit) ? '斤' : basicUnit);
  if (shipping?.converted) basis.push(`配店换算：系统基本单价÷${basicFactor}；1${basicUnit}=${basicFactor}斤`);

  // Retail has its own sales-unit price. Only its own documented spec rate
  // can rebase that price; never borrow the distribution conversion rate.
  const sellingUnit = canonical(retail?.unit);
  const retailBasicUnit = canonical(retail?.basicUnit);
  const retailRate = Number(retail?.useRate);
  let selling;
  if (retailBasicUnit && retailBasicUnit !== sellingUnit && retailRate > 0 && Number.isFinite(retailRate)) {
    const massFactor = weightInJin.get(retailBasicUnit) || 1;
    selling = present(retail?.price, sellingUnit, retailRate * massFactor, weightInJin.has(retailBasicUnit) ? '斤' : retailBasicUnit);
    if (selling?.converted) basis.push(`门店换算：1${sellingUnit}=${retailRate}${retailBasicUnit}${massFactor !== 1 ? '=' + Number((retailRate * massFactor).toPrecision(12)) + '斤' : ''}`);
  } else {
    const factor = weightInJin.get(sellingUnit) || 1;
    selling = present(retail?.price, sellingUnit, factor, weightInJin.has(sellingUnit) ? '斤' : sellingUnit);
    if (selling?.converted) basis.push(`门店换算：1${sellingUnit}=${factor}斤`);
  }
  return { shipping, selling, basis, usesBasicPrice: true, mixedUnits: !!(shipping && selling && shipping.unit !== selling.unit) };
}
