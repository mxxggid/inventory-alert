const allowed = new Set([
  'nhsoft.report.ai.purchasegrossanalysis.find',
  'nhsoft.ama.ai.transfer.out.order.find',
  'nhsoft.base.ai.item.find',
  'nhsoft.retail.ai.branchitem.realprice.find',
]);
export function createLemon(token, transport = fetch) {
  if (!token) throw new Error('LEMON_AGI_TOKEN is required');
  return async function call(ability, body) {
    if (!allowed.has(ability)) throw new Error('Unsupported read endpoint');
    let res;
    try {
      res = await transport('https://cloud.nhsoft.cn/agi/api/' + ability, {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body), signal: AbortSignal.timeout(60000), redirect: 'error',
      });
    } catch { throw new Error('LEMON_NETWORK_ERROR'); }
    if (!res.ok) throw new Error('LEMON_HTTP_' + res.status);
    let value;
    try { value = await res.json(); } catch { throw new Error('LEMON_INVALID_JSON'); }
    if (value.code !== 0 || value.result == null) throw new Error('LEMON_CODE_' + String(value.code));
    return value.result;
  };
}
