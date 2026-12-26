/* EVM(+솔라나) 토큰과 디파이 예치 자산을 한 번에 조회하는 서버 함수
 * 환경변수 DEBANK_KEY 가 있으면 디뱅크, 없고 ZERION_KEY 가 있으면 제리온을 쓴다.
 * 키는 서버에만 있고 브라우저로 나가지 않는다.
 */
const { limited } = require('./_limit');

const memo = {};
async function once(key, hours, load) {
  const m = memo[key];
  if (m && Date.now() - m.t < hours * 3600e3) return m.v;
  const v = await load();
  memo[key] = { t: Date.now(), v };
  return v;
}

async function getJSON(url, headers) {
  const r = await fetch(url, { headers, signal: AbortSignal.timeout(25000) });
  if (!r.ok) {
    const e = new Error('HTTP ' + r.status);
    e.status = r.status;
    throw e;
  }
  return r.json();
}

// ── 제리온: 토큰 + 디파이를 한 번에 돌려준다 ──
async function zerion(address, key) {
  const headers = { accept: 'application/json', authorization: 'Basic ' + Buffer.from(key + ':').toString('base64') };
  const base = 'https://api.zerion.io/v1';
  const chains = await once('zerion-chains', 24, async () => {
    const j = await getJSON(base + '/chains/', headers);
    const map = {};
    for (const c of j.data) map[c.id] = { id: c.id === 'solana' ? 0 : parseInt(c.attributes.external_id, 16), name: c.attributes.name, logo: c.attributes.icon?.url };
    return map;
  });
  const items = [];
  let url = `${base}/wallets/${address}/positions/?filter[positions]=no_filter&currency=usd&filter[trash]=only_non_trash&sort=value`;
  for (let page = 0; url && page < 5; page++) {
    const j = await getJSON(url, headers);
    for (const p of j.data || []) {
      const a = p.attributes, f = a.fungible_info || {};
      const chainKey = p.relationships?.chain?.data?.id;
      const c = chains[chainKey] || { id: 0, name: chainKey };
      const sign = a.position_type === 'loan' ? -1 : 1;
      const impl = (f.implementations || []).find((x) => x.chain_id === chainKey);
      items.push({
        chainId: c.id, chainKey, chainName: c.name, chainLogo: c.logo,
        symbol: f.symbol, name: f.name, logo: f.icon?.url,
        amount: sign * (a.quantity?.float || 0),
        price: a.price || null,
        change: a.changes?.percent_1d ?? undefined,
        kind: a.position_type === 'wallet' ? 'token' : a.position_type === 'staked' ? 'stake' : 'defi',
        protocol: a.position_type === 'wallet' ? undefined : [a.protocol, { loan: '대출', reward: '보상', deposit: '예치', locked: '잠금', staked: '스테이킹', investment: '투자' }[a.position_type]].filter(Boolean).join(' '),
        address: a.position_type === 'wallet' ? impl?.address?.toLowerCase() || 'native' : undefined,
      });
    }
    url = j.links?.next;
  }
  return { provider: '제리온', items, chainIds: Object.values(chains).map((c) => c.id).filter(Boolean), hyperliquid: false };
}

// ── 디뱅크 ──
async function debank(address, key) {
  const headers = { accept: 'application/json', AccessKey: key };
  const base = 'https://pro-openapi.debank.com/v1';
  const chains = await once('debank-chains', 24, async () => {
    const list = await getJSON(base + '/chain/list', headers);
    return Object.fromEntries(list.map((c) => [c.id, { id: c.community_id, name: c.name, logo: c.logo_url }]));
  });
  const [tokens, protocols, apps] = await Promise.all([
    getJSON(`${base}/user/all_token_list?id=${address}&is_all=false`, headers),
    getJSON(`${base}/user/all_complex_protocol_list?id=${address}`, headers),
    getJSON(`${base}/user/complex_app_list?id=${address}`, headers).catch(() => null),
  ]);
  const where = (id) => { const c = chains[id] || { name: id }; return { chainId: c.id || 0, chainKey: id, chainName: c.name, chainLogo: c.logo }; };
  const items = tokens.map((t) => ({
    ...where(t.chain), symbol: t.optimized_symbol || t.display_symbol || t.symbol, name: t.name, logo: t.logo_url, amount: t.amount, price: t.price || null,
    change: Number.isFinite(t.price_24h_change) ? t.price_24h_change * 100 : undefined, kind: 'token', address: /^0x/.test(t.id) ? t.id.toLowerCase() : 'native',
  }));
  const addPositions = (list, place) => {
    for (const p of list || []) for (const it of p.portfolio_item_list || []) for (const t of it.asset_token_list || []) {
      items.push({ ...place(p), symbol: t.optimized_symbol || t.symbol, name: t.name, logo: t.logo_url, amount: t.amount, price: t.price || null,
        kind: /stak/i.test(it.name) ? 'stake' : 'defi', protocol: `${p.name} ${t.amount < 0 ? '대출' : it.name}` });
    }
  };
  addPositions(protocols, (p) => where(p.chain));
  addPositions(apps, (p) => ({ chainId: 0, chainKey: /hyperliquid/i.test(p.id + p.name) ? 'hyperliquid' : 'app:' + p.id, chainName: p.name, chainLogo: p.logo_url }));
  return { provider: '디뱅크', items, chainIds: Object.values(chains).map((c) => c.id).filter(Boolean), hyperliquid: !!apps };
}

module.exports = async (req, res) => {
  const address = String(new URL(req.url, 'http://x').searchParams.get('address') || '');
  const isEvm = /^0x[0-9a-fA-F]{40}$/.test(address);
  const isSol = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address);
  const { DEBANK_KEY, ZERION_KEY } = process.env;
  const send = (code, body) => { res.statusCode = code; res.setHeader('content-type', 'application/json; charset=utf-8'); res.end(JSON.stringify(body)); };
  if (!isEvm && !isSol) return send(400, { message: '주소 형식이 맞지 않습니다' });
  // 디뱅크는 솔라나를 지원하지 않는다
  const run = DEBANK_KEY && isEvm ? () => debank(address, DEBANK_KEY) : ZERION_KEY ? () => zerion(address, ZERION_KEY) : null;
  if (!run) return send(isEvm ? 501 : 200, isEvm ? { code: 'NO_KEY', message: 'API 키가 설정되지 않았습니다' } : { provider: '', items: [], chainIds: [] });
  if (limited(req, 'evm', 20)) return send(429, { message: '조회가 너무 잦습니다. 1분 뒤 다시 시도하세요' });
  try {
    const data = await run();
    // 같은 주소를 5분 안에 다시 조회하면 저장된 응답을 써서 무료 한도를 아낀다
    res.setHeader('cache-control', 'public, s-maxage=300, stale-while-revalidate=600');
    send(200, data);
  } catch (e) {
    const s = e.status;
    const message = s === 429 || s === 402 ? '오늘 무료 조회 한도를 모두 썼습니다' : s === 401 || s === 403 ? 'API 키가 올바르지 않습니다' : s === 503 || s === 202 ? '처음 조회하는 주소라 데이터를 준비 중입니다' : '데이터 제공사 응답 오류 ' + (s || '');
    send(s === 503 || s === 202 ? 503 : s === 429 || s === 402 ? 429 : 502, { message });
  }
};
