// 覆盤牆 history viewer (Fred, 2026-12-02: 「我想整多個功能係覆盤牆到, 我可以睇番過往既交易chart, 唔會彈番去心水牆果到」).
// Past setups (state.setups with their nightly evaluation, core/evaluate.mjs) and closed trades (PMR / SMC trades, Fred's
// closed plans), newest first, with a large chart of the selected one. Display only: reads state, never writes it.
import { asterGet } from '../core/aster.mjs';
import { startOf } from '../core/evaluate.mjs';
import { isClosed } from '../core/fred.mjs';
import { pmrId } from '../core/setups.mjs';
import { C, drawCandles, fmt, hhmm, marksOverlay } from './charts.mjs';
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
      zone: s.zone ?? null, fib: s.fib ?? null, skip: s.skip ?? null, start: s.eval?.start ?? startOf(s, plan), eval: s.eval ?? null, plan, trade: null, setup: true });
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
  return [...items.values()].filter(it => Number.isFinite(it.start)).map(it => ({ ...it, ...facts(it) })).sort((a, b) => b.start - a.start);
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

export function createHistory(api) {
  const dlg = document.createElement('dialog');
  dlg.className = 'hist';
  dlg.setAttribute('aria-label', '覆盤牆 · 過往 setup 同交易');
  document.body.append(dlg);
  const bars = {}; // `${id}|${tf}` → 'busy' | null (failed) | bars; one fetch per id + tf per page load
  let src = 'all', out = 'all', tf = '1h', sel = null, list = [];

  function load(it) {
    const k = `${it.id}|${tf}`;
    if (k in bars) return;
    bars[k] = 'busy';
    const end = Math.min((it.exitAt ?? it.start) + 24 * H, Date.now());
    asterGet('/fapi/v1/markPriceKlines', { symbol: it.symbol, interval: tf, startTime: it.start - 48 * H, endTime: end, limit: 1500 })
      .then(rows => { bars[k] = rows.map(r => ({ t: +r[0], o: +r[1], h: +r[2], l: +r[3], c: +r[4] })).filter(b => b.c > 0); })
      .catch(() => { bars[k] = null; })
      .finally(() => { if (dlg.open) draw(); });
  }

  // Fred's hand-drawn marks (his zone, fib) of a fred row, the attached fib of a PMR row; only those near the bars' range.
  function handMarks(it, b) {
    const own = it.source === 'fred' ? (it.plan?.marksAt ?? api.state().marks?.[it.symbol] ?? [])
      .filter(m => m && !m.auto && m.mode !== 'past' && !['en', 'sl', 'tp'].includes(m.type)) : [];
    if (it.fib) own.push({ type: 'fib', p1: it.fib.a, p2: it.fib.b, t1: it.start });
    if (!b.length) return own.slice(-14);
    const lo = Math.min(...b.map(x => x.l)), hi = Math.max(...b.map(x => x.h)), pad = (hi - lo) * 0.5;
    return own.filter(m => [m.p1, m.p2].filter(Number.isFinite).every(v => v >= lo - pad && v <= hi + pad)).slice(-14);
  }

  function draw() {
    const it = list.find(x => x.id === sel), cv = dlg.querySelector('canvas');
    if (!it || !cv) return;
    load(it);
    const got = bars[`${it.id}|${tf}`], b = Array.isArray(got) ? got : [];
    const dpr = devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight;
    cv.width = w * dpr; cv.height = h * dpr;
    const ctx = cv.getContext('2d');
    ctx.scale(dpr, dpr);
    const from = it.start, mo = marksOverlay(handMarks(it, b));
    const ov = {
      lines: [{ price: it.entry, color: C.entry, label: 'E', from }, { price: it.stop, color: C.stop, label: 'SL', from }, { price: it.target, color: C.target, label: 'TP', from }, ...mo.lines],
      zones: [...(it.zone ? [{ lo: it.zone.lo, hi: it.zone.hi, from, to: it.exitAt ?? undefined, label: `${it.zone.tf ?? ''} ${String(it.zone.type ?? 'zone').toUpperCase()}`.trim() }] : []), ...mo.zones],
      marks: [it.fillAt && { t: it.fillAt, price: it.fill ?? it.entry, color: C.entry, label: '入', above: true }, it.exitAt && { t: it.exitAt, price: it.exit ?? it.entry, color: '#fbbf24', label: '出' }, ...mo.marks].filter(Boolean),
    };
    const empty = got === null ? '載入失敗，reload 再試' : got === 'busy' || got === undefined ? '載入緊…' : '呢段時間冇 K 線';
    drawCandles(ctx, { x: 0, y: 0, w, h }, b, { ...ov, font: 13, empty, title: `${it.symbol.replace('USDT', '')} · ${tf} · mark price` });
  }

  const shown = () => list.filter(x => (src === 'all' || x.source === src) && (out === 'all' || x.out === out));

  function detail(it) {
    if (!it) return '<p class="cw-empty">冇 setup 符合呢個篩選。</p>';
    const e = it.eval, t = it.trade, codes = e?.codes ?? [], notes = e?.notes ?? [];
    const evalLine = !e ? '未評估：每晚 22:30 UTC 會分析' : e.error ? `分析失敗（${e.error}），今晚再試` : `評估於 ${when(e.at)}${e.partial ? ' · 初步，聽晚再評' : ''}`
      + `${Number.isFinite(e.mae) ? ` · MAE ${e.mae.toFixed(2)}R · MFE ${(e.mfe ?? 0).toFixed(2)}R` : ''}`;
    return `<div class="hv-head"><h3>${esc(it.symbol.replace('USDT', ''))} ${zh.side(it.direction)} · ${esc(zh.SOURCE[it.source] ?? it.source)} · ${when(it.start)}</h3>
      <div class="hv-res">${linesHTML(it)}</div>
      <div class="cw-seg" role="group" aria-label="時框">${['1h', '15m'].map(x => `<button data-f="tf:${x}" class="${tf === x ? 'on' : ''}" aria-pressed="${tf === x}">${x}</button>`).join('')}</div></div>
      <div class="hv-fig"><canvas aria-label="${esc(it.symbol)} ${tf} chart"></canvas></div>
      <p class="muted">Entry ${fmt(it.entry)} · SL ${fmt(it.stop)} · TP ${fmt(it.target)}${it.zone ? ` · zone ${fmt(it.zone.lo)}–${fmt(it.zone.hi)}` : ''}${it.fib ? ` · Fib ${it.fib.ret}` : ''}
        · 入 ${it.fillAt ? `${when(it.fillAt)} @ ${fmt(it.fill)}${(t?.fillType ?? e?.fillType) === 'market' ? '（市價入）' : ''}` : '—'} · 出 ${it.exitAt ? `${when(it.exitAt)} @ ${fmt(it.exit)}` : '—'}</p>
      ${t ? `<p>實際交易：入 ${fmt(t.fill ?? t.entry)} → 出 ${fmt(t.exit)} · ${esc(it.source === 'fred' ? zh.fredSt(t) : zh.ex(t.reason))} ${rr(t.r)}
        ${t.account === 'pmr' ? ` <button data-f="review:${esc(t.id)}">覆盤評分</button>` : ''}</p>` : ''}
      ${it.skip ? `<p class="muted">SMC 冇入：${esc(it.skip)}</p>` : ''}
      <p class="muted">${esc(evalLine)}</p>
      ${codes.length ? `<p>${codes.map(c => `<span class="chip">${esc(zh.code(c))}</span>`).join('')}</p>` : ''}
      ${notes.length ? `<ul class="hv-notes">${notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}`;
  }

  function build() {
    list = historyItems(api.state());
    const rows = shown();
    if (!rows.some(x => x.id === sel)) sel = rows[0]?.id ?? null;
    const focus = document.activeElement?.closest?.('.hist [data-f]')?.dataset.f, scroll = dlg.querySelector('.hv-list')?.scrollTop ?? 0;
    const seg = (key, opts, cur) => opts.map(([v, l]) => `<button data-f="${key}:${v}" class="${cur === v ? 'on' : ''}" aria-pressed="${cur === v}">${esc(l)}</button>`).join('');
    dlg.innerHTML = `<header class="hv-top"><h2>覆盤牆 · 過往 setup 同交易</h2><span class="muted">${rows.length} / ${list.length} 個 · ↑↓ 揀 · Esc 關</span>
        <button data-f="x" aria-label="關閉" title="Esc 關閉">✕</button></header>
      <div class="hv-filters"><div class="cw-seg" role="group" aria-label="來源">${seg('src', SRC, src)}</div>
        <div class="cw-seg" role="group" aria-label="結果">${seg('out', OUTS, out)}</div></div>
      <ul class="hv-list" aria-label="過往 setup">${rows.map(it => `<li><button data-f="id:${esc(it.id)}" class="${it.id === sel ? 'on' : ''}" aria-current="${it.id === sel}">
        <b>${esc(it.symbol.replace('USDT', ''))}</b> ${zh.side(it.direction)} <span class="hv-src">${esc(zh.SOURCE[it.source] ?? it.source)}</span>
        <span class="hv-out">${linesHTML(it)}</span>
        <small>${when(it.start)}${it.eval?.codes?.length ? ` · ${esc(zh.code(it.eval.codes[0]))}` : ''}</small></button></li>`).join('') || '<li class="cw-empty">未有</li>'}</ul>
      <section class="hv-main">${detail(rows.find(x => x.id === sel))}</section>`;
    dlg.querySelector('.hv-list').scrollTop = scroll;
    if (focus) dlg.querySelector(`[data-f="${CSS.escape(focus)}"]`)?.focus();
    draw();
  }

  function select(id, focus) {
    sel = id; build();
    const b = dlg.querySelector(`[data-f="${CSS.escape(`id:${id}`)}"]`);
    if (focus) b?.focus();
    b?.scrollIntoView({ block: 'nearest' });
  }

  dlg.addEventListener('click', e => {
    const f = e.target.closest('[data-f]')?.dataset.f;
    if (!f) return;
    const [k, v] = f.split(/:(.*)/s);
    if (k === 'x') return dlg.close();
    if (k === 'review') { dlg.close(); return api.onReview?.(v); }
    if (k === 'id') return select(v);
    if (k === 'src') src = v; else if (k === 'out') out = v; else if (k === 'tf') tf = v;
    build();
  });
  // ↑ / ↓ on a list row moves the selection; the desk's own shortcuts stay off while the viewer is open.
  dlg.addEventListener('keydown', e => {
    e.stopPropagation();
    if (!['ArrowDown', 'ArrowUp'].includes(e.key) || !e.target.closest('.hv-list')) return;
    e.preventDefault();
    const rows = shown(), i = rows.findIndex(x => x.id === sel), n = rows[i + (e.key === 'ArrowDown' ? 1 : -1)];
    if (n) select(n.id, true);
  });
  dlg.addEventListener('close', () => { document.body.classList.remove('wall-open'); api.onClose?.(); });
  addEventListener('resize', () => { if (dlg.open) draw(); });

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
