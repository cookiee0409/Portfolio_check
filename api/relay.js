/* 브라우저에서 직접 부를 수 없는 공개 API를 대신 호출한다.
 * 아무 주소나 부르지 못하도록 아래에 적힌 곳과 기능만 허용한다.
 */
const { limited } = require('./_limit');

const TARGETS = {
  // 카르다노
  koios: (path, body) => /^(address_info|account_info|account_assets|address_assets|tip)$/.test(path) && ['https://api.koios.rest/api/v1/' + path, path === 'tip' ? null : body],
  // 업비트 (한글 코인 이름)
  upbit: (path) => path === 'market/all' && ['https://api.upbit.com/v1/market/all', null],
  // 비트텐서 스테이킹
  taomarketcap: (path) => /^accounts\/coldkey-stakes\/[1-9A-HJ-NP-Za-km-z]{46,50}\/$/.test(path) && ['https://api.taomarketcap.com/public/v1/' + path, null],
  // 솔라나
  solana: (path, body) => {
    const ok = path === 'getBalance' || path === 'getTokenAccountsByOwner' || (path === 'getProgramAccounts' && body?.[0] === 'Stake11111111111111111111111111111111111111');
    return ok && ['https://api.mainnet-beta.solana.com', { jsonrpc: '2.0', id: 1, method: path, params: body }];
  },
};

module.exports = async (req, res) => {
  const send = (code, body) => { res.statusCode = code; res.setHeader('content-type', 'application/json; charset=utf-8'); res.end(typeof body === 'string' ? body : JSON.stringify(body)); };
  if (req.method !== 'POST') return send(405, { message: 'POST만 가능합니다' });
  if (limited(req, 'relay', 90)) return send(429, { message: '조회가 너무 잦습니다' });
  const { target, path, body } = req.body || {};
  if (JSON.stringify(body || '').length > 4000) return send(413, { message: '요청이 너무 큽니다' });
  const hit = Object.hasOwn(TARGETS, String(target)) && TARGETS[target](String(path), body);
  if (!hit) return send(400, { message: '허용되지 않은 요청입니다' });
  const [url, payload] = hit;
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(18000), headers: { accept: 'application/json', 'content-type': 'application/json' }, ...(payload ? { method: 'POST', body: JSON.stringify(payload) } : {}) });
    send(r.ok ? 200 : r.status, await r.text());
  } catch {
    send(502, { message: '대상 서버가 응답하지 않습니다' });
  }
};
