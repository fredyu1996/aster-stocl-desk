// 覆盤牆 history viewer (Fred, 2026-12-02: 「我想整多個功能係覆盤牆到, 我可以睇番過往既交易chart, 唔會彈番去心水牆果到」).
// Past setups (state.setups with their nightly evaluation, core/evaluate.mjs) and closed trades (PMR / SMC trades, Fred's
// closed plans), newest first, with a large interactive chart of the selected one
// (ui/chart.mjs, the Picks wall's: zoom, pan, 15m / 1h / 4h H·L). Fred's review marks on it go to state.reviewMarks[item id]
// through api.setReviewMarks; nothing else is written.
import { startOf } from '../core/evaluate.mjs';
import { isClosed } from '../core/fred.mjs';
import { reviewMarksOf } from '../core/reviewmarks.mjs';
import { pmrId } from '../core/setups.mjs';
import { Chart, HTF_LEGEND, LS, TFS, htfLegend, uid } from './chart.mjs';
import { C, fmt, hhmm } from './charts.mjs';
import * as zh from './zh.mjs';

const H = 3600e3;
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const when = t => Number.isFinite(t) ? `${zh.date(t)} ${hhmm(t)}` : '—';
const rr = r => Number.isFinite(r) ? `${r >= 0 ? '+' : ''}${r.toFixed(2)}R` : '';

// One row per setup; a closed trade / plan of the same setup joins its row (PMR by pmrId, SMC and Fred by id), else gets its own.
// `keys` = every id that selects the row (setup id, trade id), so a review-wall card or chart opens the right one.
export function historyItems(state) {
  const plans = new Map([...(state.fred?.plans ?? []), ...(state.fred?.past ?? [])].map(p => [p.id, p]));
  const items = new Map();
  for (const s of state.setups ?? []) {
    const plan = s.source === 'fred' ? plans.get(s.ref?.id) ?? null : null;
    items.set(s.id, { id: s.id, keys: [s.id], source: s.source, symbol: s.symbol, direction: s.direction, entry: s.entry, stop: s.stop, target: s.target,
      zone: s.zone ?? null, fib: s.fib ?? null, skip: s.skip ?? null, levels: s.levels ?? s.eval?.levels ?? null, start: s.eval?.start ?? startOf(s, plan), eval: s.eval ?? null, plan, trade: null, setup: true });
  }
  const join = (id, source, t, start, zone, plan = null) => {
    const it = items.get(id);
    if (it) { it.trade = t; if (!it.keys.includes(t.id)) it.keys.push(t.id); return; }
    items.set(id, { id, keys: [id, t.id], source, symbol: t.symbol, direction: t.direction, entry: t.entry, stop: t.stop, target: t.target,
      zone, fib: null, skip: null, start, eval: null, plan, trade: t });
  };
  const poi = p => p?.lo != null && p?.hi != null ? { type: p.type, lo: p.lo, hi: p.hi, tf: p.tf ?? null } : null;
  for (const t of state.trades ?? []) {
    const id = t.plan?.pattern?.t != null && t.plan?.poi?.knownAt != null ? pmrId(t.symbol, t.plan.pattern.t, t.plan.poi.knownAt) : t.id;
    join(id, 'pmr', { ...t, account: 'pmr' }, t.plan?.poi?.knownAt ?? t.entryAt, poi(t.plan?.poi && { ...t.plan.poi, tf: '15m' }));
  }
  for (const t of state.smc?.trades ?? []) join(t.id, 'smc', t, t.entryAt, poi(t.plan?.poi && { ...t.plan.poi, tf: t.plan.tf }));
  for (const p of state.fred?.plans ?? []) if (isClosed(p)) join(p.id, 'fred', p, p.activeAfter ?? p.fillAt, null, p);
  // reviewMarks: Fred's labels on the row, read live from state.reviewMarks (never a copy stored on the evaluation)
  return [...items.values()].filter(it => Number.isFinite(it.start)).map(it => ({ ...it, ...facts(it), reviewMarks: reviewMarksOf(state, it.id) }))
    .sort((a, b) => b.start - a.start);
}

// Fill / exit and the row's outcome: a final evaluation first, then the real trade, else waiting (not evaluated, partial, failed).
function facts(it) {
  const e = it.eval?.error ? null : it.eval, t = it.trade;
  const fill = t ? { fillAt: t.fillAt ?? t.entryAt, fill: t.fill ?? t.entry } : { fillAt: e?.fillAt ?? null, fill: e?.fill ?? null };
  const exit = t ? { exitAt: t.exitAt, exit: t.exit } : { exitAt: e?.exitAt ?? null, exit: e?.outcome === 'tp' ? it.target : e?.outcome === 'sl' ? it.stop : null };
  const why = String(t?.status === 'closed' ? 'closed' : t?.status ?? t?.reason ?? '');
  const out = e && !e.partial ? e.outcome : t ? (/^(target|won)/i.test(why) ? 'tp' : /^(stop|lost)/i.test(why) ? 'sl' : 'closed') : 'waiting';
  return { ...fill, ...exit, out };
}

// The setup's evaluation and the real trade on separate lines (an evaluation's outcome is never shown with a trade's R):
// [{ text, cls }], the setup line for logged setups, the trade line when a real trade / closed plan joined the row.
export function resultLines(it) {
  const e = it.eval, t = it.trade, cls = x => x > 0 ? 'up' : x < 0 ? 'down' : 'muted', lines = [];
  if (it.setup) lines.push(!e ? { text: 'Setup：未評估', cls: 'muted' } : e.error ? { text: 'Setup：分析失敗', cls: 'muted' }
    : { text: `Setup：${e.partial ? '等緊 · 初步 ' : ''}${zh.evalOut(e.outcome)}${e.filled ? ` ${rr(e.r)}` : ''}`.trimEnd(),
      cls: e.partial ? 'muted' : e.outcome === 'tp' ? 'up' : e.outcome === 'sl' ? 'down' : cls(e.r) });
  if (t) lines.push({ text: `實際交易：${it.source === 'fred' ? zh.fredSt(t) : zh.ex(t.reason)} ${rr(t.r)}`.trimEnd(), cls: cls(t.r) });
  return lines;
}
const linesHTML = it => resultLines(it).map(l => `<b class="${l.cls}">${esc(l.text)}</b>`).join('<br>');

const SRC = [['all', '全部'], ['pmr', 'PMR'], ['smc', 'SMC'], ['fred', '我']];
const OUTS = [['all', '全部結果'], ...['tp', 'sl', 'open', 'nofill', 'waiting', 'closed'].map(o => [o, zh.evalOut(o)])];

// Review marks tools (Fred 2026-12-03: 「覆盤應該都可以比我zoom 個chart, 同埋可以比我mark OB, FVG 等等既label」): the Picks wall's
// mark types, saved per item in state.reviewMarks (never state.marks: no effect on the traders or the marks veto).
const TOOLS = [['cursor', '游標'], ['fvg', 'FVG'], ['ob', 'OB'], ['mss', 'MSS'], ['liq', 'Liquidity'], ['HH', 'HH'], ['HL', 'HL'], ['LH', 'LH'], ['LL', 'LL'], ['fib', 'Fib'], ['erase', '擦走']];
const atrOk = x => Number.isFinite(x); // no ATR (too few 1h bars): no distance, never 「NaN ATR」
const vsLine = e => [e?.slVsLevels && `SL 喺 ${e.slVsLevels.label} 外${atrOk(e.slVsLevels.atr) ? ` ${e.slVsLevels.atr} ATR` : ''}`,
  e?.tpVsLevels && `TP 最近 ${e.tpVsLevels.label}${atrOk(e.tpVsLevels.atr) ? `（${e.tpVsLevels.atr > 0 ? 'TP 之後' : 'TP 之前'} ${Math.abs(e.tpVsLevels.atr).toFixed(2)} ATR）` : ''}`].filter(Boolean).join(' · ');

// api: { state(), setReviewMarks(id, list), onReview(tradeId), onClose() }
export function createHistory(api) {
  const dlg = document.createElement('dialog');
  dlg.className = 'hist';
  dlg.setAttribute('aria-label', '覆盤牆 · 過往 setup 同交易');
  document.body.append(dlg);
  let src = 'all', out = 'all', tf = '1h', sel = null, list = [];
  let tool = 'cursor', dir = 'bull', htfOn = LS.get('asd_htf', true) !== false;
  // The selected item's interactive chart (ui/chart.mjs, the Picks wall's): kept across list rebuilds, new per item.
  let chart = null, chartEl = null, chartFor = null, chartEnd, undo = [];
  const cur = () => list.find(x => x.id === chartFor) ?? null;

  // Fred's hand-drawn marks (his zone, fib) of a fred row, the attached fib of a PMR row; only those near the bars' range.
  function handMarks(it, b) {
    const own = it.source === 'fred' ? (it.plan?.marksAt ?? api.state().marks?.[it.symbol] ?? [])
      .filter(m => m && !m.auto && m.mode !== 'past' && !['en', 'sl', 'tp'].includes(m.type)) : [];
    if (it.fib) own.push({ type: 'fib', p1: it.fib.a, p2: it.fib.b, t1: it.start, t2: it.start });
    if (!b.length) return own.slice(-14);
    const lo = Math.min(...b.map(x => x.l)), hi = Math.max(...b.map(x => x.h)), pad = (hi - lo) * 0.5;
    return own.filter(m => [m.p1, m.p2].filter(Number.isFinite).every(v => v >= lo - pad && v <= hi + pad)).slice(-14);
  }
  // The item's own levels on its chart: zone, E / SL / TP from its start, fill / exit markers, Fred's marks as he drew them.
  function overlay(it, ch) {
    if (!it) return {};
    const from = it.start;
    return {
      lines: [{ price: it.entry, color: C.entry, label: 'E', from, dash: [] }, { price: it.stop, color: C.stop, label: 'SL', from, dash: [] }, { price: it.target, color: C.target, label: 'TP', from, dash: [] }],
      zones: it.zone ? [{ lo: it.zone.lo, hi: it.zone.hi, from, label: `${it.zone.tf ?? ''} ${String(it.zone.type ?? 'zone').toUpperCase()}`.trim() }] : [],
      marks: handMarks(it, ch.bars),
      dots: [it.fillAt && { t: it.fillAt, price: it.fill ?? it.entry, color: C.entry, label: '入', above: true }, it.exitAt && { t: it.exitAt, price: it.exit ?? it.entry, color: '#fbbf24', label: '出' }].filter(Boolean),
    };
  }
  const host = {
    api: { state: api.state }, tool: () => tool, dir: () => dir, htfOn: () => htfOn, tfOf: () => tf, setActive() {},
    marksOf: () => reviewMarksOf(api.state(), chartFor),
    addMark(sym, m) { save([...host.marksOf(), { ...m, id: uid(), at: Date.now() }]); },
    removeMark(sym, id) { save(host.marksOf().filter(m => m.id !== id)); },
    overlay: ch => overlay(cur(), ch),
    endAt: () => chartEnd,
    htfFixed: () => cur()?.levels ?? null, // what the setup recorded at its start
    htfAt: () => cur()?.start, // else fetched as of its start: what was known then
  };
  function save(next) {
    undo.push(host.marksOf()); if (undo.length > 60) undo.shift();
    api.setReviewMarks?.(chartFor, next);
    chart?.draw();
  }
  const setOn = (sel_, on) => chartEl?.querySelectorAll(sel_).forEach(b => { const v = on(b); b.classList.toggle('on', v); b.setAttribute('aria-pressed', v); });
  function setTool(t) { tool = t; setOn('[data-f^="tool:"]', b => b.dataset.f === `tool:${t}`); if (chart) { chart.prev = null; chart.cv.style.cursor = chart.toolCursor(); chart.draw(); } }
  function setDir(d) { dir = d; setOn('[data-f^="dir:"]', b => b.dataset.f === `dir:${d}`); }
  function setHtf(on) { htfOn = on; LS.set('asd_htf', on); setOn('[data-f="htf"]', () => on); const lg = chartEl?.querySelector('.cw-legend'); if (lg) lg.hidden = !on; chart?.draw(); }

  function makeChart(it) {
    chart?.ro.disconnect();
    chart = null; chartEl = null; chartFor = it?.id ?? null; undo = [];
    if (!it) return;
    const end = (it.exitAt ?? it.start) + 24 * H;
    chartEnd = end < Date.now() ? end : undefined; // a window that has ended is fixed; a recent one follows the live edge
    chartEl = document.createElement('div');
    chartEl.className = 'hv-chart';
    chartEl.innerHTML = `<div class="cw-tools hv-tools" role="toolbar" aria-label="覆盤標記工具">
        ${TOOLS.map(([k, l]) => `<button data-f="tool:${k}">${esc(l)}</button>`).join('')}
        <span class="sep"></span><button data-f="dir:bull">Bull</button><button data-f="dir:bear" class="bear">Bear</button>
        <span class="sep"></span><button data-f="htf" title="${HTF_LEGEND}">15m / 1h / 4h 高低</button>${htfLegend()}
        <button data-f="undo" title="Ctrl+Z">復原</button></div>
      <div class="cw-sub"><div class="cw-tfs" role="group" aria-label="時框">${TFS.map(t => `<button data-tf="${t}">${t}</button>`).join('')}</div>
        <span class="muted hv-tip">滾輪縮放 · 拖動平移 · 拖價軸 / 時間軸放大縮細 · 你畫嘅標記只存喺呢個 setup，唔影響 Trader</span></div>
      <div class="cw-fig hv-fig"><canvas aria-label="${esc(it.symbol)} chart"></canvas><div class="cw-hud"></div></div>`;
    chart = new Chart(host, chartEl, it.symbol);
    setTool(tool); setDir(dir); setHtf(htfOn);
  }

  const shown = () => list.filter(x => (src === 'all' || x.source === src) && (out === 'all' || x.out === out));

  function detail(it) {
    if (!it) return '<p class="cw-empty">冇 setup 符合呢個篩選。</p>';
    const e = it.eval, t = it.trade, codes = e?.codes ?? [], notes = e?.notes ?? [], vs = e && !e.error ? vsLine(e) : '';
    const evalLine = !e ? '未評估：平倉後即刻分析，每晚 22:30 UTC 再定案' : e.error ? `分析失敗（${e.error}），遲啲再試` : `評估於 ${when(e.at)}${e.partial ? ' · 初步，之後再評' : ''}`
      + `${Number.isFinite(e.mae) ? ` · MAE ${e.mae.toFixed(2)}R · MFE ${(e.mfe ?? 0).toFixed(2)}R` : ''}`;
    return `<div class="hv-head"><h3>${esc(it.symbol.replace('USDT', ''))} ${zh.side(it.direction)} · ${esc(zh.SOURCE[it.source] ?? it.source)} · ${when(it.start)}</h3>
      <div class="hv-res">${linesHTML(it)}</div></div>
      <div class="hv-fig-slot"></div>
      <p class="muted">Entry ${fmt(it.entry)} · SL ${fmt(it.stop)} · TP ${fmt(it.target)}${it.zone ? ` · zone ${fmt(it.zone.lo)}–${fmt(it.zone.hi)}` : ''}${it.fib ? ` · Fib ${it.fib.ret}` : ''}
        · 入 ${it.fillAt ? `${when(it.fillAt)} @ ${fmt(it.fill)}${(t?.fillType ?? e?.fillType) === 'market' ? '（市價入）' : ''}` : '—'} · 出 ${it.exitAt ? `${when(it.exitAt)} @ ${fmt(it.exit)}` : '—'}</p>
      ${t ? `<p>實際交易：入 ${fmt(t.fill ?? t.entry)} → 出 ${fmt(t.exit)} · ${esc(it.source === 'fred' ? zh.fredSt(t) : zh.ex(t.reason))} ${rr(t.r)}
        ${t.account === 'pmr' ? ` <button data-f="review:${esc(t.id)}">覆盤評分</button>` : ''}</p>` : ''}
      ${it.skip ? `<p class="muted">SMC 冇入：${esc(it.skip)}</p>` : ''}
      <p class="muted">${esc(evalLine)}</p>
      ${vs ? `<p class="muted">${esc(vs)}</p>` : ''}
      ${codes.length ? `<p>${codes.map(c => `<span class="chip">${esc(zh.code(c))}</span>`).join('')}</p>` : ''}
      ${notes.length ? `<ul class="hv-notes">${notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}`;
  }

  function build() {
    list = historyItems(api.state());
    const rows = shown();
    if (!rows.some(x => x.id === sel)) sel = rows[0]?.id ?? null;
    const focus = document.activeElement?.closest?.('.hist [data-f]:not(.hv-chart [data-f])')?.dataset.f, scroll = dlg.querySelector('.hv-list')?.scrollTop ?? 0;
    const seg = (key, opts, cur_) => opts.map(([v, l]) => `<button data-f="${key}:${v}" class="${cur_ === v ? 'on' : ''}" aria-pressed="${cur_ === v}">${esc(l)}</button>`).join('');
    const it = rows.find(x => x.id === sel);
    dlg.innerHTML = `<header class="hv-top"><h2>覆盤牆 · 過往 setup 同交易</h2><span class="muted">${rows.length} / ${list.length} 個 · ↑↓ 揀 · Esc 關</span>
        <button data-f="x" aria-label="關閉" title="Esc 關閉">✕</button></header>
      <div class="hv-filters"><div class="cw-seg" role="group" aria-label="來源">${seg('src', SRC, src)}</div>
        <div class="cw-seg" role="group" aria-label="結果">${seg('out', OUTS, out)}</div></div>
      <ul class="hv-list" aria-label="過往 setup">${rows.map(x => `<li><button data-f="id:${esc(x.id)}" class="${x.id === sel ? 'on' : ''}" aria-current="${x.id === sel}">
        <b>${esc(x.symbol.replace('USDT', ''))}</b> ${zh.side(x.direction)} <span class="hv-src">${esc(zh.SOURCE[x.source] ?? x.source)}</span>
        <span class="hv-out">${linesHTML(x)}</span>
        <small>${when(x.start)}${x.eval?.codes?.length ? ` · ${esc(zh.code(x.eval.codes[0]))}` : ''}</small></button></li>`).join('') || '<li class="cw-empty">未有</li>'}</ul>
      <section class="hv-main">${detail(it)}</section>`;
    if (sel !== chartFor || !chartEl) makeChart(it);
    if (chartEl) { dlg.querySelector('.hv-fig-slot')?.replaceWith(chartEl); if (chart.err && !chart.bars.length) chart.load(); else chart.draw(); } // a failed load (429) retries on the next render
    dlg.querySelector('.hv-list').scrollTop = scroll;
    if (focus) dlg.querySelector(`[data-f="${CSS.escape(focus)}"]`)?.focus();
  }

  function select(id, focus) {
    sel = id; build();
    const b = dlg.querySelector(`[data-f="${CSS.escape(`id:${id}`)}"]`);
    if (focus) b?.focus();
    b?.scrollIntoView({ block: 'nearest' });
  }
  function back() {
    if (!undo.length) return;
    api.setReviewMarks?.(chartFor, undo.pop());
    chart?.draw();
  }

  dlg.addEventListener('click', e => {
    const tb = e.target.closest('[data-tf]');
    if (tb && chart) { tf = tb.dataset.tf; return chart.setTf(tf); }
    const f = e.target.closest('[data-f]')?.dataset.f;
    if (!f) return;
    const [k, v] = f.split(/:(.*)/s);
    if (k === 'x') return dlg.close();
    if (k === 'review') { dlg.close(); return api.onReview?.(v); }
    if (k === 'id') return select(v);
    if (k === 'tool') return setTool(v);
    if (k === 'dir') return setDir(v);
    if (k === 'htf') return setHtf(!htfOn);
    if (k === 'undo') return back();
    if (k === 'src') src = v; else if (k === 'out') out = v;
    build();
  });
  // ↑ / ↓ on a list row moves the selection; Ctrl+Z undoes a review mark; Esc drops a drawing tool before it closes the
  // viewer. The desk's own shortcuts stay off while the viewer is open.
  dlg.addEventListener('keydown', e => {
    e.stopPropagation();
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); return back(); }
    if (e.key === 'Escape' && tool !== 'cursor') { e.preventDefault(); return setTool('cursor'); }
    if (!['ArrowDown', 'ArrowUp'].includes(e.key) || !e.target.closest('.hv-list')) return;
    e.preventDefault();
    const rows = shown(), i = rows.findIndex(x => x.id === sel), n = rows[i + (e.key === 'ArrowDown' ? 1 : -1)];
    if (n) select(n.id, true);
  });
  dlg.addEventListener('cancel', e => { if (tool !== 'cursor') { e.preventDefault(); setTool('cursor'); } });
  dlg.addEventListener('close', () => { document.body.classList.remove('wall-open'); api.onClose?.(); });

  return {
    isOpen: () => dlg.open,
    // key = a setup / trade / plan id (a review-wall card or chart); null = keep the last selection.
    show(key) {
      const all = historyItems(api.state()), it = key ? all.find(x => x.keys.includes(key)) : null;
      if (it) { sel = it.id; if (src !== 'all' && src !== it.source) src = 'all'; if (out !== 'all' && out !== it.out) out = 'all'; }
      document.body.classList.add('wall-open'); // the 3D room's movement keys stay off (ui/scene.mjs)
      if (!dlg.open) dlg.showModal();
      build();
      const b = dlg.querySelector(`[data-f="${CSS.escape(`id:${sel}`)}"]`);
      b?.focus(); b?.scrollIntoView({ block: 'nearest' });
    },
    update() { if (dlg.open) build(); },
  };
}
