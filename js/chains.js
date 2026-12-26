/* 주소 인식 + 체인별 잔액 조회
 * 모든 조회 함수는 "자산 목록"을 돌려준다.
 * 자산 1개 = { chain, symbol, amount, kind, priceKey | price, name, protocol, logo }
 *   kind: token(지갑 보유) / stake(스테이킹) / defi(디파이 예치·대출)
 *   priceKey: 시세 조회용 키 (예: coingecko:bitcoin, tron:TR7N...)
 */
(function (root) {
  'use strict';
  const HASH = root.HASH;

  // ───────── 공통 도구 ─────────
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function getJSON(url, body, opt = {}) {
    const { timeout = 12000, retry = 1 } = opt;
    for (let i = 0; ; i++) {
      const c = new AbortController();
      const timer = setTimeout(() => c.abort(), timeout);
      try {
        const r = await fetch(url, {
          signal: c.signal,
          ...(body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
        });
        if (!r.ok) {
          const e = new Error('HTTP ' + r.status);
          e.status = r.status;
          throw e;
        }
        return await r.json();
      } catch (e) {
        const temporary = !e.status || e.status === 429 || e.status >= 500;
        if (i >= retry || !temporary) throw e;
        await sleep(1200 * (i + 1));
      } finally {
        clearTimeout(timer);
      }
    }
  }

  async function rpc(url, method, params, opt) {
    const j = await getJSON(url, { jsonrpc: '2.0', id: 1, method, params }, opt);
    if (j.error) throw new Error(j.error.message || 'RPC 오류');
    return j.result;
  }

  // 여러 주소를 순서대로 시도해서 처음 성공한 결과를 쓴다
  async function firstOk(tasks) {
    let last;
    for (const t of tasks) {
      try { return await t(); } catch (e) { last = e; }
    }
    throw last || new Error('조회 실패');
  }

  // 동시에 n개까지만 실행
  async function pool(list, n, fn) {
    const q = list.slice();
    await Promise.all(Array.from({ length: Math.min(n, q.length) }, async () => {
      while (q.length) await fn(q.shift());
    }));
  }

  const hasServer = () => /^https?:$/.test(root.location ? root.location.protocol : '');
  // 브라우저에서 직접 부를 수 없는 API는 우리 서버 함수(/api/relay)를 거친다
  function relay(target, path, body) {
    if (!hasServer()) return Promise.reject(new Error('배포 후 사용 가능'));
    return getJSON('/api/relay', { target, path, body }, { timeout: 20000, retry: 0 });
  }

  // 큰 정수 문자열 → 소수 (정밀도 손실을 줄이려고 BigInt로 나눈다)
  function units(raw, decimals) {
    if (raw === null || raw === undefined || raw === '') return 0;
    let v;
    try { v = BigInt(raw); } catch { return Number(raw) / 10 ** decimals; }
    const neg = v < 0n;
    if (neg) v = -v;
    const s = v.toString().padStart(decimals + 1, '0');
    const n = Number(s.slice(0, s.length - decimals) + '.' + (s.slice(s.length - decimals) || '0'));
    return neg ? -n : n;
  }
  const toHex = (u8) => Array.from(u8, (b) => b.toString(16).padStart(2, '0')).join('');
  const fromHex = (h) => Uint8Array.from((h.replace(/^0x/, '').match(/../g) || []).map((x) => parseInt(x, 16)));
  const concat = (...a) => {
    const out = new Uint8Array(a.reduce((s, x) => s + x.length, 0));
    let o = 0;
    for (const x of a) { out.set(x, o); o += x.length; }
    return out;
  };
  const leToBig = (u8) => u8.reduceRight((s, b) => (s << 8n) + BigInt(b), 0n);

  // ───────── 주소 인식 ─────────
  const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  const B58_XRP = 'rpshnaf39wBUDNEGHJKLM4PQRST7VWXYZ2bcdeCg65jkm8oFqi1tuvAxyz';
  function b58decode(s, alphabet = B58) {
    let n = 0n;
    for (const ch of s) {
      const i = alphabet.indexOf(ch);
      if (i < 0) return null;
      n = n * 58n + BigInt(i);
    }
    let h = n === 0n ? '' : n.toString(16);
    if (h.length % 2) h = '0' + h;
    let zeros = 0;
    while (zeros < s.length && s[zeros] === alphabet[0]) zeros++;
    return concat(new Uint8Array(zeros), fromHex(h));
  }
  function b58check(s, alphabet) {
    const d = b58decode(s, alphabet);
    if (!d || d.length < 5) return null;
    const body = d.slice(0, -4);
    const sum = HASH.sha256(HASH.sha256(body)).slice(0, 4);
    return toHex(sum) === toHex(d.slice(-4)) ? body : null;
  }
  function ss58decode(s) {
    const d = b58decode(s);
    if (!d || (d.length !== 35 && d.length !== 36)) return null;
    const pl = d.length - 34;
    const pre = new TextEncoder().encode('SS58PRE');
    const sum = HASH.blake2b(concat(pre, d.slice(0, -2)), { dkLen: 64 });
    if (sum[0] !== d[d.length - 2] || sum[1] !== d[d.length - 1]) return null;
    const prefix = pl === 1 ? d[0] : ((d[0] & 0x3f) << 2) | (d[1] >> 6) | ((d[1] & 0x3f) << 8);
    return { prefix, pubkey: d.slice(pl, pl + 32) };
  }

  const TYPE_LABEL = {
    evm: 'EVM 전체 체인', move: '수이·앱토스·스타크넷', ens: 'ENS 이름', btc: '비트코인', ltc: '라이트코인',
    doge: '도지코인', dash: '대시', bch: '비트코인캐시', zec: '지캐시', tron: '트론', ada: '카르다노',
    substrate: '폴카닷 계열', stx: '스택스', sol: '솔라나', ton: '톤', xrp: 'XRP 레저', xlm: '스텔라',
    algo: '알고랜드', hbar: '헤데라', xtz: '테조스', egld: '멀티버스엑스', kas: '카스파', fil: '파일코인',
    icx: '아이콘', near: '니어', cosmos: '코스모스 계열',
  };
  const SS58_NAME = { 0: '폴카닷', 2: '쿠사마', 5: '아스타', 77: '만타 애틀랜틱', 42: '비트텐서·폴카닷 계열' };

  /** 주소 문자열을 보고 어떤 체인인지 알아낸다. 실패하면 { error } */
  function detect(input) {
    const a = String(input || '').trim();
    const ok = (type, label, extra) => ({ type, address: a, label: label || TYPE_LABEL[type], ...extra });
    if (!a) return { error: '주소를 입력하세요' };
    if (/^([xyz]pub|[tuv]pub)[1-9A-Za-z]{100,}$/.test(a)) return { error: '확장 공개키(xpub)는 지원하지 않습니다. 받는 주소를 넣어 주세요' };
    if (/^([xyz]prv)/.test(a) || a.split(/\s+/).length >= 12 || /^[5KL][1-9A-HJ-NP-Za-km-z]{50,51}$/.test(a)) {
      return { error: '개인키나 복구 문구로 보입니다. 절대 입력하지 마세요. 주소만 있으면 됩니다', secret: true };
    }
    if (/^0x[0-9a-fA-F]{40}$/.test(a)) return ok('evm');
    if (/^0x[0-9a-fA-F]{50,64}$/.test(a)) {
      const full = '0x' + a.slice(2).toLowerCase().padStart(64, '0');
      return { ...ok('move'), address: full, starknet: BigInt(full) < (1n << 251n) + 17n * (1n << 192n) + 1n };
    }
    if (/^0x[0-9a-fA-F]+$/.test(a)) return { error: '0x 주소의 길이가 맞지 않습니다. 빠진 글자가 없는지 확인하세요' };
    if (/^[a-z0-9-]+(\.[a-z0-9-]+)*\.eth$/i.test(a)) return ok('ens');
    if (/^bc1[a-z0-9]{25,87}$/i.test(a)) return ok('btc');
    if (/^ltc1[a-z0-9]{25,87}$/i.test(a)) return ok('ltc');
    if (/^(bitcoincash:)?[qp][a-z0-9]{41}$/.test(a)) return ok('bch');
    if (/^(addr1|stake1)[a-z0-9]{40,110}$/.test(a)) return ok('ada');
    if (/^kaspa:[a-z0-9]{61,63}$/.test(a)) return ok('kas');
    if (/^erd1[a-z0-9]{58}$/.test(a)) return ok('egld');
    if (/^S[PM][0-9A-Z]{37,40}$/.test(a)) return ok('stx');
    if (/^(EQ|UQ)[\w-]{46}$/.test(a) || /^-?[01]:[0-9a-fA-F]{64}$/.test(a)) return ok('ton');
    if (/^G[A-Z2-7]{55}$/.test(a)) return ok('xlm');
    if (/^[A-Z2-7]{58}$/.test(a)) return ok('algo');
    if (/^0\.0\.\d{1,12}$/.test(a)) return ok('hbar');
    if (/^f[0-4][a-z0-9]{3,90}$/.test(a)) return ok('fil');
    if (/^(hx|cx)[0-9a-f]{40}$/.test(a)) return ok('icx');
    if (/^[a-z0-9_-]+(\.[a-z0-9_-]+)*\.(near|tg)$/.test(a) || /^[0-9a-f]{64}$/.test(a)) return ok('near');
    const bech = a.match(/^([a-z]{2,12})1[02-9ac-hj-np-z]{38,58}$/);
    if (bech) {
      const list = COSMOS.filter((c) => c.prefix === bech[1]);
      if (list.length) return ok('cosmos', list.map((c) => c.name).join('·'), { prefix: bech[1] });
      return { error: `'${bech[1]}1…' 주소는 아직 지원하지 않는 체인입니다` };
    }
    if (/^r/.test(a)) {
      const x = b58check(a, B58_XRP);
      if (x && x.length === 21 && x[0] === 0) return ok('xrp');
    }
    if (/^(tz[1-4]|KT1)/.test(a) && b58check(a)) return ok('xtz');
    const p = b58check(a);
    if (p) {
      if (p.length === 21) {
        const t = { 0x00: 'btc', 0x05: 'btc', 0x30: 'ltc', 0x32: 'ltc', 0x1e: 'doge', 0x16: 'doge', 0x4c: 'dash', 0x10: 'dash', 0x41: 'tron' }[p[0]];
        if (t) return ok(t, null, t === 'tron' ? { hex: toHex(p.slice(1)) } : {});
      }
      if (p.length === 22 && p[0] === 0x1c && (p[1] === 0xb8 || p[1] === 0xbd)) return ok('zec');
    }
    const ss = ss58decode(a);
    if (ss) {
      const known = SS58_NAME[ss.prefix];
      if (!known) return { error: `폴카닷 계열 주소지만 지원하지 않는 체인입니다 (번호 ${ss.prefix})` };
      return ok('substrate', known, { prefix: ss.prefix, pubkey: toHex(ss.pubkey) });
    }
    const raw = b58decode(a);
    if (raw && raw.length === 32) return ok('sol');
    return { error: '어느 체인의 주소인지 알 수 없습니다. 앞뒤가 잘리지 않았는지 확인하세요' };
  }

  // ───────── EVM ─────────
  // 번호 | 이름 | 시세 서비스 이름 | 기본 코인 | 코인 시세 ID | 토큰 목록 이름 | RPC
  // LI.FI가 알려주는 체인은 실행할 때 RPC를 받아 오고, 나머지는 여기 적힌 주소를 쓴다.
  const EVM_ROWS = `
1|이더리움|ethereum|ETH|ethereum|ethereum|https://ethereum-rpc.publicnode.com
10|옵티미즘|optimism|ETH|ethereum|optimistic-ethereum|https://optimism-rpc.publicnode.com
56|BNB 체인|bsc|BNB|binancecoin|binance-smart-chain|https://bsc-rpc.publicnode.com
100|그노시스|xdai|xDAI|xdai|xdai|https://gnosis-rpc.publicnode.com
137|폴리곤|polygon|POL|polygon-ecosystem-token|polygon-pos|https://polygon-bor-rpc.publicnode.com
8453|베이스|base|ETH|ethereum|base|https://base-rpc.publicnode.com
42161|아비트럼|arbitrum|ETH|ethereum|arbitrum-one|https://arbitrum-one-rpc.publicnode.com
43114|아발란체|avax|AVAX|avalanche-2|avalanche|https://avalanche-c-chain-rpc.publicnode.com
59144|리네아|linea|ETH|ethereum|linea|https://linea-rpc.publicnode.com
534352|스크롤|scroll|ETH|ethereum|scroll|https://scroll-rpc.publicnode.com
81457|블라스트|blast|ETH|ethereum|blast|https://blast-rpc.publicnode.com
5000|맨틀|mantle|MNT|mantle|mantle|https://mantle-rpc.publicnode.com
324|지케이싱크|era|ETH|ethereum|zksync|https://mainnet.era.zksync.io
250|팬텀|fantom|FTM|fantom|fantom|https://rpcapi.fantom.network
146|소닉|sonic|S|sonic-3|sonic|https://sonic-rpc.publicnode.com
25|크로노스|cronos|CRO|crypto-com-chain|cronos|https://cronos-evm-rpc.publicnode.com
42220|셀로|celo|CELO|celo|celo|https://celo-rpc.publicnode.com
169|만타 퍼시픽|manta|ETH|ethereum|manta-pacific|https://pacific-rpc.manta.network/http
8217|카이아|klaytn|KAIA|kaia|klay-token|https://public-en.node.kaia.io
1284|문빔|moonbeam|GLMR|moonbeam|moonbeam|https://rpc.api.moonbeam.network
1285|문리버|moonriver|MOVR|moonriver|moonriver|https://rpc.api.moonriver.moonbeam.network
204|opBNB|op_bnb|BNB|binancecoin|opbnb|https://opbnb-rpc.publicnode.com
1101|폴리곤 zkEVM|polygon_zkevm|ETH|ethereum|polygon-zkevm|https://zkevm-rpc.com
4200|멀린|merlin|BTC|bitcoin|merlin-chain|https://rpc.merlinchain.io
167000|타이코|taiko|ETH|ethereum|taiko|https://rpc.mainnet.taiko.xyz
60808|BOB|bob|ETH|ethereum|bob-network|https://rpc.gobob.xyz
1625|그래비티|gravity|G|g-token|gravity-alpha|https://rpc.gravity.xyz
7777777|조라|zora|ETH|ethereum|zora-network|https://rpc.zora.energy
57073|잉크|ink|ETH|ethereum|ink|https://rpc-gel.inkonchain.com
592|아스타 EVM|astar|ASTR|astar|astar|https://evm.astar.network
1116|코어|core|CORE|coredaoorg|core|https://rpc.coredao.org
314|파일코인 EVM|filecoin|FIL|filecoin|filecoin|https://api.node.glif.io/rpc/v1
2222|카바 EVM|kava|KAVA|kava|kava|https://evm.kava.io
7000|제타체인|zeta|ZETA|zetachain|zetachain|https://zetachain-evm.blockpi.network/v1/rpc/public
747|플로우 EVM|flow|FLOW|flow|flow-evm|https://mainnet.evm.nodes.onflow.org
88|빅션|tomochain|VIC|tomochain|tomochain|https://rpc.viction.xyz
248|오아시스(OAS)|oas|OAS|oasys|oasys|https://rpc.mainnet.oasys.games
1111|위믹스|wemix|WEMIX|wemix-token|wemix-network|https://api.wemix.com
88888|칠리즈|chz|CHZ|chiliz|chiliz|https://rpc.chiliz.com
1313161554|오로라|aurora|ETH|ethereum|aurora|https://mainnet.aurora.dev
369|펄스체인|pulse|PLS|pulsechain|pulsechain|https://rpc.pulsechain.com
10001|이더리움PoW|ethpow|ETHW|ethereum-pow-iou|ethereumpow|https://mainnet.ethereumpow.org
4689|아이오텍스|iotex|IOTX|iotex|iotex|https://babel-api.mainnet.iotex.io
199|비트토렌트|bittorrent|BTT|bittorrent|bittorrent|https://rpc.bt.io
1514|스토리|sty|IP|story-2|story|https://mainnet.storyrpc.io
2741|앱스트랙트|abstract|ETH|ethereum|abstract|https://api.mainnet.abs.xyz
48900|저킷|zircuit|ETH|ethereum|zircuit|https://mainnet.zircuit.com
98866|플룸|plume_mainnet|PLUME|plume|plume-network|https://rpc.plume.org
747474|카타나|katana|ETH|ethereum|katana|https://rpc.katana.network
80094|베라체인|berachain|BERA|berachain-bera|berachain|https://rpc.berachain.com
1135|리스크|lisk|ETH|ethereum|lisk|https://rpc.api.lisk.com
232|렌즈|lens|GHO|gho|lens|https://rpc.lens.xyz
360|쉐이프|shape|ETH|ethereum|shape|https://mainnet.shape.network
7560|사이버|cyeth|ETH|ethereum|cyber|https://rpc.cyber.co
9745|플라즈마|plasma|XPL|plasma|plasma|https://rpc.plasma.to
988|스테이블|stable|USDT|tether|stable|https://rpc.stable.xyz
1666600000|하모니|harmony|ONE|harmony|harmony-shard-0|https://api.harmony.one
14|플레어|flare|FLR|flare-networks|flare-network|https://flare-api.flare.network/ext/C/rpc
19|송버드|songbird|SGB|songbird|songbird|https://songbird-api.flare.network/ext/C/rpc
321|KCC|kcc|KCS|kucoin-shares|kucoin-community-chain|https://rpc-mainnet.kcc.network
223|비스퀘어드|bsquared|BTC|bitcoin|bsquared-network|https://rpc.bsquared.network
2818|모프|morph|ETH|ethereum|morph-l2|https://rpc.morphl2.io
1030|콘플럭스|conflux|CFX|conflux-token|conflux|https://evm.confluxrpc.com
42262|오아시스 에메랄드|oasis|ROSE|oasis-network|oasis|https://emerald.oasis.io
23294|오아시스 사파이어|sapphire|ROSE|oasis-network|oasis-sapphire|https://sapphire.oasis.io
239|TAC|tac|TAC|tac|tac|https://rpc.tac.build
1088|메티스|metis|METIS|metis-token|metis-andromeda|https://metis-rpc.publicnode.com
1329|세이 EVM|sei|SEI|sei-network|sei-v2|https://sei-evm-rpc.publicnode.com
143|모나드|monad|MON|monad|monad|https://rpc.monad.xyz
4326|메가이더|megaeth|ETH|ethereum|megaeth|https://mainnet.megaeth.com/rpc
196|엑스레이어|xlayer|OKB|okb|x-layer|https://rpc.xlayer.tech
999|하이퍼EVM|hyperliquid|HYPE|hyperliquid|hyperevm|https://rpc.hyperliquid.xyz/evm
130|유니체인|unichain|ETH|ethereum|unichain|https://unichain-rpc.publicnode.com
1868|소니움|soneium|ETH|ethereum|soneium|https://soneium-rpc.publicnode.com
480|월드체인|wc|ETH|ethereum|world-chain|https://worldchain-mainnet.g.alchemy.com/public
34443|모드|mode|ETH|ethereum|mode|https://mainnet.mode.network
30|루트스탁|rsk|RBTC|rootstock|rootstock|https://public-node.rsk.co
50|XDC|xdc|XDC|xdce-crowd-sale|xdc-network|https://rpc.xinfin.network
2020|로닌|ronin|RON|ronin|ronin|https://api.roninchain.com/rpc
33139|에이프체인|apechain|APE|apecoin|apechain|https://rpc.apechain.com
42170|아비트럼 노바|arbitrum_nova|ETH|ethereum|arbitrum-nova|https://nova.arbitrum.io/rpc
252|프랙스탈|fraxtal|FRAX|frax-share|fraxtal|https://rpc.frax.com
288|보바|boba|ETH|ethereum|boba|https://mainnet.boba.network
122|퓨즈|fuse|FUSE|fuse-network-token|fuse|https://rpc.fuse.io
42793|이더링크|etlk|XTZ|tezos|etherlink|https://node.mainnet.etherlink.com
43111|헤미|hemi|ETH|ethereum|hemi|https://rpc.hemi.network/rpc
1480|바나|vana|VANA|vana|vana|https://rpc.vana.org
5031|솜니아|somnia|SOMI|somnia|somnia|https://api.infra.mainnet.somnia.network
13371|이뮤터블|imx|IMX|immutable-x|immutable|https://rpc.immutable.com
40|텔로스|telos|TLOS|telos|telos|https://rpc.telos.net
61|이더리움클래식|ethereumclassic|ETC|ethereum-classic|ethereum-classic|https://etc.rivet.link`;
  const EVM = {};
  for (const line of EVM_ROWS.trim().split('\n')) {
    const [id, name, slug, sym, cg, platform, url] = line.split('|');
    EVM[id] = { id: +id, name, slug, sym, cg, platform, rpcs: [url], logo: `https://icons.llamao.fi/icons/chains/rsz_${slug}.jpg` };
  }

  let evmReady = null;
  /** LI.FI 체인 목록과 코인게코 플랫폼 목록으로 표를 보강한다 (실패해도 기본 표로 동작) */
  function prepareEvm() {
    return (evmReady ||= (async () => {
      const [li, cg] = await Promise.allSettled([
        cached('lifi-chains', 24, () => getJSON('https://li.quest/v1/chains?chainTypes=EVM', null, { timeout: 15000 }).then((j) => j.chains
          .filter((c) => c.mainnet !== false && c.metamask?.rpcUrls?.length)
          .map((c) => ({ id: c.id, name: c.name, sym: c.coin, logo: c.logoURI, rpcs: c.metamask.rpcUrls.slice(0, 3) })))),
        cached('cg-platforms', 24 * 7, () => getJSON('https://api.coingecko.com/api/v3/asset_platforms', null, { timeout: 15000 }).then((a) => a
          .filter((p) => p.chain_identifier).map((p) => [p.chain_identifier, p.id, p.native_coin_id]))),
      ]);
      if (li.status === 'fulfilled') {
        for (const c of li.value) {
          const e = (EVM[c.id] ||= { id: c.id, name: c.name, slug: '', sym: c.sym, cg: '', platform: '', rpcs: [] });
          e.logo = c.logo || e.logo;
          e.rpcs = [...new Set([...e.rpcs, ...c.rpcs])].slice(0, 4);
        }
      }
      if (cg.status === 'fulfilled') {
        for (const [id, platform, native] of cg.value) {
          if (!EVM[id]) continue;
          EVM[id].platform = platform || EVM[id].platform;
          EVM[id].cg ||= native || '';
          EVM[id].slug ||= platform;
        }
      }
      return EVM;
    })());
  }

  // 잘 바뀌지 않는 목록은 브라우저에 잠시 보관
  async function cached(key, hours, load) {
    const k = 'cm-cache-' + key;
    try {
      const c = JSON.parse(localStorage.getItem(k));
      if (c && Date.now() - c.t < hours * 3600e3) return c.v;
    } catch {}
    const v = await load();
    try { localStorage.setItem(k, JSON.stringify({ t: Date.now(), v })); } catch {}
    return v;
  }
  const tokenLists = {};
  const tokenList = (platform) => (tokenLists[platform] ||= getJSON(`https://tokens.coingecko.com/${platform}/all.json`, null, { timeout: 15000 })
    .then((j) => j.tokens.map((t) => ({ address: t.address.toLowerCase(), symbol: t.symbol, name: t.name, decimals: t.decimals, logo: t.logoURI })))
    .catch((e) => { delete tokenLists[platform]; if (e.status === 404) return []; throw e; }));

  // Multicall3: 여러 토큰 잔액을 한 번에 읽는다
  const MC3 = '0xcA11bde05977b3631167028862bE2a173976CA11';
  const w = (n) => BigInt(n).toString(16).padStart(64, '0');
  const addrWord = (x) => x.toLowerCase().replace('0x', '').padStart(64, '0');
  function encodeAggregate3(calls) {
    // aggregate3((address target, bool allowFailure, bytes callData)[])
    const bodies = calls.map(({ to, data }) => {
      const d = data.replace('0x', '');
      return addrWord(to) + w(1) + w(96) + w(d.length / 2) + d.padEnd(Math.ceil(d.length / 64) * 64, '0');
    });
    let off = calls.length * 32;
    const heads = bodies.map((b) => { const h = w(off); off += b.length / 2; return h; });
    return '0x82ad56cb' + w(32) + w(calls.length) + heads.join('') + bodies.join('');
  }
  function decodeAggregate3(hex) {
    const h = hex.replace('0x', '');
    const num = (byte) => parseInt(h.slice(byte * 2, byte * 2 + 64), 16);
    const base = num(0);
    const n = num(base);
    const start = base + 32;
    return Array.from({ length: n }, (_, i) => {
      const p = start + num(start + i * 32);
      const success = num(p) === 1;
      const dp = p + num(p + 32);
      const len = num(dp);
      const data = h.slice((dp + 32) * 2, (dp + 32 + len) * 2);
      return success && len >= 32 ? BigInt('0x' + data.slice(0, 64)) : 0n;
    });
  }

  // 기본 코인 시세: 체인별 키를 먼저 쓰고, 없으면 코인게코 ID로 찾는다
  const nativeKeys = (c) => ({ priceKey: c.slug ? `${c.slug}:0x${'0'.repeat(40)}` : null, altKey: c.cg ? 'coingecko:' + c.cg : null });

  async function scanEvmChain(c, address) {
    const items = [];
    const native = (raw) => raw > 0n && items.push({ chain: 'evm:' + c.id, symbol: c.sym, amount: units(raw, 18), kind: 'token', ...nativeKeys(c), logo: c.logo, address: 'native' });
    const tokens = c.platform ? await tokenList(c.platform) : [];
    const call = (calls) => firstOk(c.rpcs.map((u) => async () => {
      const r = await rpc(u, 'eth_call', [{ to: MC3, data: encodeAggregate3(calls) }, 'latest'], { timeout: 12000, retry: 0 });
      if (!r || r === '0x') throw new Error('멀티콜 없음');
      return decodeAggregate3(r);
    }));
    const bal = '0x70a08231' + addrWord(address);
    const size = 250;
    let first = true;
    for (let i = 0; first || i < tokens.length; i += size) {
      const part = tokens.slice(i, i + size);
      const calls = part.map((t) => ({ to: t.address, data: bal }));
      if (first) calls.unshift({ to: MC3, data: '0x4d2301cc' + addrWord(address) }); // getEthBalance
      let out;
      try {
        out = await call(calls);
      } catch (e) {
        if (!first) throw e;
        // 멀티콜 계약이 없는 체인은 기본 코인만 확인
        const raw = await firstOk(c.rpcs.map((u) => () => rpc(u, 'eth_getBalance', [address, 'latest'], { timeout: 10000, retry: 0 })));
        native(BigInt(raw));
        return items;
      }
      if (first) native(out.shift());
      out.forEach((raw, k) => {
        if (raw <= 0n) return;
        const t = part[k];
        items.push({ chain: 'evm:' + c.id, symbol: t.symbol, name: t.name, amount: units(raw, t.decimals), kind: 'token', priceKey: c.slug ? `${c.slug}:${t.address}` : null, logo: t.logo, address: t.address });
      });
      first = false;
    }
    return items;
  }

  /** 서버에 API 키가 있으면 디파이까지 포함해 조회. 키가 없거나 한도를 넘으면 null */
  let serverOff = false;
  async function fromServer(address) {
    if (!hasServer() || serverOff) return { off: true };
    for (let i = 0; i < 2; i++) {
      const r = await fetch('/api/evm?address=' + encodeURIComponent(address)).catch(() => null);
      if (!r) return { reason: '서버에 연결하지 못함' };
      const j = await r.json().catch(() => null);
      if (r.ok && j) return { data: j };
      if (r.status === 404 || j?.code === 'NO_KEY') { serverOff = true; return { off: true }; }
      if (r.status === 503 && i === 0) { await sleep(3500); continue; }
      return { reason: j?.message || 'HTTP ' + r.status };
    }
    return { reason: '응답 지연' };
  }

  async function evm(address, ctx) {
    await prepareEvm();
    const items = [];
    const done = new Set();
    const srv = await fromServer(address);
    if (srv.data) {
      ctx.source = srv.data.provider;
      for (const x of srv.data.items) {
        if (x.chainId && !EVM[x.chainId]) EVM[x.chainId] = { id: x.chainId, name: x.chainName, slug: '', sym: '', rpcs: [], logo: x.chainLogo };
        items.push({ ...x, chain: x.chainId ? 'evm:' + x.chainId : x.chainKey });
        if (!x.chainId && x.chainKey) NATIVE[x.chainKey] ||= { name: x.chainName, logo: x.chainLogo };
      }
      srv.data.chainIds.forEach((id) => done.add(String(id)));
      if (srv.data.hyperliquid) done.add('hyperliquid');
    } else {
      ctx.defiMissing = true;
      if (srv.reason) ctx.warn('디파이 예치 조회', srv.reason);
      try {
        const j = await getJSON(`https://li.quest/v1/wallets/${address}/balances?extended=true`, null, { timeout: 25000 });
        for (const [id, list] of Object.entries(j.balances || {})) {
          const c = EVM[id] || (EVM[id] = { id: +id, name: '체인 ' + id, slug: '', sym: '', rpcs: [] });
          for (const t of list) {
            const isNative = /^0x0{40}$/.test(t.address);
            items.push({
              chain: 'evm:' + id, symbol: t.symbol, name: t.name, amount: units(t.amount, t.decimals), kind: 'token', logo: t.logoURI,
              address: isNative ? 'native' : t.address.toLowerCase(),
              ...(isNative ? nativeKeys(c) : { priceKey: c.slug ? `${c.slug}:${t.address.toLowerCase()}` : null }),
              fallbackPrice: +t.priceUSD || 0, volume: +t.volumeUSD24H || 0,
            });
          }
          // 토큰이 많은 지갑은 응답이 잘릴 수 있으니 그런 체인은 직접 조회도 함께 한다
          if (list.length < 15) done.add(id);
        }
      } catch (e) { ctx.warn('LI.FI 잔액', e.message); }
    }
    const targets = Object.values(EVM).filter((c) => !done.has(String(c.id)) && c.rpcs.length);
    const failed = [];
    let n = 0;
    await pool(targets, 12, async (c) => {
      try { items.push(...(await scanEvmChain(c, address))); } catch { failed.push(c.name); }
      ctx.progress(++n, targets.length);
    });
    if (failed.length) ctx.warn(`${failed.length}개 체인`, failed.join(', '));
    const extra = [['비체인', () => vechain(address)]];
    if (!done.has('hyperliquid')) extra.push(['하이퍼리퀴드', () => hyperliquid(address)]);
    await Promise.all(extra.map(async ([name, fn]) => {
      try { items.push(...(await fn())); } catch (e) { ctx.warn(name, e.message); }
    }));
    // 같은 토큰이 두 경로에서 잡히면 하나만 남긴다
    const seen = new Set();
    return items.filter((x) => {
      if (x.kind !== 'token' || !x.address) return true;
      const k = x.chain + x.address;
      return seen.has(k) ? false : seen.add(k);
    });
  }

  async function vechain(address) {
    const j = await getJSON('https://mainnet.vechain.org/accounts/' + address);
    return [
      { chain: 'vet', symbol: 'VET', amount: units(j.balance, 18), kind: 'token', priceKey: 'coingecko:vechain' },
      { chain: 'vet', symbol: 'VTHO', amount: units(j.energy, 18), kind: 'token', priceKey: 'coingecko:vethor-token' },
    ];
  }

  async function hyperliquid(user) {
    const q = (type) => getJSON('https://api.hyperliquid.xyz/info', { type, user });
    const [perp, spot, vaults, stake] = await Promise.all([q('clearinghouseState'), q('spotClearinghouseState'), q('userVaultEquities'), q('delegatorSummary')]);
    const out = [];
    const add = (symbol, amount, price, kind, protocol, priceKey) => amount && out.push({ chain: 'hyperliquid', symbol, amount, price, priceKey, kind, protocol });
    add('USDC', +perp?.marginSummary?.accountValue || 0, 1, 'defi', '무기한 선물 계좌');
    for (const v of vaults || []) add('USDC', +v.equity || 0, 1, 'defi', '볼트');
    const staked = (+stake?.delegated || 0) + (+stake?.undelegated || 0) + (+stake?.totalPendingWithdrawal || 0);
    add('HYPE', staked, null, 'stake', '스테이킹', 'coingecko:hyperliquid');
    const spots = (spot?.balances || []).filter((b) => +b.total > 0);
    if (spots.some((b) => b.coin !== 'USDC')) {
      const [meta, ctxs] = await getJSON('https://api.hyperliquid.xyz/info', { type: 'spotMetaAndAssetCtxs' });
      const px = {};
      const nameOf = Object.fromEntries(meta.tokens.map((t) => [t.index, t.name]));
      const mid = Object.fromEntries(ctxs.map((c) => [c.coin, +c.midPx || +c.markPx || 0]));
      for (const u of meta.universe) if (u.tokens[1] === 0) px[nameOf[u.tokens[0]]] ||= mid[u.name] || 0;
      for (const b of spots) add(b.coin, +b.total, b.coin === 'USDC' ? 1 : px[b.coin] || null, 'token');
    } else for (const b of spots) add(b.coin, +b.total, 1, 'token');
    return out;
  }

  // ───────── 비트코인 계열 ─────────
  const sat = (chain, symbol, cg, raw, dec = 8) => [{ chain, symbol, amount: units(raw, dec), kind: 'token', priceKey: 'coingecko:' + cg }];
  const esplora = (base) => async (a) => {
    const j = await getJSON(`${base}/api/address/${a}`);
    const s = j.chain_stats, m = j.mempool_stats;
    return BigInt(s.funded_txo_sum) - BigInt(s.spent_txo_sum) + BigInt(m.funded_txo_sum) - BigInt(m.spent_txo_sum);
  };
  const blockchair = (coin) => async (a) => {
    const j = await getJSON(`https://api.blockchair.com/${coin}/dashboards/address/${a.replace('bitcoincash:', '')}?limit=0`);
    return BigInt(Object.values(j.data)[0].address.balance ?? 0);
  };
  const blockcypher = (coin) => async (a) => BigInt((await getJSON(`https://api.blockcypher.com/v1/${coin}/main/addrs/${a}/balance`)).final_balance);
  const utxo = (chain, symbol, cg, sources) => async (a) => sat(chain, symbol, cg, await firstOk(sources.map((f) => () => f(a))));

  // ───────── 트론 ─────────
  async function tron(a, ctx, info) {
    const j = await getJSON('https://api.trongrid.io/v1/accounts/' + a);
    const d = j.data?.[0];
    const USDT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
    const out = [];
    if (!d) {
      // 활성화 전 주소도 USDT는 받을 수 있다
      const r = await getJSON('https://api.trongrid.io/wallet/triggerconstantcontract', { owner_address: a, contract_address: USDT, function_selector: 'balanceOf(address)', parameter: info.hex.padStart(64, '0'), visible: true });
      const raw = r.constant_result?.[0];
      if (raw) out.push({ chain: 'tron', symbol: 'USDT', amount: units('0x' + raw, 6), kind: 'token', priceKey: 'tron:' + USDT });
      return out;
    }
    const n = (x) => BigInt(x || 0);
    const res = d.account_resource || {};
    let frozen = n(res.frozen_balance_for_energy?.frozen_balance) + n(d.delegated_frozenV2_balance_for_bandwidth) + n(res.delegated_frozenV2_balance_for_energy);
    for (const f of d.frozen || []) frozen += n(f.frozen_balance);
    for (const f of d.frozenV2 || []) frozen += n(f.amount);
    for (const f of d.unfrozenV2 || []) frozen += n(f.unfreeze_amount);
    out.push({ chain: 'tron', symbol: 'TRX', amount: units(n(d.balance), 6), kind: 'token', priceKey: 'coingecko:tron' });
    if (frozen > 0n) out.push({ chain: 'tron', symbol: 'TRX', amount: units(frozen, 6), kind: 'stake', protocol: '스테이킹', priceKey: 'coingecko:tron' });
    for (const o of d.trc20 || []) for (const [c, raw] of Object.entries(o)) out.push({ chain: 'tron', raw, priceKey: 'tron:' + c, kind: 'token', address: c });
    return out;
  }

  // ───────── 카르다노 ─────────
  const koios = (path, body) => firstOk([() => relay('koios', path, body), () => getJSON('https://api.koios.rest/api/v1/' + path, body, { retry: 0 })]);
  async function cardano(a) {
    let stake = a.startsWith('stake1') ? a : null;
    let lovelace = 0n, assets = [];
    if (!stake) {
      const [i] = await koios('address_info', { _addresses: [a] });
      if (!i) return [];
      stake = i.stake_address;
      if (!stake) {
        lovelace = BigInt(i.balance);
        assets = await koios('address_assets', { _addresses: [a] });
      }
    }
    if (stake) {
      // 같은 지갑의 모든 주소를 합친 잔액 (보상 포함)
      const [[acc], list] = await Promise.all([koios('account_info', { _stake_addresses: [stake] }), koios('account_assets', { _stake_addresses: [stake] })]);
      lovelace = BigInt(acc?.total_balance || 0);
      assets = list;
    }
    const name = (hex) => {
      try { return new TextDecoder('utf-8', { fatal: true }).decode(fromHex(hex.replace(/^(000de140|0014df10|000643b0)/, ''))).replace(/[^\x20-\x7e]/g, '') || hex.slice(0, 8); } catch { return hex.slice(0, 8); }
    };
    return [
      { chain: 'ada', symbol: 'ADA', amount: units(lovelace, 6), kind: 'token', priceKey: 'coingecko:cardano' },
      ...assets.filter((x) => +x.quantity > 1).map((x) => ({ chain: 'ada', symbol: name(x.asset_name || ''), amount: units(x.quantity, x.decimals || 0), kind: 'token', priceKey: `cardano:${x.policy_id}${x.asset_name || ''}` })),
    ];
  }

  // ───────── 폴카닷 계열 (폴카닷·쿠사마·만타·아스타·비트텐서) ─────────
  const SYS = '26aa394eea5630e07c48ae0c9558cef7b99d880ec681799c0cf30e8886371da9'; // System.Account
  const ASSETS = '682a59d51ab9e48a8c8cc418ff9708d2b99d880ec681799c0cf30e8886371da9'; // Assets.Account
  const blakeConcat = (u8) => toHex(HASH.blake2b(u8, { dkLen: 16 })) + toHex(u8);
  const SUB = [
    { chain: 'dot', prefix: 0, part: '릴레이', symbol: 'DOT', dec: 10, cg: 'polkadot', rpcs: ['https://rpc.polkadot.io'] },
    { chain: 'dot', prefix: 0, part: '에셋허브', symbol: 'DOT', dec: 10, cg: 'polkadot', rpcs: ['https://polkadot-asset-hub-rpc.polkadot.io', 'https://asset-hub-polkadot-rpc.n.dwellir.com'], assets: [[1984, 'USDT', 'tether'], [1337, 'USDC', 'usd-coin']] },
    { chain: 'ksm', prefix: 2, part: '에셋허브', symbol: 'KSM', dec: 12, cg: 'kusama', rpcs: ['https://kusama-asset-hub-rpc.polkadot.io'] },
    { chain: 'ksm', prefix: 2, part: '릴레이', symbol: 'KSM', dec: 12, cg: 'kusama', rpcs: ['https://kusama-rpc.polkadot.io'] },
    { chain: 'manta', prefix: 77, symbol: 'MANTA', dec: 18, cg: 'manta-network', rpcs: ['https://ws.manta.systems'] },
    { chain: 'astr', prefix: 5, symbol: 'ASTR', dec: 18, cg: 'astar', rpcs: ['https://astar-rpc.n.dwellir.com', 'https://evm.astar.network'] },
    { chain: 'tao', prefix: 42, symbol: 'TAO', dec: 9, cg: 'bittensor', rpcs: ['https://entrypoint-finney.opentensor.ai'] },
  ];
  /** System.Account 값 → [사용 가능 + 예약] 합계. 스테이킹 중인 DOT도 여기에 포함된다 */
  function decodeAccount(hex) {
    if (!hex) return [0n, 0n];
    const u = fromHex(hex);
    const size = u.length >= 80 ? 16 : 8; // 비트텐서는 잔액을 8바이트로 저장
    return [leToBig(u.slice(16, 16 + size)), leToBig(u.slice(16 + size, 16 + size * 2))];
  }
  /** 비트텐서 서브넷 스테이킹. TaoMarketCap이 알파 토큰을 TAO로 환산해 준다 */
  async function taoStakes(a) {
    const path = `accounts/coldkey-stakes/${a}/`;
    const j = await firstOk([
      () => getJSON('https://api.taomarketcap.com/public/v1/' + path, null, { retry: 0 }).catch((e) => { if (e.status === 404) return { subnets: [] }; throw e; }),
      () => relay('taomarketcap', path),
    ]);
    return (j.subnets || []).filter((s) => s.balance_tao > 0).map((s) => ({
      chain: 'tao', symbol: 'TAO', amount: units(Math.round(s.balance_tao), 9), kind: 'stake', protocol: s.subnet === 0 ? '루트 스테이킹' : `서브넷 ${s.subnet} 스테이킹`, priceKey: 'coingecko:bittensor',
    }));
  }
  async function substrate(_a, ctx, info) {
    const pk = fromHex(info.pubkey);
    const list = SUB.filter((s) => info.prefix === 42 || s.prefix === info.prefix);
    const out = [];
    let good = 0;
    await Promise.all(list.map(async (s) => {
      const get = (key) => firstOk(s.rpcs.map((u) => () => rpc(u, 'state_getStorage', ['0x' + key])));
      try {
        const [free, reserved] = decodeAccount(await get(SYS + blakeConcat(pk)));
        good++;
        if (free) out.push({ chain: s.chain, symbol: s.symbol, amount: units(free, s.dec), kind: 'token', priceKey: 'coingecko:' + s.cg });
        if (reserved) out.push({ chain: s.chain, symbol: s.symbol, amount: units(reserved, s.dec), kind: 'stake', protocol: '예약·스테이킹', priceKey: 'coingecko:' + s.cg });
        for (const [id, sym, cg] of s.assets || []) {
          const idLe = new Uint8Array(new Uint32Array([id]).buffer);
          const v = await get(ASSETS + blakeConcat(idLe) + blakeConcat(pk));
          if (v) out.push({ chain: s.chain, symbol: sym, amount: units(leToBig(fromHex(v).slice(0, 16)), 6), kind: 'token', priceKey: 'coingecko:' + cg });
        }
      } catch (e) { ctx.warn(`${NATIVE[s.chain].name}${s.part ? ' ' + s.part : ''}`, e.message); }
    }));
    if (!good) throw new Error('폴카닷 계열 서버 응답 없음');
    if (info.prefix === 42) {
      try { out.push(...(await taoStakes(info.address))); } catch (e) { if (e.status !== 404) ctx.warn('비트텐서 스테이킹', e.message); }
    }
    return out;
  }

  // ───────── 수이 · 앱토스 · 스타크넷 (0x + 64자리) ─────────
  async function sui(a, ctx) {
    const q = (query) => getJSON('https://graphql.mainnet.sui.io/graphql', { query }).then((j) => { if (j.errors) throw new Error(j.errors[0].message); return j.data.address; });
    const out = [];
    let after = '';
    for (let page = 0; page < 6; page++) {
      const d = await q(`{address(address:"${a}"){balances(first:50${after}){pageInfo{hasNextPage endCursor} nodes{coinType{repr} totalBalance}}}}`);
      for (const n of d?.balances?.nodes || []) {
        const type = n.coinType.repr;
        const short = type.replace(/^0x0+(?=[1-9a-f])/, '0x');
        const isSui = short === '0x2::sui::SUI';
        out.push(isSui
          ? { chain: 'sui', symbol: 'SUI', amount: units(n.totalBalance, 9), kind: 'token', priceKey: 'coingecko:sui' }
          : { chain: 'sui', raw: n.totalBalance, priceKey: 'sui:' + type, symbol: type.split('::').pop(), kind: 'token', address: type });
      }
      if (!d?.balances?.pageInfo?.hasNextPage) break;
      after = `,after:"${d.balances.pageInfo.endCursor}"`;
    }
    if (out.length) {
      try {
        const d = await q(`{address(address:"${a}"){objects(first:50,filter:{type:"0x3::staking_pool::StakedSui"}){nodes{contents{json}}}}}`);
        const sum = (d?.objects?.nodes || []).reduce((s, n) => s + BigInt(n.contents?.json?.principal?.value ?? n.contents?.json?.principal ?? 0), 0n);
        if (sum) out.push({ chain: 'sui', symbol: 'SUI', amount: units(sum, 9), kind: 'stake', protocol: '스테이킹', priceKey: 'coingecko:sui' });
      } catch (e) { ctx.warn('수이 스테이킹', e.message); }
    }
    return out;
  }
  async function aptos(a, ctx) {
    const base = 'https://api.mainnet.aptoslabs.com/v1';
    const q = (query) => getJSON(base + '/graphql', { query }).then((j) => { if (j.errors) throw new Error(j.errors[0].message); return j.data; });
    const d = await q(`{current_fungible_asset_balances(where:{owner_address:{_eq:"${a}"},amount:{_gt:"0"}},limit:100){asset_type amount metadata{symbol name decimals icon_uri}}}`);
    const out = d.current_fungible_asset_balances.map((x) => {
      const isApt = x.asset_type === '0x1::aptos_coin::AptosCoin' || /^0x0*a$/.test(x.asset_type);
      return { chain: 'apt', symbol: isApt ? 'APT' : x.metadata?.symbol || '?', name: x.metadata?.name, amount: units(x.amount, x.metadata?.decimals ?? 8), kind: 'token', priceKey: isApt ? 'coingecko:aptos' : 'aptos:' + x.asset_type, logo: isApt ? '' : x.metadata?.icon_uri };
    });
    if (out.length) {
      try {
        const p = await q(`{delegator_distinct_pool(where:{delegator_address:{_eq:"${a}"}},limit:20){pool_address}}`);
        for (const { pool_address } of p.delegator_distinct_pool) {
          const v = await getJSON(base + '/view', { function: '0x1::delegation_pool::get_stake', type_arguments: [], arguments: [pool_address, a] });
          const sum = v.reduce((s, x) => s + BigInt(x), 0n);
          if (sum) out.push({ chain: 'apt', symbol: 'APT', amount: units(sum, 8), kind: 'stake', protocol: '스테이킹', priceKey: 'coingecko:aptos' });
        }
      } catch (e) { ctx.warn('앱토스 스테이킹', e.message); }
    }
    return out;
  }
  const STRK_TOKENS = [
    ['STRK', 18, 'starknet', '0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d'],
    ['ETH', 18, 'ethereum', '0x049d36570d4e46f48e99674bd3fcc84644ddd6b96f7c741b1562b82f9e004dc7'],
    ['USDC', 6, 'usd-coin', '0x033068f6539f8e6e6b131e6b2b814e6c34a5224bc66947c47dab9dfee93b35fb'],
    ['USDC.e', 6, 'usd-coin', '0x053c91253bc9682c04929ca02ed00b3e423f6710d2ee7e0d5ebb06f3ecf368a8'],
    ['USDT', 6, 'tether', '0x068f5c6a61780768455de69077e07e89787839bf8166decfbf92b645209c0fb8'],
    ['WBTC', 8, 'wrapped-bitcoin', '0x03fe2b97c1fd336e750087d68b9b867997fd64a2661ff3ca5a7c771641e8e7ac'],
    ['wstETH', 18, 'wrapped-steth', '0x042b8f0484674ca266ac5d08e4ac6a3fe65bd3129795def2dca5c34ecc5f96d2'],
    ['xSTRK', 18, null, '0x028d709c875c0ceac3dce7065bec5328186dc89fe254527084d1689910954b0a'],
    ['EKUBO', 18, null, '0x075afe6402ad5a5c20dd25e10ec3b3986acaa647b77e4ae24b0cbc9a54a27a87'],
    ['LORDS', 18, null, '0x0124aeb495b947201f5fac96fd1138e326ad86195b98df6dec9009158a533b49'],
  ];
  async function starknet(a, ctx) {
    const out = [];
    let ok = 0, last;
    await pool(STRK_TOKENS, 4, async ([symbol, dec, cg, token]) => {
      try {
        const r = await rpc('https://starknet-rpc.publicnode.com', 'starknet_call', [{ contract_address: token, entry_point_selector: '0x2e4263afad30923c891518314c3c95dbe830a16874e8abc5777a9a20b54c76e', calldata: ['0x' + a.slice(2).replace(/^0+/, '')] }, 'latest']);
        ok++;
        const raw = BigInt(r[0]) + (BigInt(r[1] || 0) << 128n);
        if (raw) out.push({ chain: 'strk', symbol, amount: units(raw, dec), kind: 'token', priceKey: cg ? 'coingecko:' + cg : 'starknet:' + token });
      } catch (e) { last = e; }
    });
    if (!ok) throw last;
    if (ok < STRK_TOKENS.length) ctx.warn('스타크넷 일부 토큰', last.message);
    return out;
  }
  async function move(a, ctx, info) {
    const jobs = [['수이', sui], ['앱토스', aptos]];
    if (info.starknet) jobs.push(['스타크넷', starknet]);
    const out = [];
    let good = 0;
    await Promise.all(jobs.map(async ([name, fn]) => {
      try { out.push(...(await fn(a, ctx))); good++; } catch (e) { ctx.warn(name, e.message); }
    }));
    if (!good) throw new Error('수이·앱토스·스타크넷 모두 응답 없음');
    return out;
  }

  // ───────── 솔라나 ─────────
  async function solana(a, ctx) {
    const srv = await fromServer(a);
    let out = [];
    if (srv.data?.items.length) {
      ctx.source = srv.data.provider;
      out = srv.data.items.map((x) => ({ ...x, chain: 'sol' }));
    } else {
      if (srv.reason) ctx.warn('서버 조회', srv.reason);
      const call = (m, p) => firstOk([
        () => relay('solana', m, p).then((j) => { if (j.error) throw new Error(j.error.message); return j.result; }),
        () => rpc('https://solana-rpc.publicnode.com', m, p, { retry: 0 }),
        () => rpc('https://solana.drpc.org', m, p, { retry: 0 }),
      ]);
      const b = await call('getBalance', [a]);
      out.push({ chain: 'sol', symbol: 'SOL', amount: units(b.value, 9), kind: 'token', priceKey: 'coingecko:solana' });
      for (const programId of ['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb']) {
        try {
          const r = await call('getTokenAccountsByOwner', [a, { programId }, { encoding: 'jsonParsed' }]);
          for (const { account } of r.value) {
            const i = account.data.parsed.info;
            if (+i.tokenAmount.amount > 0) out.push({ chain: 'sol', symbol: null, amount: units(i.tokenAmount.amount, i.tokenAmount.decimals), kind: 'token', priceKey: 'solana:' + i.mint, address: i.mint });
          }
        } catch (e) { ctx.warn('솔라나 토큰', e.message); }
      }
    }
    if (hasServer()) {
      try {
        const j = await relay('solana', 'getProgramAccounts', ['Stake11111111111111111111111111111111111111', { encoding: 'base64', dataSlice: { offset: 0, length: 0 }, filters: [{ dataSize: 200 }, { memcmp: { offset: 44, bytes: a } }] }]);
        const sum = (j.result || []).reduce((s, x) => s + BigInt(x.account.lamports), 0n);
        if (sum && !out.some((x) => x.kind !== 'token' && x.symbol === 'SOL')) out.push({ chain: 'sol', symbol: 'SOL', amount: units(sum, 9), kind: 'stake', protocol: '스테이킹', priceKey: 'coingecko:solana' });
      } catch (e) { ctx.warn('솔라나 스테이킹', e.message); }
    }
    return out;
  }

  // ───────── 코스모스 계열 ─────────
  const COSMOS = [
    ['cosmos', 'atom', '코스모스허브', 'cosmos', 'uatom', 'ATOM', 6, 'cosmos'],
    ['osmo', 'osmo', '오스모시스', 'osmosis', 'uosmo', 'OSMO', 6, 'osmosis'],
    ['inj', 'inj', '인젝티브', 'injective', 'inj', 'INJ', 18, 'injective-protocol'],
    ['celestia', 'tia', '셀레스티아', 'celestia', 'utia', 'TIA', 6, 'celestia'],
    ['sei', 'seic', '세이', 'sei', 'usei', 'SEI', 6, 'sei-network'],
    ['dydx', 'dydx', 'dYdX 체인', 'dydx', 'adydx', 'DYDX', 18, 'dydx-chain'],
    ['kava', 'kavac', '카바', 'kava', 'ukava', 'KAVA', 6, 'kava'],
    ['terra', 'luna', '테라', 'terra', 'uluna', 'LUNA', 6, 'terra-luna-2'],
    ['terra', 'lunc', '테라클래식', 'terra-classic', 'uluna', 'LUNC', 6, 'terra-luna'],
    ['axelar', 'axl', '악셀라', 'axelar', 'uaxl', 'AXL', 6, 'axelar'],
    ['akash', 'akt', '아카시', 'akash', 'uakt', 'AKT', 6, 'akash-network'],
    ['saga', 'saga', '사가', 'saga', 'usaga', 'SAGA', 6, 'saga-2'],
    ['cro', 'croc', '크로노스 POS', 'cronos-pos', 'basecro', 'CRO', 8, 'crypto-com-chain'],
    ['bbn', 'baby', '바빌론', 'babylon', 'ubbn', 'BABY', 6, 'babylon'],
    ['xpla', 'xpla', '엑스플라', 'xpla', 'axpla', 'CONX', 18, 'xpla'],
  ].map(([prefix, chain, name, host, denom, symbol, dec, cg]) => ({ prefix, chain, name, host, denom, symbol, dec, cg }));
  const DENOM = {
    'ibc/8E27BA2D5493AF5636760E354E46004562C46AB7EC0CC4C1CA14E9E20E2545B5': ['USDC', 6, 'usd-coin'],
    uusd: ['USTC', 6, 'terrausd'],
    peggy0xdAC17F958D2ee523a2206206994597C13D831ec7: ['USDT', 6, 'tether'],
  };
  async function cosmos(a, ctx, info) {
    const out = [];
    let good = 0, last;
    await Promise.all(COSMOS.filter((c) => c.prefix === info.prefix).map(async (c) => {
      const base = `https://${c.host}-rest.publicnode.com/cosmos`;
      const native = (amount, kind, protocol) => amount > 0 && out.push({ chain: c.chain, symbol: c.symbol, amount, kind, protocol, priceKey: 'coingecko:' + c.cg });
      try {
        const b = await getJSON(`${base}/bank/v1beta1/balances/${a}?pagination.limit=200`);
        good++;
        let unknown = 0;
        for (const x of b.balances) {
          if (x.denom === c.denom) native(units(x.amount, c.dec), 'token');
          else if (DENOM[x.denom]) { const [s, d, cg] = DENOM[x.denom]; out.push({ chain: c.chain, symbol: s, amount: units(x.amount, d), kind: 'token', priceKey: 'coingecko:' + cg }); }
          else unknown++;
        }
        if (unknown) ctx.note(`${c.name}: IBC·발행 토큰 ${unknown}종은 시세를 알 수 없어 제외했습니다`);
        const [del, unb, rew] = await Promise.allSettled([
          getJSON(`${base}/staking/v1beta1/delegations/${a}`), getJSON(`${base}/staking/v1beta1/delegators/${a}/unbonding_delegations`), getJSON(`${base}/distribution/v1beta1/delegators/${a}/rewards`),
        ]);
        let staked = 0n;
        if (del.status === 'fulfilled') for (const d of del.value.delegation_responses || []) staked += BigInt(d.balance.amount);
        else ctx.warn(c.name + ' 스테이킹', del.reason.message);
        if (unb.status === 'fulfilled') for (const u of unb.value.unbonding_responses || []) for (const e of u.entries) staked += BigInt(e.balance);
        native(units(staked, c.dec), 'stake', '스테이킹');
        if (rew.status === 'fulfilled') {
          const r = (rew.value.total || []).find((x) => x.denom === c.denom);
          if (r) native(units(r.amount.split('.')[0], c.dec), 'stake', '스테이킹 보상');
        }
      } catch (e) { last = e; ctx.warn(c.name, e.message); }
    }));
    if (!good) throw last;
    return out;
  }

  // ───────── 그 밖의 자체 체인 ─────────
  const one = (chain, symbol, cg, amount, kind = 'token', protocol) => ({ chain, symbol, amount, kind, protocol, priceKey: 'coingecko:' + cg });

  async function stacks(a) {
    const j = await getJSON(`https://api.hiro.so/extended/v1/address/${a}/balances`);
    const locked = BigInt(j.stx.locked || 0);
    const out = [one('stx', 'STX', 'blockstack', units(BigInt(j.stx.balance) - locked, 6))];
    if (locked) out.push(one('stx', 'STX', 'blockstack', units(locked, 6), 'stake', '스태킹'));
    for (const [id, t] of Object.entries(j.fungible_tokens || {})) {
      if (+t.balance > 0) out.push({ chain: 'stx', raw: t.balance, symbol: id.split('::').pop(), kind: 'token', priceKey: 'stacks:' + id.split('::')[0] });
    }
    return out;
  }
  async function ton(a, ctx) {
    // 톤코인은 2026년에 GRAM으로 이름이 바뀌었다 (시세 ID는 그대로)
    const base = 'https://tonapi.io/v2';
    const acc = await getJSON(`${base}/accounts/${a}`);
    const out = [one('ton', 'GRAM', 'the-open-network', units(acc.balance, 9))];
    await sleep(1100); // 무료 한도: 초당 1회
    try {
      const j = await getJSON(`${base}/accounts/${a}/jettons?currencies=usd`, null, { retry: 2 });
      for (const b of j.balances) {
        const price = b.price?.prices?.USD || 0;
        if (+b.balance > 0 && b.jetton.verification !== 'blacklist') out.push({ chain: 'ton', symbol: b.jetton.symbol, name: b.jetton.name, amount: units(b.balance, b.jetton.decimals), price: price || null, kind: 'token', logo: b.jetton.image, unverified: b.jetton.verification !== 'whitelist' });
      }
      await sleep(1100);
      const s = await getJSON(`${base}/staking/nominator/${a}/pools`, null, { retry: 2 });
      const sum = s.pools.reduce((n, p) => n + BigInt(p.amount || 0) + BigInt(p.pending_deposit || 0) + BigInt(p.ready_withdraw || 0), 0n);
      if (sum) out.push(one('ton', 'GRAM', 'the-open-network', units(sum, 9), 'stake', '스테이킹'));
    } catch (e) { ctx.warn('톤 토큰·스테이킹', e.message); }
    return out;
  }
  async function xrp(a) {
    const q = (method) => getJSON('https://xrplcluster.com', { method, params: [{ account: a, ledger_index: 'validated' }] }).then((j) => j.result);
    const i = await q('account_info');
    if (i.error === 'actNotFound') return [];
    if (!i.account_data) throw new Error(i.error_message || i.error || '응답 오류');
    const out = [one('xrp', 'XRP', 'ripple', units(i.account_data.Balance, 6))];
    const l = await q('account_lines');
    for (const x of l.lines || []) {
      if (+x.balance <= 0) continue;
      const sym = x.currency.length === 40 ? new TextDecoder().decode(fromHex(x.currency)).replace(/\0/g, '') : x.currency;
      const rl = sym === 'RLUSD' && x.account === 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De';
      out.push({ chain: 'xrp', symbol: sym, amount: +x.balance, kind: 'token', priceKey: rl ? 'coingecko:ripple-usd' : null });
    }
    return out;
  }
  async function stellar(a) {
    let j;
    try { j = await getJSON('https://horizon.stellar.org/accounts/' + a); } catch (e) { if (e.status === 404) return []; throw e; }
    return j.balances.filter((b) => +b.balance > 0).map((b) => {
      if (b.asset_type === 'native') return one('xlm', 'XLM', 'stellar', +b.balance);
      const usdc = b.asset_code === 'USDC' && b.asset_issuer === 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
      return { chain: 'xlm', symbol: b.asset_code || 'LP', amount: +b.balance, kind: 'token', priceKey: usdc ? 'coingecko:usd-coin' : null };
    });
  }
  async function algorand(a) {
    const j = await getJSON('https://mainnet-api.algonode.cloud/v2/accounts/' + a);
    return [one('algo', 'ALGO', 'algorand', units(j.amount, 6)), ...(j.assets || []).filter((x) => x.amount > 0).map((x) => ({ chain: 'algo', raw: x.amount, kind: 'token', priceKey: 'algorand:' + x['asset-id'], symbol: null }))];
  }
  async function hedera(a) {
    const j = await getJSON(`https://mainnet-public.mirrornode.hedera.com/api/v1/accounts/${a}?limit=1`);
    return [one('hbar', 'HBAR', 'hedera-hashgraph', units(j.balance.balance, 8)), ...(j.balance.tokens || []).filter((t) => t.balance > 0).map((t) => ({ chain: 'hbar', raw: t.balance, kind: 'token', priceKey: 'hedera:' + t.token_id, symbol: null }))];
  }
  async function tezos(a, ctx) {
    const j = await getJSON('https://api.tzkt.io/v1/accounts/' + a);
    const out = [one('xtz', 'XTZ', 'tezos', units(j.balance || 0, 6))];
    try {
      const t = await getJSON(`https://api.tzkt.io/v1/tokens/balances?account=${a}&balance.gt=0&token.metadata.artifactUri.null=true&limit=100`);
      for (const x of t) {
        const m = x.token.metadata;
        if (m?.decimals) out.push({ chain: 'xtz', symbol: m.symbol, amount: units(x.balance, +m.decimals), kind: 'token', priceKey: `tezos:${x.token.contract.address}${x.token.tokenId !== '0' ? '-' + x.token.tokenId : ''}` });
      }
    } catch (e) { ctx.warn('테조스 토큰', e.message); }
    return out;
  }
  async function multiversx(a, ctx) {
    const base = 'https://api.multiversx.com/accounts/' + a;
    const j = await getJSON(base);
    const out = [one('egld', 'EGLD', 'elrond-erd-2', units(j.balance, 18))];
    const [tok, del] = await Promise.allSettled([getJSON(base + '/tokens?size=100'), getJSON(base + '/delegation')]);
    if (tok.status === 'fulfilled') for (const t of tok.value) out.push({ chain: 'egld', symbol: t.ticker, name: t.name, amount: units(t.balance, t.decimals), price: t.price || null, kind: 'token', logo: t.assets?.pngUrl });
    else ctx.warn('멀티버스엑스 토큰', tok.reason.message);
    if (del.status === 'fulfilled') {
      const sum = del.value.reduce((s, d) => s + BigInt(d.userActiveStake || 0) + BigInt(d.claimableRewards || 0) + (d.userUndelegatedList || []).reduce((x, u) => x + BigInt(u.amount), 0n), 0n);
      if (sum) out.push(one('egld', 'EGLD', 'elrond-erd-2', units(sum, 18), 'stake', '스테이킹'));
    } else ctx.warn('멀티버스엑스 스테이킹', del.reason.message);
    return out;
  }
  async function near(a, ctx) {
    const j = await getJSON(`https://api.fastnear.com/v1/account/${a}/full`);
    const out = [];
    if (j.state) out.push(one('near', 'NEAR', 'near', units(BigInt(j.state.balance) + BigInt(j.state.locked || 0), 24)));
    for (const t of j.tokens || []) if (+t.balance > 0) out.push({ chain: 'near', raw: t.balance, kind: 'token', priceKey: 'near:' + t.contract_id, symbol: null });
    let staked = 0n;
    await pool(j.pools || [], 4, async (p) => {
      try {
        const r = await rpc('https://rpc.mainnet.fastnear.com', 'query', { request_type: 'call_function', finality: 'final', account_id: p.pool_id, method_name: 'get_account_total_balance', args_base64: btoa(JSON.stringify({ account_id: a })) });
        staked += BigInt(JSON.parse(String.fromCharCode(...r.result)));
      } catch (e) { ctx.warn('니어 스테이킹 ' + p.pool_id, e.message); }
    });
    if (staked) out.push(one('near', 'NEAR', 'near', units(staked, 24), 'stake', '스테이킹'));
    return out;
  }
  async function icon(a, ctx) {
    const u = 'https://ctz.solidwallet.io/api/v3';
    const out = [one('icx', 'ICX', 'icon', units(await rpc(u, 'icx_getBalance', { address: a }), 18))];
    try {
      const s = await rpc(u, 'icx_call', { from: a, to: 'cx0000000000000000000000000000000000000000', dataType: 'call', data: { method: 'getStake', params: { address: a } } });
      const sum = BigInt(s.stake || 0) + (s.unstakes || []).reduce((x, y) => x + BigInt(y.unstake), 0n);
      if (sum) out.push(one('icx', 'ICX', 'icon', units(sum, 18), 'stake', '스테이킹'));
    } catch (e) { ctx.warn('아이콘 스테이킹', e.message); }
    return out;
  }

  const FETCH = {
    evm, move, substrate, tron, cosmos, near, ton, stx: stacks, sol: solana, ada: cardano, xrp, xlm: stellar, algo: algorand,
    hbar: hedera, xtz: tezos, egld: multiversx, icx: icon,
    btc: utxo('btc', 'BTC', 'bitcoin', [esplora('https://mempool.space'), esplora('https://blockstream.info')]),
    ltc: utxo('ltc', 'LTC', 'litecoin', [esplora('https://litecoinspace.org'), blockcypher('ltc')]),
    doge: utxo('doge', 'DOGE', 'dogecoin', [blockcypher('doge'), blockchair('dogecoin')]),
    dash: utxo('dash', 'DASH', 'dash', [blockcypher('dash'), blockchair('dash')]),
    bch: utxo('bch', 'BCH', 'bitcoin-cash', [blockchair('bitcoin-cash')]),
    zec: utxo('zec', 'ZEC', 'zcash', [blockchair('zcash')]),
    kas: async (a) => [one('kas', 'KAS', 'kaspa', units((await getJSON(`https://api.kaspa.org/addresses/${a}/balance`)).balance, 8))],
    fil: async (a) => [one('fil', 'FIL', 'filecoin', units(await rpc('https://api.node.glif.io/rpc/v1', 'Filecoin.WalletBalance', [a]), 18))],
    ens: async (a, ctx) => {
      const j = await getJSON('https://api.ensideas.com/ens/resolve/' + a);
      if (!j.address) throw new Error('ENS 이름에 연결된 주소가 없습니다');
      ctx.resolved = j.address;
      return evm(j.address, ctx);
    },
  };

  // 체인 표시 이름
  const NATIVE = {
    btc: { name: '비트코인', slug: 'bitcoin' }, ltc: { name: '라이트코인', slug: 'litecoin' }, doge: { name: '도지코인', slug: 'doge' }, dash: { name: '대시', slug: 'dash' },
    bch: { name: '비트코인캐시', slug: 'bitcoincash' }, zec: { name: '지캐시', slug: 'zcash' }, tron: { name: '트론', slug: 'tron' }, ada: { name: '카르다노', slug: 'cardano' },
    dot: { name: '폴카닷', slug: 'polkadot' }, ksm: { name: '쿠사마', slug: 'kusama' }, manta: { name: '만타 애틀랜틱', slug: 'manta' }, astr: { name: '아스타', slug: 'astar' },
    tao: { name: '비트텐서', slug: 'bittensor' }, sui: { name: '수이', slug: 'sui' }, apt: { name: '앱토스', slug: 'aptos' }, strk: { name: '스타크넷', slug: 'starknet' },
    sol: { name: '솔라나', slug: 'solana' }, stx: { name: '스택스', slug: 'stacks' }, ton: { name: '톤', slug: 'ton' }, xrp: { name: 'XRP 레저', slug: 'xrpl' },
    xlm: { name: '스텔라', slug: 'stellar' }, algo: { name: '알고랜드', slug: 'algorand' }, hbar: { name: '헤데라', slug: 'hedera' }, xtz: { name: '테조스', slug: 'tezos' },
    egld: { name: '멀티버스엑스', slug: 'multiversx' }, kas: { name: '카스파', slug: 'kaspa' }, fil: { name: '파일코인', slug: 'filecoin' }, icx: { name: '아이콘', slug: 'icon' },
    near: { name: '니어', slug: 'near' }, vet: { name: '비체인', slug: 'vechain' }, hyperliquid: { name: '하이퍼리퀴드', slug: 'hyperliquid' },
  };
  for (const c of COSMOS) NATIVE[c.chain] = { name: c.name, slug: c.host };
  function chainInfo(key) {
    if (key.startsWith('evm:')) { const c = EVM[key.slice(4)]; return { name: c?.name || '체인 ' + key.slice(4), logo: c?.logo }; }
    const n = NATIVE[key];
    return { name: n?.name || key, logo: n?.logo || (n?.slug ? `https://icons.llamao.fi/icons/chains/rsz_${n.slug}.jpg` : '') };
  }

  // ───────── 디파이 확인 링크 ─────────
  // defi: true = 예치 내역까지 보여주는 사이트, 나머지는 일반 탐색기
  const MINTSCAN = { atom: 'cosmos', osmo: 'osmosis', inj: 'injective', tia: 'celestia', seic: 'sei', dydx: 'dydx', kavac: 'kava', luna: 'terra', axl: 'axelar', akt: 'akash', saga: 'saga', baby: 'babylon', xpla: 'xpla' };
  const LINKS = {
    evm: (a) => [['디뱅크', `https://debank.com/profile/${a}`, true]],
    sol: (a) => [['주피터', `https://jup.ag/portfolio/${a}`, true], ['Solscan', `https://solscan.io/account/${a}#portfolio`, true]],
    sui: (a) => [['Suiscan', `https://suiscan.xyz/mainnet/account/${a}/portfolio`, true], ['SuiVision', `https://suivision.xyz/account/${a}`]],
    strk: (a) => [['Voyager', `https://voyager.online/contract/${a}`]],
    apt: (a) => [['Yield AI', `https://yieldai.app/portfolio/${a}`, true], ['Aptos Explorer', `https://explorer.aptoslabs.com/account/${a}/coins?network=mainnet`]],
    ton: (a) => [['DeDust', `https://dedust.io/portfolio/${a}`, true], ['Tonviewer', `https://tonviewer.com/${a}`]],
    ada: (a) => [['Cexplorer', `https://cexplorer.io/${a.startsWith('stake1') ? 'stake' : 'address'}/${a}`]],
    tao: (a) => [['taostats', `https://taostats.io/account/${a}`, true]],
    hyperliquid: (a) => [['Hyperliquid', `https://app.hyperliquid.xyz/explorer/address/${a}`]],
    near: (a) => [['NearBlocks', `https://nearblocks.io/address/${a}`]],
    tron: (a) => [['Tronscan', `https://tronscan.org/#/address/${a}`]],
    stx: (a) => [['Hiro Explorer', `https://explorer.hiro.so/address/${a}?chain=mainnet`]],
    dot: (a) => [['Subscan', `https://assethub-polkadot.subscan.io/account/${a}`]],
    ksm: (a) => [['Subscan', `https://assethub-kusama.subscan.io/account/${a}`]],
    manta: (a) => [['Subscan', `https://manta.subscan.io/account/${a}`]],
    astr: (a) => [['Subscan', `https://astar.subscan.io/account/${a}`]],
    xrp: (a) => [['XRPSCAN', `https://xrpscan.com/account/${a}`]],
    xlm: (a) => [['StellarExpert', `https://stellar.expert/explorer/public/account/${a}`]],
    algo: (a) => [['Allo', `https://allo.info/account/${a}`]],
    hbar: (a) => [['HashScan', `https://hashscan.io/mainnet/account/${a}`]],
    xtz: (a) => [['TzKT', `https://tzkt.io/${a}`]],
    egld: (a) => [['MultiversX Explorer', `https://explorer.multiversx.com/accounts/${a}`]],
    icx: (a) => [['ICON Tracker', `https://tracker.icon.community/address/${a}`]],
    btc: (a) => [['mempool.space', `https://mempool.space/address/${a}`]],
  };
  function defiLinks(chain, address) {
    const key = chain.startsWith('evm:') ? 'evm' : chain;
    const a = encodeURIComponent(address);
    const list = MINTSCAN[key] ? [['Mintscan', `https://www.mintscan.io/${MINTSCAN[key]}/address/${a}`]] : LINKS[key] ? LINKS[key](a) : [];
    return list.map(([name, url, defi]) => ({ name, url, defi: !!defi }));
  }
  /** 이 주소로 쓸 수 있는 체인 목록 */
  function walletChains(address) {
    const d = detect(address);
    if (d.error) return [];
    if (d.type === 'evm' || d.type === 'ens') return Object.keys(EVM).map((id) => 'evm:' + id);
    if (d.type === 'move') return ['sui', 'apt', ...(d.starknet ? ['strk'] : [])];
    if (d.type === 'cosmos') return COSMOS.filter((c) => c.prefix === d.prefix).map((c) => c.chain);
    if (d.type === 'substrate') return d.prefix === 42 ? ['tao', 'dot', 'ksm', 'manta', 'astr'] : [SUB.find((s) => s.prefix === d.prefix).chain];
    return [d.type];
  }

  // ───────── 시세 ─────────
  /** 시세 키 목록 → { 키: { price, symbol, decimals, change } } */
  async function loadPrices(keys) {
    const list = [...new Set(keys.filter(Boolean))];
    const out = {};
    const groups = [];
    for (let i = 0; i < list.length; i += 60) groups.push(list.slice(i, i + 60));
    let failed = 0;
    await pool(groups, 5, async (g) => {
      const q = g.map(encodeURIComponent).join(',');
      try {
        const j = await getJSON('https://coins.llama.fi/prices/current/' + q, null, { timeout: 15000, retry: 2 });
        for (const [k, v] of Object.entries(j.coins || {})) if (v.price > 0) out[k.toLowerCase()] = { price: v.price, symbol: v.symbol, decimals: v.decimals, confidence: v.confidence ?? 1 };
      } catch { failed++; return; }
      try {
        const p = await getJSON(`https://coins.llama.fi/percentage/${q}?period=1d`, null, { timeout: 15000, retry: 0 });
        for (const [k, v] of Object.entries(p.coins || {})) if (out[k.toLowerCase()] && Number.isFinite(v)) out[k.toLowerCase()].change = v;
      } catch {}
    });
    if (failed) out._failed = failed;
    return out;
  }

  /** 시세를 붙이고, 믿기 어려운 가격은 합계에서 뺀다 */
  function applyPrices(items, prices) {
    const out = [];
    for (const x of items) {
      const p = prices[(x.priceKey || '').toLowerCase()] || prices[(x.altKey || '').toLowerCase()] || null;
      const it = { ...x };
      if (it.amount === undefined) {
        // 소수 자릿수를 시세 서비스가 알려줘야 수량을 계산할 수 있는 토큰
        if (!p || p.decimals === undefined) continue;
        it.amount = units(it.raw, p.decimals);
      }
      delete it.raw;
      if (p) {
        it.price = p.price;
        if (p.change !== undefined) it.change = p.change;
        if (x.kind === 'token' && x.address && x.address !== 'native' && p.confidence < 0.5) it.doubt = true;
        it.symbol ||= p.symbol;
      } else if (!it.price && it.fallbackPrice) {
        it.price = it.fallbackPrice;
        // 다른 곳에서 확인되지 않은 가격: 하루 거래대금보다 평가액이 크면 스팸으로 본다
        if (it.amount * it.price > Math.max(10, it.volume)) it.doubt = true;
      }
      if (it.unverified && it.price && it.amount * it.price > 1) it.doubt = true;
      it.symbol ||= '?';
      if (!Number.isFinite(it.amount) || it.amount === 0) continue;
      it.value = it.price ? it.amount * it.price : null;
      for (const k of ['altKey', 'fallbackPrice', 'volume', 'unverified', 'chainId', 'chainName', 'chainLogo', 'chainKey']) delete it[k];
      out.push(it);
    }
    return out;
  }

  /** 지갑 하나를 조회한다 → { items, warnings, notes, source, defiMissing } */
  async function fetchWallet(address, onProgress) {
    const info = detect(address);
    if (info.error) throw new Error(info.error);
    const res = { warnings: [], notes: [], source: '', defiMissing: false };
    const ctx = {
      warn: (where, why) => res.warnings.push(where + (why ? ` — ${why}` : '')),
      note: (t) => res.notes.push(t),
      progress: (n, total) => onProgress && onProgress(n, total),
      set source(v) { res.source = v; }, set defiMissing(v) { res.defiMissing = v; }, set resolved(v) { res.resolved = v; },
    };
    res.raw = await FETCH[info.type](info.address, ctx, info);
    return res;
  }

  root.CM = { detect, fetchWallet, loadPrices, applyPrices, chainInfo, defiLinks, walletChains, prepareEvm, getJSON, relay, hasServer, cached, pool, FETCH, EVM, NATIVE, TYPE_LABEL,
    _test: { encodeAggregate3, decodeAggregate3, blakeConcat, decodeAccount, units, ss58decode, b58check, SYS, fromHex, toHex } };
})(typeof window !== 'undefined' ? window : globalThis);
