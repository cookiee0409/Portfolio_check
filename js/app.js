/* 화면과 저장. 체인 조회는 chains.js 가 맡는다. */
(function () {
  'use strict';
  const CM = window.CM;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const uid = () => Math.random().toString(36).slice(2, 10);

  // ───────── 저장 ─────────
  const KEY = 'coin-ledger-v1', RKEY = 'coin-ledger-result-v1';
  const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) || d; } catch { return d; } };
  const store = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } };
  let S = { wallets: [], cex: [], defi: [], cur: 'KRW', theme: 'dark', small: true, ...load(KEY, {}) };
  let R = load(RKEY, {}); // 지갑별 마지막 조회 결과
  let coins = [], fx = load('coin-ledger-fx', 0), busy = {}, demo = false;
  let tab = 'addr', view = 'all', openRow = null, openAsset = null, updated = load('coin-ledger-time', 0), coinError = '';
  const save = () => { if (!demo && !store(KEY, S)) toast('브라우저 저장 공간이 막혀 있어 새로고침하면 사라집니다'); };
  const saveR = () => { if (!demo) { store(RKEY, R); store('coin-ledger-time', updated); } };

  const EXCHANGES = ['업비트', '빗썸', '코인원', '코빗', '고팍스', '바이낸스', '바이비트', 'OKX', '비트겟', '게이트', 'MEXC', '쿠코인', '크라켄', '코인베이스', '기타'];
  const EX_COLOR = { 업비트: '#1b5fd0', 빗썸: '#d9641e', 코인원: '#1f6fe0', 코빗: '#17489e', 고팍스: '#5a46c8', 바이낸스: '#b98a08', 바이비트: '#b9750d', OKX: '#4a5266', 비트겟: '#0b8c97', 게이트: '#2456d6', MEXC: '#1763d8', 쿠코인: '#17906f', 크라켄: '#6a45d8', 코인베이스: '#1b54e8', 기타: '#5d6880' };
  const KO = { btc: '비트코인', eth: '이더리움', xrp: '엑스알피 리플', sol: '솔라나', doge: '도지코인', ada: '에이다 카르다노', trx: '트론', avax: '아발란체', link: '체인링크', dot: '폴카닷', sui: '수이', apt: '앱토스', stx: '스택스', near: '니어프로토콜', manta: '만타네트워크', strk: '스타크넷', usdt: '테더', usdc: '유에스디코인', bnb: '비앤비 바이낸스코인', shib: '시바이누', pepe: '페페', arb: '아비트럼', op: '옵티미즘', pol: '폴리곤', ltc: '라이트코인', bch: '비트코인캐시', etc: '이더리움클래식', xlm: '스텔라루멘', hbar: '헤데라', atom: '코스모스', algo: '알고랜드', ton: '톤코인', gram: '톤코인 그램', icp: '인터넷컴퓨터', fil: '파일코인', sei: '세이', tao: '비트텐서', kaia: '카이아', wemix: '위믹스', icx: '아이콘', sand: '샌드박스', mana: '디센트럴랜드', axs: '엑시인피니티', aave: '에이브', uni: '유니스왑', ondo: '온도파이낸스', wld: '월드코인', ena: '에테나', hype: '하이퍼리퀴드' };

  // ───────── 숫자 표시 ─────────
  const conv = (usd) => (S.cur === 'KRW' ? usd * fx : usd);
  function money(usd, short) {
    if (usd === null || usd === undefined) return '가격 없음';
    const v = conv(usd), a = Math.abs(v), sign = v < 0 ? '-' : '';
    if (S.cur === 'KRW') {
      if (!fx) return '$' + a.toLocaleString('en-US', { maximumFractionDigits: 2 });
      if (short && a >= 1e8) return `${sign}${(a / 1e8).toLocaleString('ko-KR', { maximumFractionDigits: 2 })}억원`;
      if (short && a >= 1e4) return `${sign}${Math.round(a / 1e4).toLocaleString('ko-KR')}만원`;
      return `${sign}${a < 100 && a > 0 ? a.toLocaleString('ko-KR', { maximumSignificantDigits: 3 }) : Math.round(a).toLocaleString('ko-KR')}원`;
    }
    if (short && a >= 1e6) return `${sign}$${(a / 1e6).toLocaleString('en-US', { maximumFractionDigits: 2 })}M`;
    if (short && a >= 1e4) return `${sign}$${(a / 1e3).toLocaleString('en-US', { maximumFractionDigits: 1 })}K`;
    return `${sign}$${a < 1 && a > 0 ? a.toLocaleString('en-US', { maximumSignificantDigits: 3 }) : a.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  const qty = (n) => { const a = Math.abs(n); return n.toLocaleString('ko-KR', a >= 1000 ? { maximumFractionDigits: 2 } : a >= 1 ? { maximumFractionDigits: 4 } : { maximumSignificantDigits: 4 }); };
  const pct = (x) => (x >= 0.9995 ? '100%' : x >= 0.1 ? (x * 100).toFixed(1) + '%' : x > 0.001 ? (x * 100).toFixed(2) + '%' : x > 0 ? '0.1% 미만' : '0%');
  const chg = (c) => (c === undefined || c === null || !Number.isFinite(c) ? '' : `<span class="${c > 0 ? 'up' : c < 0 ? 'down' : ''}">${c > 0 ? '+' : ''}${c.toFixed(2)}%</span>`);
  const short = (a) => (a.length > 18 ? a.slice(0, 8) + '…' + a.slice(-6) : a);
  function logo(name, url, cls = '', color) {
    const img = /^https:\/\//.test(url || '') ? `<img src="${esc(url)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : '';
    return `<span class="logo ${cls}" aria-hidden="true"${color ? ` style="background:${color};color:#fff"` : ''}>${esc([...String(name || '?')].slice(0, 2).join(''))}${img}</span>`;
  }
  // 로고를 못 불러오면 글자 로고를 보여준다
  document.addEventListener('error', (e) => { if (e.target.tagName === 'IMG') e.target.remove(); }, true);

  let toastTimer;
  function toast(t) { const e = $('toast'); e.textContent = t; e.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => (e.hidden = true), 3800); }

  // ───────── 시세(거래소 코인) · 환율 ─────────
  async function loadMarket() {
    const jobs = [
      CM.getJSON('https://api.coinpaprika.com/v1/tickers?limit=3000', null, { timeout: 20000 }).then((a) => {
        coins = a.map((c) => ({ id: c.id, symbol: c.symbol, name: c.name, rank: c.rank || 9999, price: c.quotes.USD.price, change: c.quotes.USD.percent_change_24h }));
        coinError = '';
        store('coin-ledger-coins', coins.slice(0, 1200));
      }).catch(() => { if (!coins.length) coins = load('coin-ledger-coins', []); coinError = '거래소 코인 시세를 새로 받지 못했습니다' + (coins.length ? '. 마지막으로 받은 시세를 표시합니다' : ''); }),
      CM.getJSON('https://open.er-api.com/v6/latest/USD').then((j) => { if (j.rates?.KRW) { fx = j.rates.KRW; store('coin-ledger-fx', fx); } }).catch(() => {}),
    ];
    if (CM.hasServer()) {
      jobs.push(CM.cached('upbit-ko', 72, () => CM.relay('upbit', 'market/all').then((a) => Object.fromEntries(a.filter((m) => m.market.startsWith('KRW-')).map((m) => [m.market.slice(4).toLowerCase(), m.korean_name]))))
        .then((m) => { for (const [k, v] of Object.entries(m)) KO[k] = (KO[k] ? KO[k] + ' ' : '') + v; }).catch(() => {}));
    }
    await Promise.all(jobs);
  }
  const KRW_COIN = () => ({ id: 'krw', symbol: 'KRW', name: '원화 예치금', rank: 0, price: fx ? 1 / fx : 0, change: 0 });
  const coinOf = (id) => (id === 'krw' ? KRW_COIN() : coins.find((c) => c.id === id));
  const coinLogo = (id) => (id === 'krw' ? '' : `https://static.coinpaprika.com/coin/${id}/logo.png`);

  // ───────── 조회 ─────────
  async function refresh(ids) {
    if (demo) return;
    const list = S.wallets.filter((x) => (ids ? ids.includes(x.id) : true) && !busy[x.id]);
    list.forEach((x) => (busy[x.id] = '대기 중'));
    render();
    const market = loadMarket().then(render);
    await CM.pool(list, 2, async (x) => {
      busy[x.id] = '조회 중';
      renderMine();
      try {
        const r = await CM.fetchWallet(x.address, (n, total) => { busy[x.id] = `체인 ${n}/${total} 확인 중`; const e = document.querySelector(`[data-stat="${x.id}"]`); if (e) e.lastChild.textContent = busy[x.id]; });
        const prices = await CM.loadPrices(r.raw.flatMap((i) => [i.priceKey, i.altKey]));
        if (prices._failed) r.warnings.push('시세 일부를 받지 못했습니다');
        R[x.id] = { items: CM.applyPrices(r.raw, prices).filter((i) => i.value === null || Math.abs(i.value) >= 0.005).slice(0, 1500), warnings: r.warnings, notes: r.notes, source: r.source, defiMissing: r.defiMissing, resolved: r.resolved, t: Date.now(), chains: {} };
        for (const i of R[x.id].items) R[x.id].chains[i.chain] ||= CM.chainInfo(i.chain);
      } catch (e) {
        // 실패하면 이전 값은 남기고 실패했다고 알린다
        R[x.id] = { ...(R[x.id] || { items: [], chains: {} }), error: /fetch|network|load failed/i.test(e.message) ? '서버에 연결하지 못했습니다' : e.message || '조회 실패' };
      }
      if (!S.wallets.includes(x)) delete R[x.id];
      delete busy[x.id];
      updated = Date.now();
      saveR();
      render();
    });
    await market;
    updated = Date.now();
    saveR();
    render();
  }

  // ───────── 디파이 직접 입력 ─────────
  const SIDE = { in: '예치', stake: '스테이킹', loan: '대출' };
  // 기본 스테이킹을 자동으로 세는 체인
  const AUTO_STAKE = new Set(['tron', 'ada', 'dot', 'ksm', 'sui', 'apt', 'sol', 'stx', 'ton', 'near', 'egld', 'icx', 'tao', 'hyperliquid', 'atom', 'osmo', 'inj', 'tia', 'seic', 'dydx', 'kavac', 'luna', 'lunc', 'axl', 'akt', 'saga', 'croc', 'baby', 'xpla']);
  // 디파이 예치를 자동으로 가져올 공개 API가 마땅치 않은 체인
  const NO_AUTO = ['sol', 'sui', 'apt', 'strk', 'ton', 'ada', 'near', 'tron', 'stx'];
  const ARROW = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M4 2h6v6M10 2 3 9"/></svg>';
  const addrOf = (x) => R[x.id]?.resolved || x.address;
  const ext = (l, text, cls = '') => `<a class="ext ${cls}" href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">${esc(text)}${ARROW}<span class="sr">새 창</span></a>`;
  /** 지갑이 쓸 수 있는 체인. 잔액이 있는 체인을 앞에 둔다 */
  function chainsOf(x) {
    const held = {};
    for (const i of B?.all || []) if (i.holder === x.id) held[i.group] = (held[i.group] || 0) + Math.abs(i.value || 0);
    const l = CM.walletChains(x.address);
    for (const k of Object.keys(held)) if (!l.includes(k)) l.push(k);
    return l.map((k, n) => [k, held[k] ?? -1, n]).sort((a, b) => b[1] - a[1] || a[2] - b[2]).map(([key, v]) => ({ key, held: v >= 0, name: CM.chainInfo(key).name }));
  }
  /** 지갑 목록에 보여줄 확인 링크 */
  function walletLinks(x) {
    const all = chainsOf(x), out = [];
    if (all.some((c) => c.key.startsWith('evm:'))) for (const l of CM.defiLinks('evm:1', addrOf(x))) out.push(ext(l, `${l.name}에서 디파이 확인`, 's'));
    const own = all.filter((c) => !c.key.startsWith('evm:') && !['btc', 'hyperliquid'].includes(c.key)), held = own.filter((c) => c.held);
    for (const c of (held.length ? held : own).slice(0, 4)) {
      const l = CM.defiLinks(c.key, addrOf(x))[0];
      if (l) out.push(ext(l, `${c.name} ${l.defi ? '디파이 확인' : '탐색기'}`, 's'));
    }
    return out.join('');
  }
  const setHtml = (el, h) => { if (el._h !== h) { const v = el.value; el.innerHTML = el._h = h; if ([...(el.options || [])].some((o) => o.value === v)) el.value = v; } };
  function fillDefi() {
    const none = !S.wallets.length;
    $('fDefi').querySelectorAll('input,select,button').forEach((e) => (e.disabled = none));
    setHtml($('dfWallet'), S.wallets.map((x) => `<option value="${x.id}">${esc(x.label ? `${x.label} (${short(x.address)})` : short(x.address))}</option>`).join('') || '<option value="">지갑 없음</option>');
    const x = S.wallets.find((w) => w.id === $('dfWallet').value);
    setHtml($('dfChain'), x ? chainsOf(x).map((c) => `<option value="${esc(c.key)}">${esc(c.name)}${c.held ? ' (잔액 있음)' : ''}</option>`).join('') : '<option value="">체인</option>');
    if (!x) { $('dfLinks').innerHTML = ''; return; }
    const k = $('dfChain').value, name = CM.chainInfo(k).name, links = CM.defiLinks(k, addrOf(x));
    const src = k.startsWith('evm:') && R[x.id]?.source;
    const note = src ? `${src}에서 디파이를 이미 자동으로 집계합니다. 그 목록에 없는 것만 넣으세요.` : AUTO_STAKE.has(k) ? `${name} 기본 스테이킹은 자동으로 집계됩니다. 디파이 서비스에 맡긴 것만 넣으세요.` : '';
    setHtml($('dfLinks'), (links.length ? links.map((l) => ext(l, l.defi ? `${l.name}에서 디파이 확인` : `${l.name} (탐색기)`)).join('') : '<span class="muted">이 체인은 연결할 확인 사이트가 없습니다.</span>') + (note ? `<span class="muted" style="font-size:14px">${esc(note)}</span>` : ''));
  }
  function openDefi(walletId, chain) {
    setTab('defi');
    $('dfWallet').value = walletId; fillDefi();
    if (chain) { $('dfChain').value = chain; fillDefi(); }
    document.querySelector('.add').scrollIntoView({ block: 'center' });
    $('dfName').focus({ preventScroll: true });
  }

  // ───────── 집계 ─────────
  const NORM = { 'USD₮': 'USDT', 'USD₮0': 'USDT', USDT0: 'USDT', 'USDT.E': 'USDT', 'USDC.E': 'USDC', USDBC: 'USDC' };
  function build() {
    const D = demo ? window.DEMO : null;
    const wallets = D ? D.wallets : S.wallets, res = D ? D.results : R, cex = D ? D.cex : S.cex, defi = D ? D.defi || [] : S.defi;
    const all = [], doubt = [];
    for (const x of wallets) for (const i of res[x.id]?.items || []) {
      const it = { ...i, group: i.chain, info: res[x.id].chains?.[i.chain] || CM.chainInfo(i.chain), holder: x.id, holderName: x.label || short(x.address), address: undefined };
      (i.doubt ? doubt : all).push(it);
    }
    for (const c of cex) {
      const m = D ? c : coinOf(c.coinId);
      const price = m?.price || null;
      all.push({ group: 'cex:' + c.ex, isCex: true, info: { name: c.ex }, holder: 'cex:' + c.ex, holderName: c.ex, symbol: c.symbol, name: c.name, amount: c.amount, price, change: m?.change, value: price ? price * c.amount : null, kind: 'cex', logo: coinLogo(c.coinId) });
    }
    // 직접 입력한 디파이: 지갑이 속한 체인의 보유액에 더한다 (대출은 뺀다)
    for (const c of defi) {
      const x = wallets.find((w) => w.id === c.w);
      if (!x) continue;
      const m = D ? c : coinOf(c.coinId), price = m?.price || null, amount = c.side === 'loan' ? -c.amount : c.amount;
      all.push({ group: c.chain, info: CM.chainInfo(c.chain), chain: c.chain, holder: x.id, holderName: x.label || short(x.address), symbol: c.symbol, name: c.name, amount, price, change: m?.change, value: price ? price * amount : null, kind: c.side === 'stake' ? 'stake' : 'defi', protocol: `${[c.app, SIDE[c.side]].filter(Boolean).join(' ')}, 직접 입력`, manual: true, logo: coinLogo(c.coinId) });
    }
    const groups = new Map(), assets = new Map();
    let total = 0, prev = 0, known = 0;
    const mix = { token: 0, stake: 0, cex: 0 };
    for (const i of all) {
      if (!groups.has(i.group)) groups.set(i.group, { key: i.group, ...i.info, isCex: !!i.isCex, items: [], value: 0 });
      const g = groups.get(i.group);
      g.items.push(i);
      if (i.value === null) continue;
      g.value += i.value;
      total += i.value;
      if (Number.isFinite(i.change) && i.change > -100) { prev += i.value / (1 + i.change / 100); known += i.value; }
      mix[i.isCex ? 'cex' : i.kind === 'token' ? 'token' : 'stake'] += i.value;
      const s = NORM[i.symbol.toUpperCase()] || i.symbol.toUpperCase();
      if (!assets.has(s)) assets.set(s, { symbol: s, name: i.name, logo: i.logo, value: 0, amount: 0, items: [], w: 0, cv: 0 });
      const a = assets.get(s);
      a.value += i.value; a.amount += i.amount; a.items.push(i); a.logo ||= i.logo;
      if (Number.isFinite(i.change)) { a.cv += i.change * Math.abs(i.value); a.w += Math.abs(i.value); }
    }
    for (const a of assets.values()) a.change = a.w ? a.cv / a.w : undefined;
    return {
      wallets, res, cex, all, doubt, total, mix,
      groups: [...groups.values()].sort((a, b) => b.value - a.value),
      assets: [...assets.values()].sort((a, b) => b.value - a.value),
      change: total > 0 && known / total > 0.7 && prev > 0 ? (known / prev - 1) * 100 : undefined,
    };
  }

  // ───────── 그리기 ─────────
  let B;
  function render() {
    B = build();
    const has = B.wallets.length || B.cex.length, any = B.all.length > 0;
    document.documentElement.dataset.theme = S.theme;
    $('theme').textContent = S.theme === 'dark' ? '밝게' : '어둡게';
    document.querySelectorAll('[data-cur]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.cur === S.cur));
    document.querySelectorAll('[data-view]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.view === view));
    $('small').checked = S.small;
    $('empty').hidden = $('demoStart').hidden = !!has;
    $('demoNote').hidden = !demo;
    $('total').hidden = !has;
    $('main').hidden = !any;
    $('mineSec').hidden = !has || demo;
    document.querySelector('.add').hidden = demo;
    const working = Object.keys(busy).length;
    $('refresh').disabled = !!working || !has || demo;
    $('refresh').innerHTML = working ? '<span class="spin"></span>조회 중' : '새로고침';
    if (has) renderTotal(working);
    if (any) { renderMap(); renderPick(); renderTable(); renderChains(); }
    renderMine();
    if (tab === 'defi') fillDefi();
    renderAlerts(working);
    const src = [...new Set(B.wallets.map((x) => B.res[x.id]?.source).filter(Boolean))];
    $('prov').textContent = src.join(', ') || '설정된 제공사 없음';
  }

  function renderTotal(working) {
    $('sum').textContent = B.all.length || !working ? money(B.total) : '조회 중';
    const other = S.cur === 'KRW' ? '$' + B.total.toLocaleString('en-US', { maximumFractionDigits: 0 }) : fx ? Math.round(B.total * fx).toLocaleString('ko-KR') + '원' : '';
    const bits = [`<span>${other}</span>`];
    if (B.change !== undefined) bits.push(`<span>24시간 ${chg(B.change)}</span>`);
    if (updated && !demo) bits.push(`<span>${new Date(updated).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Seoul' })} 기준</span>`);
    $('sub').innerHTML = bits.join('');
    const parts = [['지갑에 보유', B.mix.token, '--c1'], ['예치·스테이킹', B.mix.stake, '--c2'], ['거래소', B.mix.cex, '--c3']];
    const sum = parts.reduce((s, p) => s + Math.max(0, p[1]), 0) || 1;
    $('mix').innerHTML = `<div class="strip" aria-hidden="true">${parts.filter((p) => p[1] > 0).map((p) => `<i style="flex:${p[1] / sum} 0 0;background:var(${p[2]})"></i>`).join('')}</div><dl>${parts.map((p) => `<dt><span class="dot" style="background:var(${p[2]})"></span><span>${p[0]}</span></dt><dd>${money(p[1])}</dd>`).join('')}</dl>`;
  }

  // 트리맵: 넓이 = 금액, 색 = 24시간 등락 (상승 빨강, 하락 파랑)
  const HEAT = [[-6, '#1f5fcf'], [-3, '#2b57a8'], [-1, '#344e80'], [1, '#4a5365'], [3, '#7c3d45'], [6, '#a43840'], [1e9, '#c9343d']];
  const heat = (c) => (c === undefined ? '#4a5365' : c <= -6 ? HEAT[0][1] : c <= -3 ? HEAT[1][1] : c <= -1 ? HEAT[2][1] : c < 1 ? HEAT[3][1] : c < 3 ? HEAT[4][1] : c < 6 ? HEAT[5][1] : HEAT[6][1]);
  function squarify(vals, W, H) {
    const sum = vals.reduce((a, b) => a + b, 0), out = [];
    let area = vals.map((v) => (v / sum) * W * H), x = 0, y = 0, w = W, h = H, row = [];
    const worst = (r, side) => { const s = r.reduce((a, b) => a + b, 0); return Math.max(...r.map((v) => Math.max((side * side * v) / (s * s), (s * s) / (side * side * v)))); };
    const flush = () => {
      const s = row.reduce((a, b) => a + b, 0);
      if (w >= h) { const cw = s / h; let cy = y; for (const v of row) { out.push([x, cy, cw, v / cw]); cy += v / cw; } x += cw; w -= cw; }
      else { const ch = s / w; let cx = x; for (const v of row) { out.push([cx, y, v / ch, ch]); cx += v / ch; } y += ch; h -= ch; }
      row = [];
    };
    while (area.length) {
      const side = Math.min(w, h);
      if (!row.length || worst([...row, area[0]], side) <= worst(row, side)) row.push(area.shift());
      else flush();
    }
    if (row.length) flush();
    return out;
  }
  // 글자 크기 1 기준 대략의 폭 (한글은 넓게)
  const textWidth = (t) => [...t].reduce((n, c) => n + (c > '\u2e80' ? 1 : c === ' ' ? 0.3 : 0.7), 0);
  function renderMap() {
    const el = $('map');
    const pos = B.assets.filter((a) => a.value > 0), sum = pos.reduce((s, a) => s + a.value, 0);
    $('hAssets').parentElement.parentElement.hidden = !pos.length;
    if (!pos.length) return;
    const W = el.clientWidth || 1000, H = el.clientHeight || 400;
    const max = W < 600 ? 8 : 14;
    let top = pos.filter((a, i) => i < max && a.value / sum > 0.004);
    const rest = pos.slice(top.length), restSum = rest.reduce((s, a) => s + a.value, 0);
    const tiles = top.map((a) => ({ ...a, key: a.symbol }));
    if (rest.length) tiles.push({ symbol: `그 외 ${rest.length}종`, key: '', value: Math.max(restSum, sum * 0.004), real: restSum });
    el.innerHTML = squarify(tiles.map((t) => t.value), W, H).map(([x, y, w, h], i) => {
      const t = tiles[i], v = t.real ?? t.value, big = Math.min(w / 5.2, h / 3.4, 34), fs = Math.max(12, big);
      const showName = w > 38 && h > 24, showVal = w > 84 && h > 62, showPct = w > 84 && h > 88;
      return `<button class="tile" ${t.key ? `data-asset="${esc(t.key)}" aria-expanded="${openAsset === t.key}"` : 'data-rest="1"'} data-i="${i}" aria-label="${esc(`${t.symbol} ${money(v)}, 비중 ${pct(v / sum)}`)}" style="left:${x}px;top:${y}px;width:${Math.max(0, w - 2)}px;height:${Math.max(0, h - 2)}px;background:${heat(t.key ? t.change : undefined)}${showVal ? '' : ';padding:4px 6px'}">
        ${showName ? `<strong style="font-size:${Math.min(fs, (w - 24) / Math.max(2.4, textWidth(t.symbol)))}px">${esc(t.symbol)}</strong>` : ''}
        ${showVal ? `<span class="foot">${money(v, true)}${showPct ? `<br>${pct(v / sum)}${t.change !== undefined && t.key ? `, ${t.change > 0 ? '+' : ''}${t.change.toFixed(1)}%` : ''}` : ''}</span>` : ''}</button>`;
    }).join('');
    el._tiles = tiles; el._sum = sum;
    $('scale').innerHTML = `넓이는 보유 금액, 색은 24시간 등락입니다. <span>6% 이상 하락</span>${HEAT.map((c) => `<i style="background:${c[1]}"></i>`).join('')}<span>6% 이상 상승</span>`;
  }

  /** 가로 막대 목록 */
  const bars = (list, max) => `<ul class="bars">${list.map((b) => `<li data-tip="${esc(b.tip || '')}" tabindex="${b.tip ? 0 : -1}"><div class="top"><span>${b.label}</span><span class="num">${money(b.value)}</span></div><div class="track"><i style="width:${Math.max(0, (b.value / max) * 100)}%"></i></div><div class="low">${b.low || ''}</div></li>`).join('')}</ul>`;

  function renderPick() {
    const a = B.assets.find((x) => x.symbol === openAsset), el = $('pick');
    el.hidden = !a;
    if (!a) return;
    const m = new Map();
    for (const i of a.items) { const k = i.group + i.holder; if (!m.has(k)) m.set(k, { label: i.isCex ? esc(i.info.name) : `${esc(i.info.name)} <span class="muted">${esc(i.holderName)}</span>`, value: 0, amount: 0 }); const g = m.get(k); g.value += i.value; g.amount += i.amount; }
    const list = [...m.values()].sort((x, y) => y.value - x.value);
    el.innerHTML = `<h3>${esc(a.symbol)} 보유 위치</h3>${bars(list.map((x) => ({ ...x, low: `${qty(x.amount)}개, ${pct(x.value / a.value)}` })), Math.max(...list.map((x) => x.value)))}`;
  }

  function renderTable() {
    if ($('assetTable').hidden) return;
    $('assetTable').innerHTML = `<table><thead><tr><th>자산</th><th>수량</th><th>24시간</th><th>평가액</th><th>비중</th></tr></thead><tbody>${B.assets.filter((a) => !S.small || Math.abs(a.value) >= 1).map((a) => `<tr><td><div class="coin">${logo(a.symbol, a.logo, 's')}<div>${esc(a.symbol)}</div></div></td><td>${qty(a.amount)}</td><td>${chg(a.change)}</td><td>${money(a.value)}</td><td>${pct(a.value / B.total)}</td></tr>`).join('')}</tbody></table>`;
  }

  const KIND = { stake: '스테이킹', defi: '디파이' };
  function detail(g) {
    const holders = new Map(), rows = new Map();
    for (const i of g.items) {
      if (!holders.has(i.holder)) holders.set(i.holder, { id: i.holder, name: i.holderName, value: 0, items: [] });
      const h = holders.get(i.holder);
      h.value += i.value || 0; h.items.push(i);
      const k = [i.symbol, i.kind, i.protocol || '', i.price].join('|');
      if (!rows.has(k)) rows.set(k, { ...i, amount: 0, value: i.value === null ? null : 0 });
      const r = rows.get(k);
      r.amount += i.amount; if (i.value !== null) r.value += i.value;
    }
    const hs = [...holders.values()].sort((a, b) => b.value - a.value);
    let rs = [...rows.values()].sort((a, b) => (b.value ?? -1e18) - (a.value ?? -1e18));
    const tiny = S.small ? rs.filter((r) => r.value === null || Math.abs(r.value) < 1).length : 0;
    if (S.small) rs = rs.filter((r) => r.value !== null && Math.abs(r.value) >= 1);
    const max = Math.max(1e-9, ...rs.map((r) => r.value || 0));
    const gross = [...rows.values()].reduce((s, r) => s + Math.max(0, r.value || 0), 0) || 1; // 대출을 빼기 전 금액 기준 비중
    const left = g.isCex ? '' : `<div><h3>지갑별 보유액</h3>${bars(hs.map((h) => {
      const w = B.wallets.find((x) => x.id === h.id);
      const best = h.items.filter((i) => i.value).sort((a, b) => b.value - a.value).slice(0, 4);
      return { value: h.value, label: esc(h.name), low: `<span class="mono">${esc(short(w?.address || ''))}</span> ${pct(g.value ? h.value / g.value : 0)}${w && !demo ? `<div class="links" style="margin-top:6px">${CM.defiLinks(g.key, addrOf(w)).map((l) => ext(l, l.defi ? `${l.name}에서 디파이 확인` : `${l.name} 탐색기`, 's')).join('')}<button class="icon" data-defi="${esc(w.id + '|' + g.key)}">디파이 직접 입력</button></div>` : ''}`, tip: `${h.name}\n` + best.map((i) => `${i.symbol} ${money(i.value)}`).join('\n') };
    }), Math.max(1e-9, ...hs.map((h) => h.value)))}</div>`;
    return `<div class="detail${g.isCex ? ' solo' : ''}">${left}<div class="scroll"><h3>코인별 보유액</h3>${rs.length ? `<table><thead><tr><th>코인</th><th>수량</th><th class="hide-s">가격</th><th>평가액</th><th class="hide-s">비중</th></tr></thead><tbody>${rs.map((r) => `<tr><td><div class="coin">${logo(r.symbol, r.logo, 's')}<div>${esc(r.symbol)}${r.kind !== 'token' && r.kind !== 'cex' ? `<small>${esc(r.protocol || KIND[r.kind])}</small>` : r.name && r.name !== r.symbol ? `<small>${esc(r.name)}</small>` : ''}</div></div></td><td>${qty(r.amount)}</td><td class="hide-s">${r.price ? money(r.price) : ''}<div style="font-size:12.5px">${chg(r.change)}</div></td><td>${money(r.value)}</td><td class="hide-s">${r.value > 0 ? `<div class="share">${pct(r.value / gross)}<span class="track"><i style="width:${(r.value / max) * 100}%"></i></span></div>` : ''}</td></tr>`).join('')}</tbody></table>` : ''}${tiny ? `<p class="muted" style="font-size:13.5px">1달러 미만이거나 가격이 없는 ${tiny}종을 숨겼습니다.</p>` : ''}</div></div>`;
  }
  function renderChains() {
    const list = B.groups.filter((g) => (view === 'all' || (view === 'cex') === g.isCex) && (!S.small || Math.abs(g.value) >= 1));
    const max = Math.max(1e-9, ...list.map((g) => g.value));
    const focus = document.activeElement?.dataset?.row;
    $('chains').innerHTML = list.map((g) => {
      const open = openRow === g.key, n = new Set(g.items.map((i) => i.holder)).size, k = new Set(g.items.map((i) => i.symbol)).size;
      return `<li><button class="row" data-row="${esc(g.key)}" aria-expanded="${open}">${logo(g.name, g.logo, '', g.isCex ? EX_COLOR[g.name] || EX_COLOR.기타 : '')}<span class="nm"><b>${esc(g.name)}</b><small>${g.isCex ? `거래소, 코인 ${k}종` : `지갑 ${n}개, 코인 ${k}종`}</small></span><span class="track"><i style="width:${Math.max(0, (g.value / max) * 100)}%"></i></span><span class="num"><b>${money(g.value)}</b></span><span class="num muted pct">${pct(Math.max(0, B.total ? g.value / B.total : 0))}</span><span class="chev" aria-hidden="true"></span></button>${open ? detail(g) : ''}</li>`;
    }).join('') || `<li class="muted" style="padding:18px 4px">표시할 보유액이 없습니다.${S.small ? ' 1달러 미만 숨기기를 꺼 보세요.' : ''}</li>`;
    if (focus) document.querySelector(`[data-row="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true });
  }

  function renderMine() {
    if (demo) return;
    // 이름이나 수량을 고치는 중이면 건드리지 않는다
    const ae = document.activeElement;
    if ($('wallets').contains(ae) && ae.matches('input')) return;
    const sums = {};
    for (const i of B.all) sums[i.holder] = (sums[i.holder] || 0) + (i.value || 0);
    $('wallets').innerHTML = S.wallets.map((x) => {
      const r = R[x.id], warn = [...(r?.warnings || []), ...(r?.notes || [])];
      const stat = busy[x.id] ? `<div class="stat" data-stat="${x.id}"><span class="spin"></span><span>${esc(busy[x.id])}</span></div>`
        : r?.error ? `<div class="stat" style="color:var(--danger)">조회하지 못했습니다: ${esc(r.error)}${r.t ? '. 이전에 받은 잔액을 표시합니다' : ''}</div>`
          : warn.length ? `<details class="stat"><summary>확인하지 못한 항목 ${warn.length}건</summary><ul>${warn.map((t) => `<li>${esc(t)}</li>`).join('')}</ul></details>` : '';
      return `<div class="item"><div><input class="name" data-name="${x.id}" value="${esc(x.label || '')}" placeholder="이름 없음" maxlength="24" aria-label="지갑 이름"><div class="muted" style="font-size:13px"><span class="mono" title="${esc(x.address)}">${esc(short(x.address))}</span> ${esc(CM.detect(x.address).label || '')}</div></div><div style="text-align:right"><b>${r ? money(sums[x.id] || 0) : ''}</b><div class="acts"><button class="icon" data-copy="${x.id}">복사</button><button class="icon" data-re="${x.id}"${busy[x.id] ? ' disabled' : ''}>다시 조회</button><button class="icon" data-del="${x.id}">삭제</button></div></div>${stat}${((l) => (l ? `<div class="links" style="grid-column:1/-1;margin-top:6px">${l}<button class="icon" data-defi="${x.id}">디파이 직접 입력</button></div>` : ''))(walletLinks(x))}${S.defi.filter((c) => c.w === x.id).map((c) => {
        const m = coinOf(c.coinId), v = m?.price ? money(m.price * c.amount * (c.side === 'loan' ? -1 : 1)) : '가격 없음', what = `${CM.chainInfo(c.chain).name} ${c.app || ''} ${SIDE[c.side]}`.replace(/ +/g, ' ');
        return `<div class="sub-item"><div class="coin">${logo(c.symbol, coinLogo(c.coinId), 's')}<div>${esc(c.symbol)} <span class="muted">${esc(what)}</span><small>${v}${c.t ? `, ${new Date(c.t).toLocaleDateString('ko-KR', { month: 'long', day: 'numeric', timeZone: 'Asia/Seoul' })} 직접 입력` : ''}</small></div></div><div class="acts"><input class="field qty" data-dqty="${c.id}" inputmode="decimal" value="${c.amount}" aria-label="${esc(`${what} ${c.symbol} 수량`)}"><button class="icon" data-ddel="${c.id}">삭제</button></div></div>`;
      }).join('')}</div>`;
    }).join('') || '<p class="muted">아직 추가한 지갑이 없습니다.</p>';
    if ($('cexes').contains(document.activeElement) && document.activeElement.matches('input')) return;
    const by = {};
    for (const c of S.cex) (by[c.ex] ||= []).push(c);
    $('cexes').innerHTML = Object.entries(by).map(([ex, list]) => list.map((c) => {
      const m = coinOf(c.coinId);
      return `<div class="item"><div class="coin">${logo(c.symbol, coinLogo(c.coinId), 's')}<div>${esc(c.symbol)} <span class="muted">${esc(ex)}</span><small>${m?.price ? money(m.price * c.amount) : '가격 없음'}</small></div></div><div class="acts"><input class="field qty" data-qty="${c.id}" inputmode="decimal" value="${c.amount}" aria-label="${esc(ex)} ${esc(c.symbol)} 수량"><button class="icon" data-cdel="${c.id}">삭제</button></div></div>`;
    }).join('')).join('') || '<p class="muted">아직 입력한 거래소 보유량이 없습니다.</p>';
  }

  function renderAlerts(working) {
    const out = [];
    if (!demo) {
      const evmW = B.wallets.filter((x) => R[x.id]?.defiMissing && !R[x.id].error);
      if (evmW.length && !working) out.push(`<p>EVM 디파이 예치 자산은 빠져 있습니다. ${CM.hasServer() ? '서버에 데이터 제공사 키를 넣거나 무료 한도가 회복되면 함께 집계됩니다.' : '배포한 사이트에서 데이터 제공사 키를 넣으면 함께 집계됩니다.'} 디뱅크에서 확인해 직접 입력해도 됩니다.</p><button class="btn" data-defi="${evmW[0].id}">직접 입력하기</button>`);
      // 자동 집계가 안 되는 체인에 잔액이 있는데 직접 입력한 것도 없으면 알려준다
      const miss = working || S.hideNote ? [] : B.groups.filter((g) => NO_AUTO.includes(g.key) && g.value > 1 && !g.items.some((i) => i.manual));
      if (miss.length) out.push(`<p>${esc(miss.map((g) => g.name).join(', '))}의 디파이 예치는 자동으로 집계되지 않습니다. 확인 링크에서 보고 직접 입력하세요.</p><button class="btn" data-defi="${esc(miss[0].items[0].holder + '|' + miss[0].key)}">직접 입력하기</button><button class="btn link" id="hideNote">다시 보지 않기</button>`);
      const bad = B.wallets.filter((x) => !busy[x.id] && (R[x.id]?.error || R[x.id]?.warnings?.length));
      if (bad.length) out.push(`<p>지갑 ${bad.length}개에서 일부 체인을 확인하지 못해 총액이 실제보다 적을 수 있습니다.</p><button class="btn" id="goMine">확인하지 못한 항목 보기</button>`);
      if (coinError && S.cex.length) out.push(`<p>${esc(coinError)}</p>`);
      if (S.cur === 'KRW' && !fx && B.all.length) out.push('<p>환율을 받지 못해 달러로 표시합니다.</p>');
    }
    const d = B.doubt.filter((i) => i.value > 1);
    if (d.length) out.push(`<p>가격이 검증되지 않은 토큰 ${d.length}종(표시가 합계 ${money(d.reduce((s, i) => s + i.value, 0))})은 스팸일 수 있어 총액에서 뺐습니다.</p><button class="btn" id="showDoubt">목록 보기</button>`);
    $('alerts').innerHTML = out.map((t) => `<div class="note">${t}</div>`).join('');
  }

  // ───────── 입력 ─────────
  const hint = (t, bad) => { $('hint').textContent = t; $('hint').classList.toggle('bad', !!bad); };
  const HINT = { addr: '비트코인, 이더리움, 솔라나, 트론, 카르다노, 폴카닷, 만타, 스타크넷, 앱토스, 수이, 스택스, 도지 등 주소를 보고 체인을 자동으로 알아냅니다.', cex: '같은 거래소에 같은 코인을 다시 넣으면 수량이 새 값으로 바뀝니다. 원화 예치금은 KRW로 찾으세요.', defi: '확인 사이트에서 본 코인과 수량을 그대로 넣으세요. LP는 두 코인을 따로 넣습니다. jitoSOL처럼 지갑에 이미 잡힌 예치 증표를 또 넣으면 두 번 더해집니다.' };
  function setTab(t) {
    tab = t;
    document.querySelectorAll('[data-tab]').forEach((b) => b.setAttribute('aria-selected', b.dataset.tab === t));
    $('fAddr').hidden = t !== 'addr'; $('fCex').hidden = t !== 'cex'; $('fDefi').hidden = t !== 'defi';
    if (t === 'defi') fillDefi();
    hint(t === 'defi' && !S.wallets.length ? '먼저 지갑 주소를 추가하세요' : HINT[t]);
  }
  const lines = () => $('inAddr').value.split(/[\n,;]+/).map((s) => s.trim()).filter(Boolean);
  $('inAddr').addEventListener('input', () => {
    const el = $('inAddr');
    el.style.height = '42px'; el.style.height = Math.min(200, el.scrollHeight + 2) + 'px';
    const l = lines();
    if (!l.length) return hint(HINT.addr);
    const d = l.map(CM.detect), bad = d.filter((x) => x.error);
    if (bad.length) return hint((l.length > 1 ? `${l.length}개 중 ${bad.length}개: ` : '') + bad[0].error, true);
    const mv = d.some((x) => x.type === 'move') ? ' 이더리움 개인키도 같은 모양이니 주소가 맞는지 한 번 더 확인하세요.' : '';
    hint(`${[...new Set(d.map((x) => x.label))].join(', ')} 주소로 인식했습니다.${mv}`);
  });
  $('inAddr').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('fAddr').requestSubmit(); } });
  $('fAddr').addEventListener('submit', (e) => {
    e.preventDefault();
    const l = lines(), added = [], bad = [];
    let dup = 0;
    if (!l.length) return hint('지갑 주소를 입력하세요', true);
    if (CM.detect($('inAddr').value).secret) { $('inAddr').value = ''; return hint('개인키나 복구 문구로 보여 지웠습니다. 저장하거나 전송하지 않았습니다. 주소만 입력하세요', true); }
    for (const a of l) {
      const d = CM.detect(a);
      if (d.error) { bad.push(d.secret ? '' : a); if (d.secret) hint(d.error, true); continue; }
      const same = (x) => (d.type === 'evm' || d.type === 'move' ? x.address.toLowerCase() === d.address.toLowerCase() : x.address === d.address);
      if (S.wallets.some(same)) { dup++; continue; }
      const base = $('inLabel').value.trim();
      const w = { id: uid(), address: d.address, label: base ? base + (l.length > 1 ? ' ' + (added.length + 1) : '') : '' };
      S.wallets.push(w); added.push(w.id);
    }
    save();
    $('inAddr').value = bad.filter(Boolean).join('\n');
    if (added.length) $('inLabel').value = '';
    $('inAddr').dispatchEvent(new Event('input'));
    if (dup) toast(`이미 추가한 주소 ${dup}개는 건너뛰었습니다`);
    if (added.length) refresh(added); else render();
  });

  function search(q) {
    q = q.trim().toLowerCase();
    if (!q) return [];
    const all = [KRW_COIN(), ...coins], score = (c) => {
      const s = c.symbol.toLowerCase(), ko = KO[s] || (c.id === 'krw' ? '원화 현금' : '');
      if (s === q) return 0;
      if (ko && ko.split(' ').some((k) => k === q)) return 1;
      if (ko && ko.includes(q)) return 2;
      if (c.name.toLowerCase() === q) return 1;
      if (s.startsWith(q)) return 3;
      if (c.name.toLowerCase().includes(q)) return 4;
      return 9;
    };
    // 같은 기호를 쓰는 다른 코인에 한글 이름이 붙지 않도록 순위가 가장 높은 것만 인정
    const first = {};
    for (const c of all) first[c.symbol.toLowerCase()] ??= c.id;
    return all.map((c) => { let s = score(c); if ((s === 1 || s === 2) && first[c.symbol.toLowerCase()] !== c.id && c.name.toLowerCase() !== q) s = 9; return [s, c]; }).filter((x) => x[0] < 9).sort((a, b) => a[0] - b[0] || a[1].rank - b[1].rank).slice(0, 8).map((x) => x[1]);
  }
  /** 코인 검색 입력칸. 거래소와 디파이 폼이 같이 쓴다 */
  function combo(inId, listId, qtyId, key) {
    const inp = $(inId), ul = $(listId), c = { pick: null };
    let options = [], at = 0;
    const draw = () => {
      ul.hidden = !options.length;
      inp.setAttribute('aria-expanded', !!options.length);
      inp.setAttribute('aria-activedescendant', options.length ? listId + at : '');
      ul.innerHTML = options.map((o, i) => `<li role="option" id="${listId}${i}" data-opt="${i}" aria-selected="${i === at}">${logo(o.symbol, coinLogo(o.id), 's')}<b>${esc(o.symbol)}</b><span>${esc((KO[o.symbol.toLowerCase()] || '').split(' ')[0] || o.name)}</span><span>${o.price ? money(o.price) : ''}</span></li>`).join('');
    };
    const choose = (o) => { c.pick = o; inp.value = `${o.symbol} ${o.name}`; options = []; draw(); $(qtyId).focus(); };
    inp.addEventListener('input', () => { c.pick = null; at = 0; options = search(inp.value); draw(); if (!options.length && inp.value.trim()) hint(coins.length ? '맞는 코인이 없습니다. 기호(예: BTC)로 찾아보세요' : '코인 목록을 받는 중입니다. 잠시 뒤 다시 입력하세요', true); else hint(HINT[key]); });
    inp.addEventListener('keydown', (e) => {
      if (e.isComposing || !options.length) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); at = (at + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length; draw(); }
      else if (e.key === 'Enter') { e.preventDefault(); choose(options[at]); }
      else if (e.key === 'Escape') { options = []; draw(); }
    });
    inp.addEventListener('blur', () => setTimeout(() => { options = []; draw(); }, 150));
    ul.addEventListener('mousedown', (e) => { const li = e.target.closest('[data-opt]'); if (li) { e.preventDefault(); choose(options[+li.dataset.opt]); } });
    c.get = () => c.pick || search(inp.value)[0];
    c.clear = () => { c.pick = null; inp.value = $(qtyId).value = ''; };
    return c;
  }
  const cexCoin = combo('inCoin', 'coinList', 'inQty', 'cex'), dfCoin = combo('dfCoin', 'dfCoinList', 'dfQty', 'defi');
  const num = (s) => { const n = Number(String(s).replace(/[,\s]/g, '')); return Number.isFinite(n) && n >= 0 && String(s).trim() !== '' ? n : null; };
  $('fCex').addEventListener('submit', (e) => {
    e.preventDefault();
    const c = cexCoin.get(), n = num($('inQty').value), ex = $('inEx').value;
    if (!c) return hint('목록에서 코인을 고르세요', true);
    if (!n) return hint('수량을 숫자로 입력하세요', true);
    const old = S.cex.find((x) => x.ex === ex && x.coinId === c.id);
    if (old) old.amount = n; else S.cex.push({ id: uid(), ex, coinId: c.id, symbol: c.symbol, name: c.name, amount: n });
    save();
    cexCoin.clear();
    render(); hint(`${ex} ${c.symbol} ${qty(n)}개를 ${old ? '새 수량으로 바꿨습니다' : '추가했습니다'}`);
    $('inCoin').focus();
  });
  /** 같은 지갑·체인·서비스·종류·코인이면 수량을 새 값으로 바꾼다 */
  function putDefi(c) {
    const old = S.defi.find((x) => ['w', 'chain', 'side', 'coinId'].every((k) => x[k] === c[k]) && x.app.toLowerCase() === c.app.toLowerCase());
    if (old) Object.assign(old, { amount: c.amount, t: c.t }); else S.defi.push({ id: uid(), ...c });
    return !!old;
  }
  $('dfWallet').onchange = $('dfChain').onchange = fillDefi;
  $('fDefi').addEventListener('submit', (e) => {
    e.preventDefault();
    const c = dfCoin.get(), n = num($('dfQty').value), w = $('dfWallet').value, chain = $('dfChain').value, side = $('dfSide').value, app = $('dfName').value.trim();
    if (!w || !chain) return hint('먼저 지갑 주소를 추가하세요', true);
    if (!c) return hint('목록에서 코인을 고르세요', true);
    if (!n) return hint('수량을 숫자로 입력하세요', true);
    const old = putDefi({ w, chain, app, side, coinId: c.id, symbol: c.symbol, name: c.name, amount: n, t: Date.now() });
    save(); dfCoin.clear(); render();
    hint(`${CM.chainInfo(chain).name} ${app ? app + ' ' : ''}${SIDE[side]} ${c.symbol} ${qty(n)}개를 ${old ? '새 수량으로 바꿨습니다' : '추가했습니다'}`);
    $('dfCoin').focus();
  });

  // ───────── 클릭 ─────────
  function ask(title, text, yes, fn) {
    const d = $('dlg');
    d.innerHTML = `<h2 id="dlgT">${title}</h2><p>${text}</p><div style="display:flex;gap:8px;justify-content:flex-end"><button class="btn" data-close>취소</button><button class="btn main" data-yes>${yes}</button></div>`;
    d.querySelector('[data-yes]').onclick = () => { d.close(); fn(); };
    d.showModal();
  }
  document.addEventListener('click', (e) => {
    const t = e.target.closest('button,[data-close]');
    if (!t) return;
    const d = t.dataset;
    if ('close' in d) $('dlg').close();
    else if (d.tab) setTab(d.tab);
    else if (d.cur) { S.cur = d.cur; save(); render(); }
    else if (d.view) { view = d.view; render(); }
    else if (d.row) { openRow = openRow === d.row ? null : d.row; renderChains(); }
    else if (d.asset) { openAsset = openAsset === d.asset ? null : d.asset; renderMap(); renderPick(); document.querySelector(`[data-asset="${CSS.escape(d.asset)}"]`)?.focus(); }
    else if (d.rest) { $('assetTable').hidden = false; $('tblBtn').setAttribute('aria-expanded', true); renderTable(); $('assetTable').scrollIntoView({ block: 'nearest' }); }
    else if (d.copy) navigator.clipboard?.writeText(S.wallets.find((x) => x.id === d.copy).address).then(() => toast('주소를 복사했습니다'), () => toast('복사하지 못했습니다'));
    else if (d.re) refresh([d.re]);
    else if (d.del) { const x = S.wallets.find((w) => w.id === d.del); const n = S.defi.filter((c) => c.w === x.id).length; ask('지갑을 목록에서 삭제할까요?', `${esc(x.label || short(x.address))}. ${n ? `직접 입력한 디파이 ${n}건도 함께 삭제됩니다. ` : ''}지갑 자체에는 영향이 없습니다.`, '삭제', () => { S.wallets = S.wallets.filter((w) => w !== x); S.defi = S.defi.filter((c) => c.w !== x.id); delete R[x.id]; save(); saveR(); render(); }); }
    else if (d.defi) openDefi(...d.defi.split('|'));
    else if (d.ddel) { S.defi = S.defi.filter((c) => c.id !== d.ddel); save(); render(); }
    else if (d.cdel) { S.cex = S.cex.filter((c) => c.id !== d.cdel); save(); render(); }
  });
  $('refresh').onclick = () => refresh();
  $('theme').onclick = () => { S.theme = S.theme === 'dark' ? 'light' : 'dark'; save(); render(); };
  $('small').onchange = (e) => { S.small = e.target.checked; save(); render(); };
  $('tblBtn').onclick = () => { const h = ($('assetTable').hidden = !$('assetTable').hidden); $('tblBtn').setAttribute('aria-expanded', !h); $('tblBtn').textContent = h ? '표로 보기' : '표 닫기'; renderTable(); };
  $('mineSec').addEventListener('change', (e) => {
    const { name, qty: q, dqty } = e.target.dataset;
    if (name) { S.wallets.find((x) => x.id === name).label = e.target.value.trim(); save(); e.target.blur(); render(); }
    if (q || dqty) { const n = num(e.target.value), c = q ? S.cex.find((x) => x.id === q) : S.defi.find((x) => x.id === dqty); if (n && dqty) c.t = Date.now(); if (!n) { toast('수량을 숫자로 입력하세요'); e.target.value = c.amount; } else { c.amount = n; save(); e.target.blur(); render(); } }
  });
  $('alerts').addEventListener('click', (e) => {
    if (e.target.id === 'hideNote') { S.hideNote = true; save(); render(); }
    if (e.target.id === 'goMine') { document.querySelectorAll('#wallets details').forEach((x) => (x.open = true)); $('mineSec').scrollIntoView(); }
    if (e.target.id === 'showDoubt') {
      const l = B.doubt.filter((i) => i.value > 1).sort((a, b) => b.value - a.value);
      $('dlg').innerHTML = `<h2 id="dlgT">총액에서 뺀 토큰</h2><p class="muted">시세 서비스에서 확인되지 않는 가격입니다. 모르는 토큰이라면 거래하거나 승인하지 마세요.</p><div class="scroll"><table><thead><tr><th>토큰</th><th>체인</th><th>수량</th><th>표시가</th></tr></thead><tbody>${l.map((i) => `<tr><td>${esc(i.symbol)}</td><td>${esc(i.info.name)}</td><td>${qty(i.amount)}</td><td>${money(i.value)}</td></tr>`).join('')}</tbody></table></div><p style="text-align:right"><button class="btn" data-close>닫기</button></p>`;
      $('dlg').showModal();
    }
  });
  $('demoGo').onclick = () => { demo = true; openRow = null; if (!fx) fx = window.DEMO.fx; render(); scrollTo(0, 0); };
  $('demoEnd').onclick = () => { demo = false; openRow = openAsset = null; render(); $('inAddr').focus(); };

  // ───────── 백업 ─────────
  $('exp').onclick = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify({ app: 'coin-ledger', version: 1, wallets: S.wallets, cex: S.cex, defi: S.defi.map(({ w, id, ...c }) => ({ ...c, address: S.wallets.find((x) => x.id === w)?.address })) }, null, 2)], { type: 'application/json' }));
    a.download = `코인장부_백업_${new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' })}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };
  $('imp').onclick = () => $('impFile').click();
  $('impFile').onchange = async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try {
      const j = JSON.parse(await f.text());
      if (j.app !== 'coin-ledger') throw 0;
      let n = 0;
      for (const w of j.wallets || []) { const a = String(w.address); if (!CM.detect(a).error && !S.wallets.some((x) => x.address === a)) { S.wallets.push({ id: uid(), address: a, label: String(w.label || '').slice(0, 24) }); n++; } }
      for (const c of j.cex || []) { const amount = num(c.amount); if (!amount || !/^[\w-]+$/.test(c.coinId)) continue; const o = S.cex.find((x) => x.ex === c.ex && x.coinId === c.coinId); if (o) o.amount = amount; else S.cex.push({ id: uid(), ex: String(c.ex).slice(0, 20), coinId: c.coinId, symbol: String(c.symbol).slice(0, 20), name: String(c.name).slice(0, 60), amount }); n++; }
      for (const c of j.defi || []) {
        const amount = num(c.amount), x = S.wallets.find((v) => v.address === c.address);
        if (!x || !amount || !/^[\w-]+$/.test(c.coinId) || !Object.hasOwn(SIDE, c.side) || !/^(evm:\d+|[a-z]+)$/.test(c.chain)) continue;
        putDefi({ w: x.id, chain: c.chain, app: String(c.app || '').slice(0, 30), side: c.side, coinId: c.coinId, symbol: String(c.symbol).slice(0, 20), name: String(c.name).slice(0, 60), amount, t: +c.t || 0 }); n++;
      }
      save(); demo = false; toast(`${n}건을 불러왔습니다`); refresh();
    } catch { toast('이 사이트에서 저장한 백업 파일이 아닙니다'); }
  };
  $('wipe').onclick = () => ask('저장한 지갑과 보유량을 모두 지울까요?', '되돌릴 수 없습니다. 필요하면 백업 파일을 먼저 저장하세요.', '모두 지우기', () => { S.wallets = []; S.cex = []; S.defi = []; R = {}; updated = 0; save(); saveR(); demo = false; render(); });

  // ───────── 연결 점검: 공개된 예시 주소로 각 체인 서버가 응답하는지 확인 ─────────
  const SAMPLES = window.CHECK_SAMPLES || [];
  $('chk').onclick = async () => {
    const d = $('dlg');
    d.innerHTML = `<h2 id="dlgT">체인 연결 점검</h2><p class="muted">공개된 예시 주소로 각 체인의 서버가 응답하는지 확인합니다.</p><table><tbody>${SAMPLES.map(([n], i) => `<tr><td>${esc(n)}</td><td id="ck${i}" class="muted">대기 중</td></tr>`).join('')}</tbody></table><p style="text-align:right"><button class="btn" data-close>닫기</button></p>`;
    d.showModal();
    await CM.pool(SAMPLES.map((s, i) => [...s, i]), 4, async ([, a, i]) => {
      const c = $('ck' + i), t = Date.now();
      if (!c) return;
      c.textContent = '확인 중';
      try {
        const r = await CM.fetchWallet(a);
        c.textContent = `${r.warnings.length ? '일부 실패: ' + r.warnings.slice(0, 2).join(' / ') : '정상'} (${((Date.now() - t) / 1000).toFixed(1)}초)`;
        c.style.whiteSpace = 'normal';
        c.style.color = r.warnings.length ? 'var(--warn)' : 'var(--ink)';
      } catch (e) { c.textContent = '실패: ' + e.message; c.style.color = 'var(--danger)'; }
    });
  };

  // ───────── 도움말 풍선 ─────────
  const tip = $('tip');
  function showTip(html, x, y) { tip.innerHTML = html; tip.hidden = false; const r = tip.getBoundingClientRect(); tip.style.left = Math.min(innerWidth - r.width - 8, Math.max(8, x + 14)) + 'px'; tip.style.top = (y + 18 + r.height > innerHeight ? y - r.height - 10 : y + 18) + 'px'; }
  const tipHtml = (el) => {
    const tile = el.closest?.('.tile'), li = el.closest?.('[data-tip]');
    if (tile) { const m = $('map'), t = m._tiles[+tile.dataset.i], v = t.real ?? t.value; return `<b>${esc(t.symbol)}</b>${money(v)}<br>${t.amount ? qty(t.amount) + '개, ' : ''}비중 ${pct(v / m._sum)}${t.key && t.change !== undefined ? `<br>24시간 ${chg(t.change)}` : ''}`; }
    if (li?.dataset.tip) { const [h, ...r] = li.dataset.tip.split('\n'); return `<b>${esc(h)}</b>${r.map(esc).join('<br>')}`; }
  };
  document.addEventListener('mousemove', (e) => { const h = tipHtml(e.target); if (h) showTip(h, e.clientX, e.clientY); else tip.hidden = true; });
  document.addEventListener('focusin', (e) => { const h = tipHtml(e.target); if (h && e.target.matches(':focus-visible')) { const r = e.target.getBoundingClientRect(); showTip(h, r.left, r.bottom - 12); } });
  document.addEventListener('focusout', () => (tip.hidden = true));
  document.addEventListener('scroll', () => (tip.hidden = true), true);

  let rs;
  addEventListener('resize', () => { clearTimeout(rs); rs = setTimeout(() => { if (!$('main').hidden) renderMap(); }, 120); });

  // ───────── 시작 ─────────
  $('inEx').innerHTML = EXCHANGES.map((x) => `<option>${x}</option>`).join('');
  coins = load('coin-ledger-coins', []);
  setTab('addr');
  render();
  // 마지막 조회가 5분 넘었으면 자동으로 새로 받는다
  if (S.wallets.length && Date.now() - updated > 300e3) refresh();
  else loadMarket().then(render);
})();
