// Picks wall: the Screener's shortlist as interactive charts (zoom, pan, timeframes, older history on demand)
// where Fred marks FVG / OB / MSS / HH HL LH LL / liquidity and his own SL / target. Marks save to state.marks. His hand-drawn
// MSS and FVG / OB marks veto proposals against them (core/reviewer.mjs markCheck); auto marks never count. His SL / target
// are record only (Fred, 2026-11-28): drawn, and copied onto a proposal's plan.marks for review, never used for fills.
// The traders' own drawings (PMR 1H pattern, 15m POI, 5m FVG, SMC zone / sweep / structure level, entries, SL, TP) are the
// G layer. A pending PMR limit can be rejected from its tile (Fred, 2026-11-28): the order is cancelled, recorded as
// FRED_REJECT and replayed by the postmortem like any other decline.
// Chart candles come from Aster klines for display only. The scanner and paper fills keep using completed 1m bars.
import { fredCharts, fredStatus } from '../core/fred.mjs';
import { latestMss } from '../core/reviewer.mjs';
import { C, fmt, pct, statusColor } from './charts.mjs';
import { Chart, HTF_LEGEND, LEVELS, LS, MAX_MARKS, TFS, detect, esc, htfLegend, short, uid } from './chart.mjs';
import * as zh from './zh.mjs';

const TOOLS = [['cursor', '游標', 'V'], ['fvg', 'FVG', 'F'], ['ob', 'OB', 'O'], ['mss', 'MSS', 'M'], ['liq', 'Liquidity', 'L'],
  ['HH', 'HH', '1'], ['HL', 'HL', '2'], ['LH', 'LH', '3'], ['LL', 'LL', '4'], ['fib', 'Fib', 'I'], ['en', '我嘅 Entry', 'N'], ['sl', '我嘅 SL', 'S'], ['tp', '我嘅 Target', 'T'], ['erase', '擦走', 'E']];
const HINT = {
  cursor: '拖動平移 · 滾輪縮放 · 喺右邊價軸上下拖 = 拉高 / 壓扁 · 喺底部時間軸左右拖 = 放大 / 縮細 · 雙擊價軸或者撳「自動」還原 · 雙擊圖重設',
  fvg: 'FVG：拖一個框，會吸附 K 線開收高低。B 轉 Bull / Bear。入場價落喺你反方向嘅 FVG/OB 入面，Trader 唔會做。',
  ob: 'OB：拖一個框標 order block。同方向撞到 PMR 個 POI 會記低做 confluence。',
  mss: 'MSS：由轉勢位拖一條橫線。你最新嗰條 MSS 決定 Trader 做邊個方向（Bull 只做 long，Bear 只做 short）。', liq: 'Liquidity：撳一下。高過現價係 BSL，低過係 SSL。',
  HH: 'HH：撳一支 K 線，標喺最高位。', HL: 'HL：撳一支 K 線，標喺最低位。', LH: 'LH：撳一支 K 線，標喺最高位。', LL: 'LL：撳一支 K 線，標喺最低位。',
  fib: 'Fib：由 swing 起點拖去終點（例如升浪由低拖去高），會畫 0.5、0.618、0.79 三條回調線。可以畫幾個；擦走工具撳任何一條就刪成個。只做紀錄。',
  en: '我嘅 Entry：撳一支 K 線，喺嗰個價畫你嘅入場位（會吸附開收高低）。每隻股只留最新一條；有 SL 同 Target 就會用佢計 R:R。只做紀錄，唔會落單。',
  sl: '我嘅 SL：撳一支 K 線，喺嗰個價畫你嘅 stop（會吸附開收高低）。每隻股只留最新一條。只做紀錄，唔會改 Trader 嘅 SL。',
  tp: '我嘅 Target：撳一支 K 線，喺嗰個價畫你嘅 target。每隻股只留最新一條；有 SL 同 target 就會顯示 R（有你嘅 Entry 就由 Entry 計，冇就由而家價計）。只做紀錄。',
  erase: 'Erase：撳一個你嘅標記刪走佢。Ctrl+Z 復原。',
};
// Coming / Past is picked before drawing (Fred, 2026-12-01: 「我畫setup 前, 我可以選擇coming setup 定past setup」).
const MODE_HINT = {
  coming: 'Coming setup：跟住畫嘅 Entry / SL / Target 係未發生嘅 plan，會自動跟住行，計入你嘅戰績。',
  past: 'Past setup：跟住畫嘅 Entry / SL / Target 係已經過咗嘅 setup（紫色虛線），畫齊三條就自動存，唔計戰績，俾 agents 學點解佢哋冇入。P 轉返。',
};

export const WHY = { fred: '你嘅 plan', held: '持倉中', pinned: '★ 你 pin 咗', smc: 'SMC setup', setup: 'PMR setup', volume: '成交額' };

// PMR levels and the Trader's live order / position for this symbol (read-only): the Picks wall's chart overlay (G).
export function traderLayer(wall, sym) {
  if (!wall.layerOn()) return { zones: [], lines: [] };
  const s = wall.api.scan()[sym], st = wall.api.state(), zones = [], lines = [];
  if (s?.anchor) {
    lines.push({ price: s.anchor.boundary, color: C.boundary, label: `PMR ${zh.pat(s.anchor.type)} ${s.anchor.direction === 1 ? '↑' : '↓'}`, from: s.anchor.t - 36e5, dash: [6, 4] });
    lines.push({ price: s.anchor.target, color: C.target, label: 'PMR 1H target', from: s.anchor.t, dash: [2, 4] });
  }
  if (s?.poi) zones.push({ lo: s.poi.lo, hi: s.poi.hi, from: s.poi.knownAt - 9e5, label: `PMR 15m ${s.poi.type}` });
  const live = [...st.positions, ...st.orders].find(x => x.symbol === sym) ?? s?.plan;
  if (live) {
    const from = live.entryAt ?? live.plan?.signalAt ?? live.signalAt, fvg = (live.plan ?? live).fvg;
    if (fvg && Number.isFinite(fvg.lo)) zones.push({ lo: fvg.lo, hi: fvg.hi, from: (fvg.knownAt ?? from) - 15 * 6e4, label: 'PMR 5m FVG', color: 'rgba(96,165,250,.18)' });
    lines.push({ price: live.entry, color: C.entry, label: live.entryAt ? 'PMR 入場' : 'PMR 掛單', from, dash: [] },
      { price: live.stop, color: C.stop, label: 'PMR SL', from, dash: [] }, { price: live.target, color: C.target, label: 'PMR TP', from, dash: [] });
  }
  // SMC Trader's open position: its entry zone, the swept level, the structure level it broke, entry / SL / TP
  const sp = st.smc?.acct?.pos?.[sym];
  if (sp) {
    const from = sp.t, smc = '#f472b6';
    if (sp.zone && Number.isFinite(sp.zone.lo)) zones.push({ lo: sp.zone.lo, hi: sp.zone.hi, from: from - 36e5, label: `SMC ${sp.tf ?? ''} ${sp.zone.kind ?? sp.zoneKind ?? ''}`, color: 'rgba(244,114,182,.16)' });
    if (Number.isFinite(sp.sweep)) lines.push({ price: sp.sweep, color: smc, label: 'SMC sweep', from: from - 36e5, dash: [2, 3] });
    if (Number.isFinite(sp.lvl)) lines.push({ price: sp.lvl, color: smc, label: 'SMC 結構位', from: from - 36e5, dash: [6, 4] });
    lines.push({ price: sp.entry, color: C.entry, label: 'SMC 入場', from, dash: [] },
      { price: sp.stop, color: C.stop, label: 'SMC SL', from, dash: [] }, { price: sp.target, color: C.target, label: 'SMC TP', from, dash: [] });
  }
  return { zones, lines };
}


// api: { state(), scan(), setMarks(sym, list), togglePick(sym, 'pin' | 'skip'), addPin(text), onClose() }
export function createChartWall(root, api) {
  let mode = LS.get('asd_fred_mode', 'coming') === 'past' ? 'past' : 'coming';
  let open = false, tool = 'cursor', dir = 'bull', layerOn = LS.get('asd_wall_layer', true), htfOn = LS.get('asd_htf', true) !== false, active = null, built = '', timer = 0, hintT = 0;
  const charts = {}, hist = {}, tfs = LS.get('asd_wall_tf', {});
  root.innerHTML = `
    <div class="cw-top"><h2>心水牆</h2><span class="muted" data-sub></span><button data-close title="Esc">✕ 返去 desk</button></div>
    <div class="cw-tools" role="toolbar" aria-label="畫圖工具">
      ${TOOLS.map(([k, l, s]) => `${k === 'en' ? `<span class="cw-seg" role="group" aria-label="Setup 類型"><button data-mode="coming" title="${MODE_HINT.coming}">Coming setup</button><button data-mode="past" class="past" title="${MODE_HINT.past}">Past setup<kbd>P</kbd></button></span>` : ''}<button data-tool="${k}" aria-pressed="false">${l}<kbd>${s}</kbd></button>${k === 'tp' ? '<span class="muted" data-coming aria-live="polite"></span>' : ''}`).join('')}
      <span class="sep"></span><button data-dir="bull" class="on" aria-pressed="true">Bull<kbd>B</kbd></button><button data-dir="bear" class="bear" aria-pressed="false">Bear</button>
      <span class="sep"></span><button data-do="auto" title="揀咗嗰個 chart 而家睇到嘅範圍">自動 FVG / swings<kbd>A</kbd></button>
      <button data-do="layer" aria-pressed="false" title="PMR 同 SMC Trader 自己畫嘅：1H 形態、15m POI、5m FVG、SMC zone / sweep / 結構位、入場、SL、TP">Trader 畫嘅嘢<kbd>G</kbd></button>
      <button data-do="htf" aria-pressed="false" title="${HTF_LEGEND}">15m / 1h / 4h 高低<kbd>H</kbd></button>${htfLegend()}
      <button data-do="in" title="放大">＋</button><button data-do="out" title="縮細">－</button>
      <button data-do="undo">復原<kbd>Ctrl Z</kbd></button><button data-do="clear">清走呢個 chart</button>
    </div>
    <p class="cw-hint" aria-live="polite"></p>
    <section class="cw-grid" aria-label="心水"></section>
    <aside class="cw-rail" aria-label="Trader 範圍"></aside>`;
  const $ = s => root.querySelector(s);
  const grid = $('.cw-grid'), rail = $('.cw-rail'), hintEl = $('.cw-hint');

  const picks = () => api.state().picks ?? [];
  // Tiles = the picks plus symbols with an open Fred plan (east wall 我 cards) or a review-wall chart (core/fred.mjs fredCharts:
  // closed plans, Past setups, open plans), so both walls can open them. Display only: not a pick.
  const tiles = () => { const P = picks(), have = new Set(P.map(p => p.symbol));
    return P.concat([...new Set([...(api.state().fred?.plans ?? []).filter(p => p.status === 'pending' || p.status === 'filled'), ...fredCharts(api.state())]
      .map(p => p.symbol).filter(s => !have.has(s)))]
      .map(symbol => ({ symbol, why: 'fred' }))); };
  const marksOf = sym => api.state().marks?.[sym] ?? [];
  const hint = msg => { clearTimeout(hintT); hintEl.textContent = msg; hintT = setTimeout(() => { hintEl.textContent = HINT[tool]; }, 5000); };

  function commit(sym, next) {
    (hist[sym] ??= []).push(marksOf(sym));
    if (hist[sym].length > 60) hist[sym].shift();
    while (next.length > MAX_MARKS) { const i = next.findIndex(m => m.auto); next.splice(i >= 0 ? i : 0, 1); }
    api.setMarks(sym, next);
    redraw(sym);
  }
  const wall = {
    api, tool: () => tool, dir: () => dir, layerOn: () => layerOn, htfOn: () => htfOn, marksOf,
    overlay: ch => traderLayer(wall, ch.sym),
    // his saved Past setups of the symbol (newest 3), drawn as faded purple E / SL / TP
    pastOf: sym => (api.state().fred?.past ?? []).filter(q => q.symbol === sym).slice(-3),
    tfOf: sym => tfs[sym] ?? '15m',
    setActive(sym) {
      active = sym;
      for (const el of grid.querySelectorAll('.cw-tile')) el.classList.toggle('on', el.dataset.sym === sym);
      comingLabel();
    },
    // One en / sl / tp per symbol and per mode: a Past mark never replaces his Coming one (or the other way round).
    addMark(sym, m) {
      const lv = LEVELS.has(m.type), past = lv && mode === 'past';
      commit(sym, [...marksOf(sym).filter(o => !(lv && o.type === m.type && (o.mode === 'past') === past)), { ...m, ...(past ? { mode: 'past' } : {}), id: uid(), at: Date.now() }]);
      if (past) autoPast(sym);
    },
    removeMark(sym, id) { commit(sym, marksOf(sym).filter(m => m.id !== id)); },
  };
  // Past mode: once Past Entry / SL / Target are all drawn on a symbol, save them as one Past setup (api.savePast removes them).
  function autoPast(sym) {
    const [en, sl, tp] = ['en', 'sl', 'tp'].map(t => marksOf(sym).filter(o => o.type === t && o.mode === 'past').at(-1));
    if (!en || !sl || !tp) return;
    if (!((tp.p1 - en.p1) * (en.p1 - sl.p1) > 0)) return hint('Past：SL 同 Target 要喺 Entry 兩邊');
    api.savePast(sym).then(ok => {
      redraw();
      hint(ok ? `已經將 ${short(sym)} 存做 Past setup（紫色淡線）。`
        : '未存到 Past setup（儲存緊或者儲存失敗），再畫一次 Past Entry / SL / Target 其中一條就會再試。');
    });
  }
  function setMode(m, say = true) {
    mode = m; LS.set('asd_fred_mode', m);
    root.querySelectorAll('[data-mode]').forEach(b => { const on = b.dataset.mode === m; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
    if (say) hint(MODE_HINT[m]);
  }
  // Coming / Past label of the active symbol (Fred 2026-11-30: 「整個coming/past標籤」), refreshed with the button.
  function comingLabel() {
    const f = active && fredStatus(api.state(), active);
    $('[data-coming]').textContent = f ? `Coming · ${zh.COMING[f.coming] ?? ''}${f.past ? ` · Past ×${f.past}` : ''}` : '';
  }
  function redraw(sym) { if (sym) charts[sym]?.draw(); else for (const c of Object.values(charts)) c.draw(); headers(); comingLabel(); }

  function traderNote(sym) {
    const st = api.state(), s = api.scan()[sym] ?? tiles().find(p => p.symbol === sym);
    const pos = st.positions.find(x => x.symbol === sym), ord = st.orders.find(x => x.symbol === sym), sp = st.smc?.acct?.pos?.[sym];
    if (sp) return [`SMC Trader 持倉 ${sp.side === 'L' ? 'long' : 'short'} @ ${fmt(sp.entry)} · SL ${fmt(sp.stop)}`, 'up'];
    if (pos) return [`Trader 持倉 ${pos.direction === 1 ? 'long' : 'short'} @ ${fmt(pos.entry)}`, 'up'];
    if (ord) return [`Trader 掛 ${ord.direction === 1 ? 'buy' : 'sell'} limit @ ${fmt(ord.entry)}`, 'warn'];
    if (st.skips.includes(sym)) return ['你剔走咗：Trader 唔會做', 'muted'];
    const d = (st.decisions ?? []).find(x => x.symbol === sym && Date.now() - x.t < 6 * 36e5);
    if (d) return [`Reviewer ${zh.dec(d.status)}：${zh.why(d)}`, d.status === 'Approved' ? 'up' : 'warn'];
    if (s?.status === 'QUALIFIED') return ['PMR 出咗 proposal，交 Reviewer 核', 'warn'];
    const mss = latestMss(marksOf(sym));
    if (mss) return [`等 PMR setup · 你最新 ${mss.dir === 'bull' ? 'Bull' : 'Bear'} MSS → Trader 只做 ${mss.dir === 'bull' ? 'long' : 'short'}`, mss.dir === 'bull' ? 'up' : 'down'];
    const sc = (st.smc?.scan?.cands ?? []).find(c => `${c.b}USDT` === sym);
    if (sc) return [`SMC：${sc.side === 'L' ? 'long' : 'short'} ${sc.tf} ${sc.zone} · ${sc.took ? '入咗' : zh.rsn(sc.skip)}`, sc.took ? 'up' : 'muted'];
    return ['等 PMR / SMC setup 完成先會落單', 'muted'];
  }
  function tileHTML(sym) {
    return `<article class="cw-tile" data-sym="${esc(sym)}">
      <div class="cw-th"><b class="cw-sym">${esc(short(sym))}</b><span class="cw-px"></span><span class="cw-chg"></span><span class="cw-stage"></span>
        <div class="cw-acts"><button data-pin title="Pin：一直留喺牆上">★ Pin</button><button data-reject hidden title="Reviewer 批咗嘅 PMR 掛單：你唔做，就取消佢">✕ 拒絕呢單</button><button data-take hidden title="Reviewer 拒絕咗嘅 PMR proposal：你照做，就掛返張 limit">✓ 照做</button><button data-fredclose hidden title="你嘅 plan 入咗：喺度記低你幾錢、幾點平咗倉">我平咗倉</button><button data-skip title="剔走：Trader 唔會做佢">剔走</button><button data-big>放大</button></div></div>
      <div class="cw-sub"><span class="cw-trader"></span><div class="cw-tfs">${TFS.map(t => `<button data-tf="${t}">${t}</button>`).join('')}</div></div>
      <div class="cw-fig"><canvas aria-label="${esc(short(sym))} chart"></canvas><div class="cw-hud"></div></div></article>`;
  }
  function build() {
    const syms = tiles().map(p => p.symbol), key = syms.join(',');
    if (key !== built) {
      built = key;
      for (const k of Object.keys(charts)) { charts[k].ro.disconnect(); delete charts[k]; }
      grid.innerHTML = syms.length ? syms.map(tileHTML).join('')
        : '<p class="cw-empty">Screener 未揀到心水。第一次 scan 大約要一分鐘；你亦可以喺右邊 pin 一隻。</p>';
      for (const el of grid.querySelectorAll('.cw-tile')) charts[el.dataset.sym] = new Chart(wall, el, el.dataset.sym);
    }
    if (!charts[active]) wall.setActive(syms[0] ?? null); else wall.setActive(active);
    headers(); renderRail();
  }
  function headers() {
    const st = api.state(), scan = api.scan(), board = new Map((st.board ?? []).map(r => [r.symbol, r]));
    for (const p of tiles()) {
      const el = grid.querySelector(`.cw-tile[data-sym="${CSS.escape(p.symbol)}"]`);
      if (!el) continue;
      const s = scan[p.symbol], bars = charts[p.symbol]?.bars, price = bars?.at(-1)?.c ?? s?.price ?? p.price, chg = board.get(p.symbol)?.change;
      el.querySelector('.cw-px').textContent = fmt(price);
      const c = el.querySelector('.cw-chg'); c.textContent = Number.isFinite(chg) ? `${pct(chg)} 24h` : ''; c.className = `cw-chg ${chg >= 0 ? 'up' : 'down'}`;
      const status = s?.status ?? p.status;
      const sg = el.querySelector('.cw-stage'); sg.textContent = `${zh.st(status)} · ${WHY[p.why] ?? p.why}`; sg.style.color = statusColor(status);
      const [txt, cls] = traderNote(p.symbol), tr = el.querySelector('.cw-trader'); tr.textContent = txt; tr.className = `cw-trader ${cls}`;
      el.querySelector('[data-reject]').hidden = !st.orders.some(o => o.symbol === p.symbol);
      el.querySelector('[data-fredclose]').hidden = !(st.fred?.plans ?? []).some(x => x.symbol === p.symbol && x.status === 'filled');
      const tk = api.takeable(p.symbol), tb = el.querySelector('[data-take]');
      tb.hidden = !tk || st.orders.some(o => o.symbol === p.symbol);
      if (tk) tb.title = `Reviewer 拒絕咗：${zh.rsn(tk.reason)}。撳就照做，掛返張 limit`;
      const pin = st.pins.includes(p.symbol), skip = st.skips.includes(p.symbol);
      const pb = el.querySelector('[data-pin]'); pb.classList.toggle('on', pin); pb.setAttribute('aria-pressed', pin);
      const sb = el.querySelector('[data-skip]'); sb.classList.toggle('on', skip); sb.setAttribute('aria-pressed', skip);
    }
    const st2 = api.state();
    $('[data-sub]').textContent = `Screener 心水 ${picks().length} 隻 · Reviewer 只做評估，心水以外嘅單都會照做 · 你手畫嘅 MSS 同 FVG/OB 會令 Trader 拒絕對頭嘅單（自動標記唔計）`;
  }
  function renderRail() {
    if (document.activeElement?.closest('.cw-rail input')) return;
    const st = api.state(), scan = api.scan(), ps = picks(), inPicks = new Set(ps.map(p => p.symbol));
    const others = Object.values(scan).filter(s => !inPicks.has(s.symbol));
    const dec = (st.decisions ?? []).filter(d => inPicks.has(d.symbol) || d.reason === 'NOT_IN_PICKS' || d.waived || d.overrode).slice(0, 8);
    const sym = s => `<b>${esc(short(s))}</b>`;
    rail.innerHTML = `
      <h3>Trader 揀單範圍</h3>
      <p class="muted">下面呢 ${ps.length} 隻係心水（牆上排頭位）。其他股出 proposal 都會做，單會標「收集模式」同記低「唔喺 picks」。</p>
      <ol>${ps.map(p => `<li data-go="${esc(p.symbol)}">${sym(p.symbol)}<span style="color:${statusColor(p.status)}">${esc(zh.st(p.status))}</span><span class="why">${esc(WHY[p.why] ?? p.why)}</span></li>`).join('') || '<li class="muted">未有</li>'}</ol>
      <h3>加入心水</h3>
      <form data-addpin><input name="sym" placeholder="例如 MU 或 MUUSDT" autocomplete="off" aria-label="要 pin 嘅股票"><button type="submit">★ Pin</button></form>
      <p class="muted">Pin 咗會一直喺牆上，下一次 scan（≤ 1 分鐘）開始掃。要係 Aster 股票永續。</p>
      ${st.skips.length ? `<h3>你剔走咗</h3><ul>${st.skips.map(s => `<li>${sym(s)}<span class="why"><button data-unskip="${esc(s)}">放返入嚟</button></span></li>`).join('')}</ul>` : ''}
      <h3>其他掃描中</h3>
      <ul>${others.map(s => `<li>${sym(s.symbol)}<span style="color:${statusColor(s.status)}">${esc(zh.st(s.status))}</span><span class="why"><button data-pinsym="${esc(s.symbol)}">★</button></span></li>`).join('') || '<li class="muted">冇</li>'}</ul>
      <h3>Reviewer 最近決定</h3>
      <ul>${dec.map(d => `<li>${sym(d.symbol)}<span class="${d.status === 'Approved' ? 'up' : 'warn'}">${esc(zh.dec(d.status))}</span><span class="why">${esc(zh.why(d))}${st.orders.some(o => o.id === d.id) ? ` <button data-rejectsym="${esc(d.symbol)}">✕ 拒絕</button>` : ''}${api.takeable(d.symbol)?.id === d.id && !st.orders.some(o => o.symbol === d.symbol) ? ` <button data-take-id="${esc(d.id)}">✓ 照做</button>` : ''}</span></li>`).join('') || '<li class="muted">未有 proposal</li>'}</ul>`;
  }

  function setTool(t) {
    tool = t;
    root.querySelectorAll('[data-tool]').forEach(b => { const on = b.dataset.tool === t; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
    for (const c of Object.values(charts)) { c.prev = null; c.cv.style.cursor = c.toolCursor(); c.draw(); }
    clearTimeout(hintT); hintEl.textContent = HINT[t];
  }
  function setDir(d) {
    dir = d;
    root.querySelectorAll('[data-dir]').forEach(b => { const on = b.dataset.dir === d; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
  }
  function setLayer(on) {
    layerOn = on; LS.set('asd_wall_layer', on);
    const b = $('[data-do="layer"]'); b.classList.toggle('on', on); b.setAttribute('aria-pressed', on);
    redraw();
  }
  function setHtf(on) {
    htfOn = on; LS.set('asd_htf', on);
    const b = $('[data-do="htf"]'); b.classList.toggle('on', on); b.setAttribute('aria-pressed', on);
    $('.cw-legend').hidden = !on;
    redraw();
  }
  function autoLabel() {
    const ch = charts[active];
    if (!ch?.bars.length) return hint('揀一個有 K 線嘅圖先。');
    const cur = marksOf(ch.sym), had = cur.some(m => m.auto && m.tf === ch.tf);
    if (had) { commit(ch.sym, cur.filter(m => !(m.auto && m.tf === ch.tf))); return hint(`已清走 ${short(ch.sym)} ${ch.tf} 嘅自動標記。`); }
    const { fvg, tags } = detect(ch);
    commit(ch.sym, [...cur, ...[...fvg, ...tags].map(m => ({ ...m, id: uid(), at: Date.now(), auto: true, tf: ch.tf }))]);
    hint(`${short(ch.sym)} ${ch.tf}：自動標咗 ${fvg.length} 個 FVG、${tags.length} 個 swing（淡色）。再撳一次就清走。`);
  }
  function undo() {
    const h = hist[active];
    if (!h?.length) return hint('冇嘢可以復原。');
    api.setMarks(active, h.pop()); redraw(active);
  }

  function reject(sym) {
    const o = api.state().orders.find(x => x.symbol === sym);
    if (!o) return hint(`${short(sym)} 已經冇掛單（可能啱啱成交或者取消咗）。`);
    if (!confirm(`拒絕 ${short(sym)} 呢張 PMR ${o.direction === 1 ? 'buy' : 'sell'} limit @ ${fmt(o.entry)}？\n掛單會取消，postmortem 之後會話你知佢原本會點。`)) return;
    api.rejectOrder(sym).then(msg => hint(msg));
  }
  function take(id) {
    const d = (api.state().decisions ?? []).find(x => x.id === id);
    if (!d) return hint('搵唔到呢個 proposal。');
    const p = d.plan;
    if (!confirm(`照做 ${short(d.symbol)} 呢張 PMR ${p.direction === 1 ? 'buy' : 'sell'} limit @ ${fmt(p.entry)}？\nReviewer 拒絕嘅原因：${zh.rsn(d.reason)}\nStop ${fmt(p.stop)} · Target ${fmt(p.target)} · 1% 風險。張單會記低係你推翻 Reviewer 做嘅。`)) return;
    api.forceOrder(id).then(msg => hint(msg));
  }
  root.addEventListener('click', e => {
    const b = e.target.closest('button,[data-go]');
    if (!b) return;
    const tile = b.closest('.cw-tile'), sym = tile?.dataset.sym;
    if (b.hasAttribute('data-close')) return wall.close();
    if (b.dataset.tool) return setTool(b.dataset.tool);
    if (b.dataset.mode) return setMode(b.dataset.mode);
    if (b.dataset.dir) return setDir(b.dataset.dir);
    if (b.dataset.do === 'auto') return autoLabel();
    if (b.dataset.do === 'layer') return setLayer(!layerOn);
    if (b.dataset.do === 'htf') return setHtf(!htfOn);
    if (b.dataset.do === 'in') return charts[active]?.zoom(1.3);
    if (b.dataset.do === 'out') return charts[active]?.zoom(1 / 1.3);
    if (b.dataset.do === 'undo') return undo();
    if (b.dataset.do === 'clear' && active) { commit(active, []); return hint(`已清除 ${short(active)} 所有標記。Undo 可以攞返。`); }
    if (b.dataset.tf && sym) { wall.setActive(sym); tfs[sym] = b.dataset.tf; LS.set('asd_wall_tf', tfs); return charts[sym].setTf(b.dataset.tf); }
    if (b.hasAttribute('data-pin') && sym) return api.togglePick(sym, 'pin');
    if (b.hasAttribute('data-skip') && sym) return api.togglePick(sym, 'skip');
    if (b.hasAttribute('data-reject') && sym) return reject(sym);
    if (b.hasAttribute('data-fredclose') && sym) return api.closeFred(sym);
    if (b.dataset.rejectsym) return reject(b.dataset.rejectsym);
    if (b.hasAttribute('data-take') && sym) { const d = api.takeable(sym); return d ? take(d.id) : hint(`${short(sym)} 冇可以照做嘅 proposal（時間窗可能過咗）。`); }
    if (b.dataset.takeId) return take(b.dataset.takeId);
    if (b.hasAttribute('data-big') && sym) {
      const on = !tile.classList.contains('big'); tile.classList.toggle('big', on); b.classList.toggle('on', on); b.textContent = on ? '縮返' : '放大';
      wall.setActive(sym); if (on) tile.scrollIntoView({ block: 'nearest' });
      return;
    }
    if (b.dataset.pinsym) return api.togglePick(b.dataset.pinsym, 'pin');
    if (b.dataset.unskip) return api.togglePick(b.dataset.unskip, 'skip');
    if (b.dataset.go) { wall.setActive(b.dataset.go); grid.querySelector(`.cw-tile[data-sym="${CSS.escape(b.dataset.go)}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
  });
  root.addEventListener('submit', e => {
    e.preventDefault();
    if (!e.target.matches('[data-addpin]')) return;
    const v = String(new FormData(e.target).get('sym') ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!v) return;
    e.target.reset(); document.activeElement?.blur();
    api.addPin(v.endsWith('USDT') ? v : `${v}USDT`);
  });

  Object.assign(wall, {
    isOpen: () => open,
    show(sym) {
      open = true; root.hidden = false; document.body.classList.add('wall-open');
      build(); setTool(tool); setLayer(layerOn); setHtf(htfOn); setMode(mode, false);
      if (sym && charts[sym]) { wall.setActive(sym); charts[sym].el.scrollIntoView({ block: 'nearest' }); }
      for (const c of Object.values(charts)) c.load();
      clearInterval(timer);
      timer = setInterval(() => { for (const c of Object.values(charts)) c.load(); }, 30_000);
    },
    close() {
      open = false; root.hidden = true; document.body.classList.remove('wall-open'); clearInterval(timer);
      for (const c of Object.values(charts)) c.prev = c.down = null;
      api.onClose?.();
    },
    update() { if (open) { build(); redraw(); } },
    // Keyboard while the wall is open. Returns nothing; the desk's own shortcuts are off meanwhile.
    key(e) {
      if (e.target.closest('input,textarea,select')) return;
      const k = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && k === 'z') { e.preventDefault(); return undo(); }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'Escape') return tool !== 'cursor' ? setTool('cursor') : wall.close();
      const t = TOOLS.find(x => x[2].toLowerCase() === k);
      if (t) return setTool(t[0]);
      if (k === 'b') return setDir(dir === 'bull' ? 'bear' : 'bull');
      if (k === 'p') return setMode(mode === 'past' ? 'coming' : 'past');
      if (k === 'a') return autoLabel();
      if (k === 'g') return setLayer(!layerOn);
      if (k === 'h') return setHtf(!htfOn);
      if ((k === '+' || k === '=') && charts[active]) return charts[active].zoom(1.3);
      if (k === '-' && charts[active]) return charts[active].zoom(1 / 1.3);
    },
  });
  return wall;
}
