const normalize = value => String(value || '').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '').replace(/双j/g, '2j');
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
const gradePattern = /\d+(?:a|j)(?![a-z])/g;
const dateInShanghai = clock => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date(clock()));

export function productQuery(text) {
  return String(text || '').trim().replace(/^(?:请|帮我|我要|我想|查一下|查询|查找|搜索|查|搜)+/g, '')
    .replace(/[，,、\s]*(?:成本价?|配店价|配送价|零售价|售价|价格|多少钱|多钱|价钱).*$/u, '').trim();
}

export function retailPriceForProduct(snapshot, product) {
  const retail = snapshot.retail;
  if (!retail || retail.branchNum !== 3) return null;
  // A parent item may also have activity, livestream and packaging variants.
  // Only an exact sales-code match may supply the store's selling price.
  const matches = retail.rows.filter(row => row.num === product.num && String(row.code) === String(product.code));
  matches.sort((a, b) => String(b.lastEditTime || '').localeCompare(String(a.lastEditTime || '')));
  return matches[0] || null;
}

export function retailPriceText(snapshot, product) {
  const row = retailPriceForProduct(snapshot, product);
  if (!row || row.price == null || !Number.isFinite(Number(row.price))) return '玉泉路店售价：未查到对应销售代码的售价';
  if (Number(row.price) === 0) return '玉泉路店售价：系统返回0，待核实';
  return `玉泉路店售价：${row.price}元/${row.unit}${row.saleCeased ? '（系统标记停售）' : ''}`;
}

export function matchProductQuery(query, names, code = '') {
  const q = normalize(query);
  if (!q) return false;
  if (String(code) === String(query).trim()) return true;
  const normalizedNames = names.filter(Boolean).map(normalize);
  const queryGrades = q.match(gradePattern) || [];
  const productGrades = new Set(normalizedNames.flatMap(name => name.match(gradePattern) || []));
  // Grade values are hard constraints: 3A must never become 4A or 13A.
  if (queryGrades.some(grade => !productGrades.has(grade))) return false;
  if (normalizedNames.some(name => name.includes(q))) return true;
  const words = [...segmenter.segment(q.replace(gradePattern, ' '))]
    .filter(part => part.isWordLike)
    .map(part => normalize(part.segment))
    .filter(Boolean);
  if (!words.length) return queryGrades.length > 0;
  return words.every(word => normalizedNames.some(name => name.includes(word)));
}

export function hasRequiredAttributes(query, names) {
  const q = normalize(query);
  const joined = names.filter(Boolean).map(normalize);
  const grades = q.match(gradePattern) || [];
  const actual = new Set(joined.flatMap(name => name.match(gradePattern) || []));
  if (grades.some(value => !actual.has(value))) return false;
  for (const choices of [['脱脂', '低脂', '全脂'], ['无糖', '低糖']]) {
    const required = choices.filter(word => q.includes(word));
    if (required.some(word => !joined.some(name => name.includes(word)))) return false;
  }
  return true;
}

export function createProductEngine(snapshot, now = () => Date.now(), semanticSearch = null) {
  const sessions = new Map();
  const days = [...new Set(snapshot.shipments.map(row => row.date))].sort().reverse();
  const products = new Map(snapshot.products.map(row => [row.num, row]));
  const retailTime = snapshot.retail?.queriedAt ? new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date(snapshot.retail.queriedAt)) : null;
  const footer = `\n\n配店数据截至：${snapshot.anchorDate}（管理中心）。` + (retailTime ? `\n玉泉路店（3）售价查询：${retailTime}；口径：应用标准售价。` : '');
  const help = '请输入商品名称、用途或代码，例如：车厘子、苹果、3A榴莲、给榴莲吸油的纸。\n优先搜索昨日发货商品，没有匹配再向前查；列表直接展示各商品的最近配店价。' + footer;
  async function find(query, before) {
    const q = normalize(query);
    if (!q) return null;
    let semanticScores = null;
    // An older literal product identity takes priority over a newer semantic
    // neighbour. Otherwise a named variety can be replaced by another variety.
    const hasLiteral = [...products.values()].some(p => hasRequiredAttributes(query, [p.name, ...(p.aliases || [])]) && matchProductQuery(query, [p.name, ...(p.aliases || [])], p.code));
    if (semanticSearch && !hasLiteral) {
      const ranking = (await semanticSearch(query)).filter(rank => {
        const p = products.get(rank.num);
        return p && hasRequiredAttributes(query, [p.name]);
      });
      const top = ranking[0]?.score || 0;
      const bestEmbedding = Math.max(0, ...ranking.map(rank => rank.embeddingScore || 0));
      const cutoff = Math.max(0.60, top - 0.12);
      semanticScores = new Map(ranking.filter(rank => rank.score >= cutoff && (rank.embeddingScore || 0) >= bestEmbedding - 0.06).slice(0, 5).map(rank => [rank.num, rank.score]));
    }
    for (const date of days) {
      if (before && date >= before) continue;
      const seen = new Set();
      const hits = [];
      for (const row of snapshot.shipments) {
        if (row.date !== date || seen.has(row.num)) continue;
        const product = products.get(row.num);
        if (!product) continue;
        const names = [product.name, row.name, ...(product.aliases || [])];
        if (!hasRequiredAttributes(query, names)) continue;
        const literal = matchProductQuery(query, names, product.code);
        if (!literal && !semanticScores?.has(product.num)) continue;
        seen.add(row.num);
        const shipmentPrice = snapshot.prices.find(price => price.num === product.num && price.date === date);
        hits.push({ ...product, spec: shipmentPrice?.spec || product.spec, displayUnit: shipmentPrice?.unit, semanticMatch: !literal, semanticScore: semanticScores?.get(product.num) || 0, date });
      }
      hits.sort((a, b) => Number(b.code === query) - Number(a.code === query) || Number(a.semanticMatch) - Number(b.semanticMatch) || b.semanticScore - a.semanticScore);
      if (hits.length) return { query, date, hits, page: 0, expires: now() + 15 * 60000 };
    }
    return null;
  }
  function candidateText(session) {
    const start = session.page * 5;
    const shown = session.hits.slice(start, start + 5);
    const yesterday = new Date(new Date(dateInShanghai(now) + 'T00:00:00Z').getTime() - 86400000).toISOString().slice(0, 10);
    const when = session.date === yesterday ? `昨日（${session.date}）` : `${session.date}（较近日期无匹配）`;
    return `${when}匹配到${session.hits.length}款：\n` + shown.map((p, i) => {
      const record = latestPrice(p.num, session.date);
      const retail = retailPriceForProduct(snapshot, p);
      const presentation = presentPrices(record, retail);
      const price = presentation.shipping?.display || '基本单价尚未读取';
      const selling = retail && Number(retail.price) > 0 && presentation.selling ? `玉泉路售价：${presentation.selling.display}${retail.saleCeased ? '（停售）' : ''}` : retail && Number(retail.price) === 0 ? '玉泉路售价：系统返回0，待核实' : '玉泉路售价：未查到';
      return `${start + i + 1}. ${p.name}${p.semanticMatch ? '（语义相近）' : ''}\n配店价：${price}\n${selling}${presentation.mixedUnits && Number(retail?.price) > 0 ? '\n换算信息不足，保留各自单位。' : ''}`;
    }).join('\n\n') + '\n\n回复序号查看原始价格、规格、换算依据和单据详情；也可回复“继续查历史”。' + (session.hits.length > start + 5 ? '\n回复“下一页”查看更多。' : '') + footer;
  }
  function latestPrice(num, date) {
    const records = snapshot.prices.filter(row => row.num === num && row.date === date && Number(row.quantity) > 0);
    records.sort((a, b) => b.time.localeCompare(a.time) || b.order.localeCompare(a.order, undefined, { numeric: true }));
    return records[0];
  }
  function priceText(product, date) {
    const latest = latestPrice(product.num, date);
    if (!latest) return `已确认：${product.name}（${product.code}）。\n${date}有发货记录，但对应有效单据价格尚未载入，暂不报价。` + footer;
    const different = latest.variantCount > 1;
    const retail = retailPriceForProduct(snapshot, product);
    const presentation = presentPrices(latest, retail);
    const selling = retail && Number(retail.price) > 0 && presentation.selling ? `折合玉泉路售价：${presentation.selling.display}` : retailPriceText(snapshot, product);
    const actualRate = Number(latest.useRate) > 0 && latest.basicUnit ? `\n单据实际换算：1${latest.unit}=${latest.useRate}${latest.basicUnit}` : '';
    return `商品详情：${product.name}\n商品代码：${product.code}\n折合配店价：${presentation.shipping?.display || '基本单价尚未读取'}\n${selling}\n系统基本单价：${latest.basicPrice == null ? '未读取' : latest.basicPrice + '元/' + latest.basicUnit}\n原始配送单价：${latest.price}元/${latest.unit}\n${retailPriceText(snapshot, product).replace('玉泉路店售价：','原始玉泉路售价：')}\n原始规格：${latest.spec || '单据未填写'}${actualRate}${presentation.basis.length ? '\n' + presentation.basis.join('\n') : ''}\n调出日期：${latest.date}\n单据审核时间：${latest.time}\n配送中心：管理中心\n调入门店：${latest.targetName}\n来源单号：${latest.order}` + (different ? '\n说明：该日存在多个价格或规格，此处展示最后审核的一笔正向调出记录，适用门店见上。' : '') + footer;
  }
  async function handle(text, conversationKey) {
    const raw = String(text || '').trim();
    if (!raw || raw.length > 160) return '请输入160字以内的商品名称或代码。';
    if (!snapshot.validThrough || dateInShanghai(now) > snapshot.validThrough) return `发货数据已过期，正在等待刷新，暂不报价。数据截至${snapshot.anchorDate}。`;
    if (/^(测试|test|连接测试)$/i.test(raw)) return '连接测试成功 ✅\n可以查询商品价格了，发送名称、简称或用途，首条回复直接展示商品和价格。' + footer;
    if (/^(帮助|help|你好|开始)$/i.test(raw)) return help;
    let session = sessions.get(conversationKey);
    if (session && session.expires < now()) { sessions.delete(conversationKey); session = null; }
    if (/^(取消|重来|重新查询)$/.test(raw)) { sessions.delete(conversationKey); return help; }
    if (/^(继续查历史|查历史|更多历史)$/.test(raw)) {
      if (!session) return '请先输入商品关键词，再查询更早记录。';
      const older = await find(session.query, session.date);
      if (!older) return `在${snapshot.startDate}至${session.date}之前的已载入发货记录中，没有更早匹配。` + footer;
      sessions.set(conversationKey, older); return candidateText(older);
    }
    if (/^(下一页|更多)$/.test(raw)) {
      if (!session) return help;
      if ((session.page + 1) * 5 >= session.hits.length) return '已到最后一页，请回复候选序号或输入新关键词。';
      session.page++; return candidateText(session);
    }
    let selection;
    const isConfirmation = /^(确认|是|无误|正确|就这个)$/.test(raw);
    if (session) {
      selection = session.hits.find(p => p.code === raw);
      const ordinal = raw.match(/^(?:选|选择|第)?\s*([1-9]\d*)\s*(?:个|款|项)?$/);
      if (!selection && ordinal && raw.length <= 3) selection = session.hits[Number(ordinal[1]) - 1];
      if (isConfirmation && session.hits.length === 1) selection = session.hits[0];
      if (selection) { session.expires = now() + 15 * 60000; return priceText(selection, session.date); }
      if (isConfirmation) return '当前有多个候选，请回复具体序号或商品代码。';
      if (ordinal && raw.length <= 3) return `请选择1至${session.hits.length}之间的序号。`;
    } else if (isConfirmation || /^[1-9]\d{0,2}$/.test(raw)) {
      return '没有待确认的候选，或候选已过期。请重新输入商品名称。';
    }
    const query = productQuery(raw).replace(/(?:的)?(?:最新)?(?:什么价|多少元|多少|报价)[？?。！!]*$/g, '').trim();
    const found = await find(query);
    if (!found) { sessions.delete(conversationKey); return `在${snapshot.startDate}至${snapshot.anchorDate}的已载入发货商品中，没有找到“${query || raw}”。请换简称或商品代码；这不代表完整商品档案中不存在该商品。` + footer; }
    sessions.set(conversationKey, found); return candidateText(found);
  }
  return { handle };
}
import { presentPrices } from './product-price-units.mjs';

