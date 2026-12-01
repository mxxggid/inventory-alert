const allowed = new Set([
  'nhsoft.report.ai.purchasegrossanalysis.find',
  'nhsoft.ama.ai.transfer.out.order.find',
  'nhsoft.base.ai.item.find',
  'nhsoft.retail.ai.branchitem.realprice.find',
]);
export function createLemon(token, transport = fetch) {
  if (!token) throw new Error('LEMON_AGI_TOKEN is required');
  const floors = new Map();
  return async function call(ability, body) {
    if (!allowed.has(ability)) throw new Error('Unsupported read endpoint');
    let request = { ...body };
    const floor = floors.get(ability);
    if (floor && request.last_edit_time && request.last_edit_time < floor) request.last_edit_time = floor;
    for (let attempt = 0; attempt < 2; attempt++) {
    let res;
    try {
      res = await transport('https://cloud.nhsoft.cn/agi/api/' + ability, {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(request), signal: AbortSignal.timeout(60000), redirect: 'error',
      });
    } catch { throw new Error('LEMON_NETWORK_ERROR'); }
    if (!res.ok) throw new Error('LEMON_HTTP_' + res.status);
    let value;
    try { value = await res.json(); } catch { throw new Error('LEMON_INVALID_JSON'); }
    if (value.code === 10310217 && attempt === 0 && request.last_edit_time) {
      // The upstream retention boundary moves across months. Only adapt an
      // incremental-price query to the explicit server-provided boundary;
      // never guess a recent date or silently shift shipment history windows.
      const match = String(value.msg || '').match(/最早可查询时间[:：]\s*(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::(\d{2}))?/);
      const minimum = match && `${match[1]} ${match[2]}:${match[3] || '00'}`;
      const parsed = minimum && new Date(minimum.replace(' ', 'T') + 'Z');
      if (minimum && Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 19) === minimum.replace(' ', 'T') && minimum > request.last_edit_time) {
        floors.set(ability, minimum);
        request = { ...request, last_edit_time: minimum };
        continue;
      }
    }
    if (value.code !== 0 || value.result == null) throw new Error('LEMON_CODE_' + String(value.code) + ':' + ability);
    return value.result;
    }
  };
}
