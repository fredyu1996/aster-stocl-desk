// Shared interactive candle chart (Picks wall ui/wall.mjs, 覆盤牆 history viewer ui/history.mjs): Aster klines for display
// only (zoom, pan, older history on demand, TradingView-style axis drags), Fred's mark tools, the host's overlay and the
// 15m / 1h / 4h previous-candle High / Low lines (core/levels.mjs). The host ("wall") supplies: api.state(), tool(), dir(),
// tfOf(sym), marksOf(sym), setActive(sym), addMark(sym, m), removeMark(sym, id); optional overlay(chart) → { zones, lines,
// marks (drawn faded, not erasable), dots }, pastOf(sym) (saved Past setups), endAt(sym) (a fixed window ending there instead
// of the live edge), htfOn(), htfFixed(sym) (levels already known) / htfAt(sym) (fetch them as of that time; else live).
import { chartBars } from '../core/aster.mjs';
import { HTF, HTF_LABEL, htfLevels } from '../core/levels.mjs';
import { FIB, fibLevel } from '../core/reviewer.mjs';
import { C, FONT, HTF_COLOR, fmt, htfOnly } from './charts.mjs';
export { HTF_COLOR };
export const TFS = ['1m', '5m', '15m', '1h', '4h', '1d'];
export const SPAN = { '1m': 6e4, '5m': 3e5, '15m': 9e5, '1h': 36e5, '4h': 144e5, '1d': 864e5 };
export const PAST = '#c084fc', PAST_LABEL = { en: 'Past Entry', sl: 'Past SL', tp: 'Past Target' };
export const DRAG = new Set(['fvg', 'ob', 'mss', 'fib']), TAGS = new Set(['HH', 'HL', 'LH', 'LL']), LEVELS = new Set(['en', 'sl', 'tp']);
const AX = 70, BX = 22, MAX_BARS = 4000;
export const MAX_MARKS = 120;
const UP = C.up, DOWN = C.down, LIQ = '#fbbf24';
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const rgba = (hex, a) => `rgba(${parseInt(hex.slice(1, 3), 16)},${parseInt(hex.slice(3, 5), 16)},${parseInt(hex.slice(5, 7), 16)},${a})`;
export const uid = () => Math.random().toString(36).slice(2, 10);
export const short = s => String(s).replace(/USDT$/, '');
const pad = n => String(n).padStart(2, '0');
export const LS = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage blocked */ } },
};
function tlabel(t, tf, mode) {
  const d = new Date(t), md = `${d.getMonth() + 1}/${d.getDate()}`, hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (mode === 'full') return tf === '1d' ? md : `${md} ${hm}`;
  return mode === 'day' ? md : hm;
}
function niceStep(range, n) {
  const raw = range / n, m = 10 ** Math.floor(Math.log10(raw));
  for (const k of [1, 2, 2.5, 5, 10]) if (k * m >= raw) return k * m;
  return 10 * m;
}
const mergeBars = (a = [], b = []) => { const m = new Map(a.map(x => [x.t, x])); for (const x of b) m.set(x.t, x); return [...m.values()].sort((p, q) => p.t - q.t); };
const cache = {};
// 15m / 1h / 4h previous-candle High / Low (core/levels.mjs), muted, thin; toggled by the host (htfOn).
export const HTF_LEGEND = 'H·L = 上一支完成咗嘅 K 線嘅高位同低位，跟 chart 時框：1m / 5m / 15m 顯示 15m，1h 顯示 1h，4h / 1d 顯示 4h（即時圖以而家計；覆盤以 setup 開始嗰刻計）';
// Legend of the 15m / 1h / 4h lines (shared by the Picks wall and the history viewer): colour swatches + the definition.
export const htfLegend = () => `<span class="cw-legend" title="${HTF_LEGEND}">${Object.entries({ m15: '15m', h1: '1h', h4: '4h' })
  .map(([k, l]) => `<i style="background:${HTF_COLOR[k]}"></i>${l} H/L`).join(' ')} · 上一支完成咗嘅 K 線</span>`;
const htfCache = {}; // `${src}|${sym}|${at | 'live'}` → { levels, slot, busy }; live entries re-read when a new 15m candle has closed
function htfGet(sym, src, at, onLoad) {
  const live = at == null, key = `${src}|${sym}|${live ? 'live' : at}`, slot = Math.floor(Date.now() / HTF.m15), e = htfCache[key];
  if ((!e || e.failed || (live && e.slot !== slot)) && !e?.busy && !(e?.failed > Date.now() - 60_000)) {
    const n = htfCache[key] = { levels: e?.levels ?? null, slot, busy: true };
    // 40 × 15m = 10 h: covers the previous 4h candle (at most 8 h back); 1h and 4h are built from the 15m candles
    chartBars(sym, '15m', { limit: 40, source: src, ...(live ? {} : { endTime: at }) })
      .then(rows => { n.levels = htfLevels({ '15m': rows }, live ? Date.now() : at); })
      .catch(() => { n.failed = Date.now(); })
      .finally(() => { n.busy = false; onLoad(); });
  }
  return htfCache[key]?.levels ?? null;
}

export class Chart {
  constructor(wall, el, sym) {
    Object.assign(this, { wall, el, sym, bars: [], bw: 7, end: 0, W: 0, H: 0, hover: null, down: null, prev: null, err: '', yMan: null });
    this.fig = el.querySelector('.cw-fig'); this.cv = this.fig.querySelector('canvas'); this.ctx = this.cv.getContext('2d');
    this.hud = this.fig.querySelector('.cw-hud');
    this.ro = new ResizeObserver(() => this.resize()); this.ro.observe(this.fig);
    const cv = this.cv;
    cv.addEventListener('wheel', e => this.wheel(e), { passive: false });
    cv.addEventListener('pointerdown', e => this.pdown(e));
    cv.addEventListener('pointermove', e => this.pmove(e));
    cv.addEventListener('pointerup', e => this.pup(e));
    cv.addEventListener('pointercancel', () => { this.down = null; this.prev = null; this.draw(); });
    cv.addEventListener('pointerleave', () => { if (!this.down) { this.hover = null; this.draw(); } });
    cv.addEventListener('dblclick', e => { if (this.zone(this.pt(e)) === 'price') { this.yMan = null; this.draw(); } else this.reset(); });
    this.setTf(wall.tfOf(sym));
  }
  setTf(tf) {
    this.tf = TFS.includes(tf) ? tf : '15m'; this.span = SPAN[this.tf]; this.noOlder = false;
    this.el.querySelectorAll('.cw-tfs button').forEach(b => { const on = b.dataset.tf === this.tf; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
    this.bars = cache[this.key()]?.bars ?? [];
    this.reset();
    this.load();
  }
  // Same klines as the PMR Trader (mark or traded), so Fred marks the candles the trader sees.
  src() { return this.wall.api.state().cfg.pmrSource === 'mark' ? 'mark' : 'trade'; }
  // `${src}|${sym}|${tf}`, plus `|${end}` for a fixed window (history viewer: endAt), which is read once.
  key(tf = this.tf) { const end = this.wall.endAt?.(this.sym); return `${this.src()}|${this.sym}|${tf}${end ? `|${end}` : ''}`; }
  async load(force = false) {
    const tf = this.tf, key = this.key(), c = cache[key], end = this.wall.endAt?.(this.sym);
    if (c && !force && (end || Date.now() - c.at < 25_000)) return;
    try {
      const rows = await chartBars(this.sym, tf, { limit: c ? 60 : 600, source: this.src(), ...(end ? { endTime: end } : {}) });
      cache[key] = { bars: mergeBars(cache[key]?.bars, rows), at: Date.now() };
      this.err = '';
    } catch (e) { this.err = e.message; }
    if (tf !== this.tf) return;
    const had = this.bars.length;
    this.bars = cache[key]?.bars ?? [];
    if (!had) this.reset();
    else if (this.end >= had - 2) this.end += this.bars.length - had; // follow the right edge as new candles arrive
    this.draw();
  }
  async older() {
    if (this.oldBusy || this.noOlder || !this.bars.length || this.bars.length >= MAX_BARS) return;
    this.oldBusy = true;
    const tf = this.tf, key = this.key();
    try {
      const rows = await chartBars(this.sym, tf, { limit: 500, endTime: this.bars[0].t - 1, source: this.src() });
      if (tf !== this.tf) return;
      if (!rows.length) { this.noOlder = true; return; }
      const before = this.bars.length, merged = mergeBars(rows, this.bars);
      cache[key] = { bars: merged, at: cache[key]?.at ?? Date.now() };
      this.bars = merged; this.end += merged.length - before; this.draw();
    } catch { /* keep what we have */ } finally { this.oldBusy = false; }
  }
  reset() { this.bw = 7; this.end = this.bars.length + 4; this.yMan = null; this.draw(); }
  // Axis areas (Fred, 2026-11-29: drag the axes to zoom, like TradingView): the price axis on the right, the time axis at the
  // bottom, and the corner between them = the 自動 (auto price scale) button.
  zone(p) {
    if (p.x >= this.cw && p.y >= this.ch) return 'auto';
    if (p.x >= this.cw) return 'price';
    if (p.y >= this.ch) return 'time';
    return 'plot';
  }
  // Price scale from a drag on the price axis: down = wider range (squeeze the candles), up = narrower (stretch), around the middle.
  stretchY(f) {
    const mid = (this.hi + this.lo) / 2, half = Math.max((this.hi - this.lo) / 2 * f, Math.abs(mid) * 1e-5);
    this.yMan = { hi: mid + half, lo: mid - half }; this.draw();
  }
  toolCursor() { const t = this.wall.tool(); return t === 'cursor' ? 'grab' : t === 'erase' ? 'pointer' : 'crosshair'; }
  resize() {
    const r = this.fig.getBoundingClientRect();
    if (!r.width || !r.height) return;
    this.W = r.width; this.H = r.height;
    const d = devicePixelRatio || 1;
    this.cv.width = Math.round(r.width * d); this.cv.height = Math.round(r.height * d); this.ctx.setTransform(d, 0, 0, d, 0, 0);
    this.draw();
  }
  get cw() { return Math.max(10, this.W - AX); }
  get ch() { return Math.max(10, this.H - BX); }
  get start() { return this.end - this.cw / this.bw; }
  last() { return this.bars.at(-1)?.c; }
  // HTF levels to draw: the host's own (a setup's recorded levels), else fetched as of htfAt (else live); null = off.
  htfNow() {
    if (!this.wall.htfOn?.()) return null;
    const fixed = this.wall.htfFixed?.(this.sym), at = this.wall.htfAt?.(this.sym) ?? null;
    if (fixed) return fixed;
    // live: only while the chart is current (its last candle closes within one span of now); stale candles → hidden
    const last = this.bars.at(-1);
    if (at == null && !(last && last.t + 2 * this.span >= Date.now())) return null;
    // live chart on 1m / 5m / 15m: its own candles cover the previous 4h candle → no extra request (Aster 429s on bursts)
    if (at == null && SPAN[this.tf] <= SPAN['15m'] && this.bars.length) { const lv = htfLevels({ [this.tf]: this.bars }, Date.now()); if (lv.m15 && lv.h1 && lv.h4) return lv; }
    return htfGet(this.sym, this.src(), at, () => this.draw());
  }
  xc(i) { return (i + 0.5 - this.start) * this.bw; }
  ix(x) { return x / this.bw + this.start - 0.5; }
  tIdx(t) {
    const b = this.bars, n = b.length;
    if (t <= b[0].t) return (t - b[0].t) / this.span;
    if (t >= b[n - 1].t) return n - 1 + (t - b[n - 1].t) / this.span;
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (b[m].t <= t) lo = m; else hi = m; }
    return lo + (t - b[lo].t) / (b[hi].t - b[lo].t);
  }
  iT(i) {
    const b = this.bars, n = b.length;
    if (i <= 0) return b[0].t + i * this.span;
    if (i >= n - 1) return b[n - 1].t + (i - n + 1) * this.span;
    const lo = Math.floor(i);
    return b[lo].t + (i - lo) * (b[lo + 1].t - b[lo].t);
  }
  y(p) { return 10 + (this.hi - p) / (this.hi - this.lo) * (this.ch - 20); }
  py(y) { return this.hi - (y - 10) / (this.ch - 20) * (this.hi - this.lo); }
  clampEnd() { const n = this.bars.length, v = this.cw / this.bw; this.end = Math.max(5, Math.min(n + v * 0.6, this.end)); }
  zoom(f, x) {
    const px = x ?? this.cw * 0.85, i = this.ix(px);
    this.bw = Math.min(40, Math.max(1.2, this.bw * f));
    this.end = i + 0.5 - px / this.bw + this.cw / this.bw;
    this.clampEnd(); this.draw();
    if (this.start < 5) this.older();
  }
  scale(layer) {
    const b = this.bars, n = b.length, s = Math.max(0, Math.floor(this.start)), e = Math.min(n - 1, Math.ceil(this.end));
    if (this.yMan) { this.hi = this.yMan.hi; this.lo = this.yMan.lo; return [s, e]; }
    let hi = -Infinity, lo = Infinity;
    for (let i = s; i <= e; i++) { if (b[i].h > hi) hi = b[i].h; if (b[i].l < lo) lo = b[i].l; }
    if (!Number.isFinite(hi)) { hi = b[n - 1].h; lo = b[n - 1].l; }
    const span = hi - lo || hi * 0.01;
    // Pull in nearby PMR / trade levels so they stay visible, but not ones far away on a zoomed-in view.
    const mine = this.wall.marksOf(this.sym).filter(m => LEVELS.has(m.type)).map(m => ({ price: m.p1 }));   // Fred's own entry / SL / target stay in view too
    for (const l of [...layer.lines, ...mine]) if (Number.isFinite(l.price) && l.price > lo - span && l.price < hi + span) { hi = Math.max(hi, l.price); lo = Math.min(lo, l.price); }
    const pd = (hi - lo) * 0.08 || hi * 0.01;
    this.hi = hi + pd; this.lo = lo - pd;
    return [s, e];
  }
  draw() {
    const c = this.ctx, W = this.W, H = this.H;
    if (!W) return;
    c.clearRect(0, 0, W, H);
    if (!this.bars.length) {
      c.fillStyle = C.text; c.font = `13px ${FONT}`; c.textAlign = 'left'; c.textBaseline = 'middle';
      c.fillText(this.err ? `讀唔到 K 線：${this.err}` : '載入緊 K 線…', 14, H / 2);
      this.hud.textContent = '';
      return;
    }
    const cw = this.cw, ch = this.ch, b = this.bars, n = b.length, layer = { zones: [], lines: [], marks: [], dots: [], ...this.wall.overlay?.(this) }, [s, e] = this.scale(layer), htf = this.htfNow(), htfTags = [];
    c.lineWidth = 1; c.setLineDash([]); c.globalAlpha = 1;
    c.font = `11.5px ${FONT}`; c.textBaseline = 'middle'; c.textAlign = 'left'; c.fillStyle = C.text; c.strokeStyle = C.grid;
    const st = niceStep(this.hi - this.lo, Math.max(2, Math.round(ch / 56)));
    for (let p = Math.ceil(this.lo / st) * st; p <= this.hi; p += st) {
      const yy = Math.round(this.y(p)) + 0.5;
      c.beginPath(); c.moveTo(0, yy); c.lineTo(cw, yy); c.stroke(); c.fillText(fmt(p), cw + 6, yy);
    }
    const every = Math.max(1, Math.ceil(100 / this.bw));
    let lastDay = null;
    c.textAlign = 'center'; c.textBaseline = 'alphabetic';
    for (let i = Math.ceil(s / every) * every; i <= e; i += every) {
      const xx = this.xc(i);
      if (xx < 24 || xx > cw - 24) continue;
      const day = new Date(b[i].t).getDate();
      c.fillText(tlabel(b[i].t, this.tf, this.tf === '1d' || this.tf === '4h' || day !== lastDay ? 'day' : 'time'), xx, H - 6);
      lastDay = day;
      c.beginPath(); c.moveTo(Math.round(xx) + 0.5, 0); c.lineTo(Math.round(xx) + 0.5, ch); c.stroke();
    }
    c.save(); c.beginPath(); c.rect(0, 0, cw, ch); c.clip();
    for (const z of layer.zones) {
      const x0 = Math.max(0, this.xc(this.tIdx(z.from))), y0 = this.y(z.hi), y1 = this.y(z.lo);
      c.fillStyle = z.color ?? C.zone; c.fillRect(x0, y0, cw - x0, y1 - y0);
      c.strokeStyle = C.zoneEdge; c.strokeRect(x0, y0, cw - x0, y1 - y0);
      c.fillStyle = C.zoneEdge; c.textAlign = 'left'; c.fillText(z.label, x0 + 4, y0 - 4);
    }
    const marks = this.wall.marksOf(this.sym), boxes = m => m.type === 'fvg' || m.type === 'ob';
    for (const m of layer.marks) if (boxes(m)) this.drawMark(m, 0.55); // the host's read-only marks, faded
    for (const m of marks) if (boxes(m)) this.drawMark(m, 1);
    const body = Math.max(1, this.bw * 0.68);
    for (let i = s; i <= e; i++) {
      const k = b[i], xx = this.xc(i), up = k.c >= k.o, xr = Math.round(xx) + 0.5;
      c.globalAlpha = k.closed === false ? 0.5 : 1;
      c.strokeStyle = c.fillStyle = up ? UP : DOWN;
      c.beginPath(); c.moveTo(xr, this.y(k.h)); c.lineTo(xr, this.y(k.l)); c.stroke();
      const y1 = this.y(Math.max(k.o, k.c)), y2 = this.y(Math.min(k.o, k.c));
      c.fillRect(xx - body / 2, y1, body, Math.max(1, y2 - y1));
    }
    c.globalAlpha = 1;
    // Previous-candle High / Low of the chart's own timeframe only (1m / 5m / 15m → 15m, 1h → 1h, 4h / 1d → 4h): solid
    // lines with filled price tags on the right axis (Fred, 2026-12-03).
    for (const [k, v] of Object.entries(htfOnly(htf, this.tf) ?? {})) for (const [p, sd] of [[v.h, 'H'], [v.l, 'L']]) {
      const yy = Math.round(this.y(p)) + 0.5;
      if (!(yy >= 0 && yy <= ch)) continue;
      c.strokeStyle = HTF_COLOR[k]; c.beginPath(); c.moveTo(0, yy); c.lineTo(cw, yy); c.stroke();
      htfTags.push({ yy, color: HTF_COLOR[k], price: p });
      c.fillStyle = HTF_COLOR[k]; c.textAlign = 'right'; c.font = `11px ${FONT}`; c.fillText(`${HTF_LABEL[k]} ${sd}`, cw - 6, sd === 'H' ? yy - 4 : yy + 12);
    }
    c.font = `11.5px ${FONT}`;
    // Labels of nearby lines are nudged apart (sorted by height) so the PMR and SMC levels stay readable.
    const taken = [];
    for (const l of [...layer.lines].sort((p, q) => q.price - p.price)) {
      if (!Number.isFinite(l.price)) continue;
      const yy = Math.round(this.y(l.price)) + 0.5, x0 = Math.max(0, this.xc(this.tIdx(l.from ?? b[0].t)));
      c.strokeStyle = l.color; c.lineWidth = 1.4; c.setLineDash(l.dash ?? [6, 4]);
      c.beginPath(); c.moveTo(x0, yy); c.lineTo(cw, yy); c.stroke(); c.setLineDash([]); c.lineWidth = 1;
      let ty = yy - 4; while (taken.some(v => Math.abs(v - ty) < 12)) ty += 12;
      taken.push(ty);
      c.fillStyle = l.color; c.textAlign = 'right'; c.fillText(`${l.label} ${fmt(l.price)}`, cw - 6, ty);
    }
    // His saved Past setups of this symbol (newest 3): faded purple dashed E / SL / TP from t1, so he can tell them apart.
    for (const p of this.wall.pastOf?.(this.sym) ?? []) {
      const x0 = Math.max(0, this.xc(this.tIdx(p.t1)));
      c.globalAlpha = 0.5; c.strokeStyle = c.fillStyle = PAST; c.setLineDash([4, 4]); c.lineWidth = 1.2; c.textAlign = 'left';
      for (const [v, lb] of [[p.entry, 'E'], [p.stop, 'SL'], [p.target, 'TP']]) {
        const yy = Math.round(this.y(v)) + 0.5;
        c.beginPath(); c.moveTo(x0, yy); c.lineTo(cw, yy); c.stroke(); c.fillText(`Past ${lb} ${fmt(v)}`, x0 + 4, yy - 4);
      }
      c.setLineDash([]); c.lineWidth = 1; c.globalAlpha = 1;
    }
    for (const m of layer.marks) if (!boxes(m)) this.drawMark(m, 0.55);
    for (const m of marks) if (!boxes(m)) this.drawMark(m, 1);
    for (const d of layer.dots) { // fill / exit markers of the host
      const x = this.xc(this.tIdx(d.t)), yy = this.y(d.price);
      c.fillStyle = d.color; c.beginPath(); c.arc(x, yy, 4, 0, 7); c.fill();
      c.font = `600 11.5px ${FONT}`; c.textAlign = 'center'; c.textBaseline = 'alphabetic'; c.fillText(d.label, x, d.above ? yy - 8 : yy + 16);
    }
    if (this.prev) this.drawMark(this.prev, 0.75);
    const h = this.hover, lc = b[n - 1].c, ly = Math.round(this.y(lc)) + 0.5, lup = lc >= b[n - 1].o;
    c.setLineDash([2, 3]); c.strokeStyle = 'rgba(226,232,240,.35)'; c.beginPath(); c.moveTo(0, ly); c.lineTo(cw, ly); c.stroke();
    let hx = null;
    if (h && h.x < cw && h.y < ch) {
      hx = this.xc(Math.round(this.ix(h.x)));
      c.setLineDash([3, 4]); c.strokeStyle = 'rgba(226,232,240,.4)';
      c.beginPath(); c.moveTo(hx, 0); c.lineTo(hx, ch); c.moveTo(0, h.y); c.lineTo(cw, h.y); c.stroke();
    }
    c.setLineDash([]); c.restore();
    c.font = `600 11.5px ${FONT}`; c.textBaseline = 'middle'; c.textAlign = 'left';
    const box = (txt, yy, bg, fg) => { c.fillStyle = bg; c.fillRect(cw, yy - 9, AX, 18); c.fillStyle = fg; c.fillText(txt, cw + 6, yy); };
    for (const t of htfTags) box(fmt(t.price), t.yy, t.color, '#0b1120');
    box(fmt(lc), Math.min(ch - 9, Math.max(9, ly)), lup ? UP : DOWN, '#0b1120');   // pinned to the axis edge when the price is off-screen
    let hi = n - 1;
    if (hx != null) {
      box(fmt(this.py(h.y)), h.y, '#334155', '#e2e8f0');
      hi = Math.min(n - 1, Math.max(0, Math.round(this.ix(h.x))));
      const tl = tlabel(b[hi].t, this.tf, 'full'), tw = c.measureText(tl).width + 12;
      c.fillStyle = '#334155'; c.fillRect(hx - tw / 2, ch + 1, tw, BX - 2); c.fillStyle = '#e2e8f0'; c.textAlign = 'center'; c.fillText(tl, hx, ch + BX / 2);
    }
    // corner button: 自動 = auto price scale (lit when on); click it, or double-click the price axis, to go back to auto
    c.fillStyle = this.yMan ? '#3b82f6' : 'rgba(51,65,85,.6)'; c.fillRect(cw + 1, ch + 1, AX - 2, BX - 2);
    c.fillStyle = this.yMan ? '#fff' : '#94a3b8'; c.font = `600 11px ${FONT}`; c.textAlign = 'center'; c.textBaseline = 'middle';
    c.fillText(this.yMan ? '自動 ↺' : '自動', cw + AX / 2, ch + BX / 2);
    const k = b[hi];
    this.hud.textContent = `${this.tf}  O ${fmt(k.o)}  H ${fmt(k.h)}  L ${fmt(k.l)}  C ${fmt(k.c)}${k.closed === false ? '  （未收）' : ''}`;
  }
  drawMark(m, al) {
    const c = this.ctx, cw = this.cw, col = m.dir === 'bear' ? DOWN : UP, ga = al * (m.auto ? 0.55 : 1);
    const x1 = this.xc(this.tIdx(m.t1)), x2 = m.t2 != null ? this.xc(this.tIdx(m.t2)) : x1;
    c.globalAlpha = ga; c.setLineDash([]); c.lineWidth = 1.5;
    c.font = `600 11.5px ${FONT}`; c.textAlign = 'left'; c.textBaseline = 'alphabetic';
    if (m.type === 'fvg' || m.type === 'ob') {
      const L = Math.min(x1, x2), R = Math.max(x1, x2), T = this.y(Math.max(m.p1, m.p2)), B = this.y(Math.min(m.p1, m.p2));
      c.fillStyle = rgba(col, m.type === 'fvg' ? 0.2 : 0.12); c.fillRect(L, T, R - L, B - T);
      c.fillStyle = rgba(col, 0.07); c.fillRect(R, T, cw - R, B - T);
      c.strokeStyle = col;
      if (m.type === 'ob') c.strokeRect(L, T, R - L, B - T);
      else { c.globalAlpha = ga * 0.6; c.beginPath(); c.moveTo(L, T); c.lineTo(cw, T); c.moveTo(L, B); c.lineTo(cw, B); c.stroke(); c.globalAlpha = ga; }
      c.fillStyle = col; c.fillText(m.type.toUpperCase(), L + 4, B - T > 16 ? T + 13 : T - 4);
    } else if (m.type === 'fib') {
      // swing leg A → B (faint dashed diagonal) and the three retracement levels, from the leg's start to the right edge
      const L = Math.min(x1, x2), ya = this.y(m.p1), yb = this.y(m.p2), F = '#fbbf24';
      c.strokeStyle = rgba(F, 0.45); c.setLineDash([3, 4]); c.beginPath(); c.moveTo(x1, ya); c.lineTo(x2, yb); c.stroke(); c.setLineDash([]);
      c.textAlign = 'left';
      for (const r of FIB) {
        const p = fibLevel(m, r), yy = this.y(p);
        c.strokeStyle = F; c.globalAlpha = ga * (r === 0.618 ? 1 : 0.8); c.lineWidth = r === 0.618 ? 1.8 : 1.2;
        c.beginPath(); c.moveTo(L, yy); c.lineTo(cw, yy); c.stroke();
        c.fillStyle = F; c.fillText(`${r} · ${fmt(p)}`, L + 4, yy - 4);
      }
      c.globalAlpha = ga; c.lineWidth = 1.5;
    } else if (m.type === 'mss') {
      const yy = this.y(m.p1);
      c.strokeStyle = col; c.setLineDash([6, 4]); c.beginPath(); c.moveTo(Math.min(x1, x2), yy); c.lineTo(Math.max(x1, x2), yy); c.stroke(); c.setLineDash([]);
      c.fillStyle = col; c.textAlign = 'center'; c.fillText('MSS', (x1 + x2) / 2, m.dir === 'bear' ? yy + 14 : yy - 5);
    } else if (m.type === 'liq') {
      const yy = this.y(m.p1);
      c.strokeStyle = LIQ; c.setLineDash([2, 4]); c.beginPath(); c.moveTo(x1, yy); c.lineTo(cw, yy); c.stroke(); c.setLineDash([]);
      c.fillStyle = LIQ; c.fillText(`$$$ ${m.side === 'SSL' ? 'SSL' : 'BSL'}`, x1 + 4, m.side === 'SSL' ? yy + 14 : yy - 5);
    } else if (LEVELS.has(m.type)) {
      const past = m.mode === 'past', yy = this.y(m.p1), col2 = past ? PAST : { en: '#60a5fa', sl: '#ff5d5d', tp: '#3ee0a0' }[m.type], last = this.last();
      c.strokeStyle = col2; c.lineWidth = 2; if (past) c.setLineDash([4, 4]); else if (m.type === 'en') c.setLineDash([8, 4]);
      c.beginPath(); c.moveTo(x1, yy); c.lineTo(this.cw, yy); c.stroke(); c.setLineDash([]); c.lineWidth = 1.5;
      c.beginPath(); c.arc(x1, yy, 3.5, 0, 7); c.fillStyle = col2; c.fill();
      // R and R:R from his own entry when he drew one, else from the current price
      const mine = t => this.wall.marksOf(this.sym).filter(o => o.type === t && (o.mode === 'past') === past).at(-1)?.p1, en = mine('en'), sl = mine('sl'), tp = mine('tp');
      const base = Number.isFinite(en) ? en : last, risk = Number.isFinite(sl) && Number.isFinite(base) ? Math.abs(base - sl) : 0;
      const away = Number.isFinite(last) ? ` (${((m.p1 / last - 1) * 100).toFixed(2)}%)` : '';
      let r = '';
      if (m.type === 'tp' && risk > 0) r = ` · ${(Math.abs(m.p1 - base) / risk).toFixed(1)}R ${Number.isFinite(en) ? '由我嘅 Entry' : '由而家價'}`;
      else if (m.type === 'sl' && Number.isFinite(en)) r = ` · 風險 ${(Math.abs(en - m.p1) / en * 100).toFixed(2)}%`;
      else if (m.type === 'en' && risk > 0 && Number.isFinite(tp)) r = ` · R:R ${(Math.abs(tp - en) / risk).toFixed(1)}${(tp - en) * (en - sl) > 0 ? '' : '（SL / Target 同一邊？）'}`;
      const txt = `${(past ? PAST_LABEL : { en: '我嘅 Entry', sl: '我嘅 SL', tp: '我嘅 Target' })[m.type]} ${fmt(m.p1)}${away}${r}`, tw = c.measureText(txt).width;
      c.fillStyle = col2; c.textAlign = x1 + 6 + tw > this.cw - 4 ? 'right' : 'left';   // near the right edge: write it to the left of the anchor
      c.fillText(txt, c.textAlign === 'right' ? x1 - 8 : x1 + 6, m.p1 >= last ? yy - 5 : yy + 14); c.textAlign = 'left';
    } else if (m.type === 'tag') {
      const lb = String(m.label), top = lb[1] === 'H', tc = lb === 'HH' || lb === 'HL' ? UP : DOWN, ty = this.y(m.p1) + (top ? -13 : 13);
      c.font = `700 11px ${FONT}`;
      const w = c.measureText(lb).width + 10;
      c.fillStyle = rgba(tc, 0.22); c.beginPath(); if (c.roundRect) c.roundRect(x1 - w / 2, ty - 8, w, 16, 4); else c.rect(x1 - w / 2, ty - 8, w, 16); c.fill();
      c.fillStyle = tc; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(lb, x1, ty);
    }
    c.globalAlpha = 1;
  }
  pt(e) { const r = this.cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }
  at(p) {
    const n = this.bars.length, i = Math.round(this.ix(p.x));
    let price = this.py(p.y);
    if (i >= 0 && i < n) {
      const k = this.bars[i];
      let best = 10;
      for (const v of [k.o, k.h, k.l, k.c]) { const d = Math.abs(this.y(v) - p.y); if (d < best) { best = d; price = v; } }
    }
    return { i, t: this.iT(i), p: price };
  }
  wheel(e) {
    e.preventDefault();
    if (!this.bars.length) return;
    const p = this.pt(e);
    if (this.zone(p) === 'price') return this.stretchY(e.deltaY < 0 ? 1 / 1.1 : 1.1);
    if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      this.end += (e.deltaX || e.deltaY) / this.bw / 2; this.clampEnd(); this.draw();
      if (this.start < 5) this.older();
      return;
    }
    this.zoom(e.deltaY < 0 ? 1.12 : 1 / 1.12, p.x);
  }
  pdown(e) {
    if (e.button > 0 || !this.bars.length) return;
    this.wall.setActive(this.sym);
    const p = this.pt(e);
    try { this.cv.setPointerCapture(e.pointerId); } catch { /* not capturable */ }
    const z = this.zone(p);
    if (z === 'auto') { this.yMan = null; this.draw(); return; }
    this.down = { x: p.x, y: p.y, end: this.end, moved: false, a: this.at(p), axis: z === 'plot' ? null : z, bw: this.bw,
      hi: this.yMan?.hi ?? this.hi, lo: this.yMan?.lo ?? this.lo };
  }
  pmove(e) {
    const p = this.pt(e), d = this.down, tool = this.wall.tool();
    this.hover = p;
    if (!d) { const z = this.zone(p); this.cv.style.cursor = z === 'price' ? 'ns-resize' : z === 'time' ? 'ew-resize' : z === 'auto' ? 'pointer' : this.toolCursor(); }
    if (d) {
      if (Math.abs(p.x - d.x) + Math.abs(p.y - d.y) > 4) d.moved = true;
      if (d.axis === 'price') {
        // drag down = squeeze (wider price range), drag up = stretch; anchored at the middle of the range when the drag began
        const mid = (d.hi + d.lo) / 2, half = Math.max((d.hi - d.lo) / 2 * Math.exp((p.y - d.y) * 0.006), Math.abs(mid) * 1e-5);
        this.yMan = { hi: mid + half, lo: mid - half };
      } else if (d.axis === 'time') {
        // drag right = zoom in (wider candles), left = zoom out; the right edge stays where it is
        this.bw = Math.min(40, Math.max(1.2, d.bw * Math.exp((p.x - d.x) * 0.008)));
        this.end = d.end; this.clampEnd();
        if (this.start < 5) this.older();
      } else if (DRAG.has(tool)) {
        if (d.moved) {
          const q = this.at(p), dir = this.wall.dir();
          this.prev = tool === 'mss' ? { type: 'mss', dir, t1: d.a.t, t2: q.t, p1: d.a.p, tf: this.tf } : { type: tool, dir, t1: d.a.t, t2: q.t, p1: d.a.p, p2: q.p, tf: this.tf };
        }
      } else if (d.moved) {
        this.end = d.end - (p.x - d.x) / this.bw; this.clampEnd();
        // with a manual price scale the drag also moves the chart up and down
        if (this.yMan) { const dp = (p.y - d.y) / (this.ch - 20) * (d.hi - d.lo); this.yMan = { hi: d.hi + dp, lo: d.lo + dp }; }
        if (this.start < 5) this.older();
      }
    }
    this.draw();
  }
  pup(e) {
    const d = this.down, tool = this.wall.tool();
    this.down = null;
    if (!d) return;
    const p = this.pt(e);
    if (d.axis) return this.draw();
    if (DRAG.has(tool)) {
      const a = this.prev; this.prev = null;
      if (a && d.moved && (a.type === 'mss' || Math.abs(this.y(a.p1) - this.y(a.p2)) > 2)) this.wall.addMark(this.sym, a); else this.draw();
      return;
    }
    if (d.moved) return this.draw();
    const q = this.at(p), n = this.bars.length;
    if (tool === 'liq') this.wall.addMark(this.sym, { type: 'liq', t1: q.t, p1: q.p, side: q.p >= this.last() ? 'BSL' : 'SSL', tf: this.tf });
    else if (LEVELS.has(tool)) { if (q.i >= 0 && q.i < n) this.wall.addMark(this.sym, { type: tool, t1: q.t, p1: q.p, tf: this.tf }); }
    else if (TAGS.has(tool)) {
      if (q.i < 0 || q.i >= n) return;
      const k = this.bars[q.i];
      this.wall.addMark(this.sym, { type: 'tag', label: tool, t1: k.t, p1: tool[1] === 'H' ? k.h : k.l, tf: this.tf });
    } else if (tool === 'erase') { const m = this.hit(p); if (m) this.wall.removeMark(this.sym, m.id); }
  }
  hit(p) {
    const A = this.wall.marksOf(this.sym);
    for (let j = A.length - 1; j >= 0; j--) {
      const m = A[j], x1 = this.xc(this.tIdx(m.t1)), x2 = m.t2 != null ? this.xc(this.tIdx(m.t2)) : x1;
      if (m.type === 'fvg' || m.type === 'ob') {
        const T = this.y(Math.max(m.p1, m.p2)), B = this.y(Math.min(m.p1, m.p2));
        if (p.x >= Math.min(x1, x2) - 4 && p.y >= T - 5 && p.y <= B + 5) return m;
      } else if (m.type === 'fib') {
        if (p.x >= Math.min(x1, x2) - 6 && FIB.some(r => Math.abs(p.y - this.y(fibLevel(m, r))) < 7)) return m;
      } else if (m.type === 'mss' || m.type === 'liq' || LEVELS.has(m.type)) {
        const yy = this.y(m.p1), R = m.type === 'mss' ? Math.max(x1, x2) : this.cw;
        if (Math.abs(p.y - yy) < 8 && p.x >= Math.min(x1, x2) - 6 && p.x <= R + 6) return m;
      } else if (m.type === 'tag') {
        const ty = this.y(m.p1) + (String(m.label)[1] === 'H' ? -13 : 13);
        if (Math.abs(p.x - x1) < 14 && Math.abs(p.y - ty) < 11) return m;
      }
    }
    return null;
  }
}

// Visible-range FVGs (3-candle gaps ≥ 0.3 × average range) and fractal swings (4 bars each side) as faded auto marks.
export function detect(ch) {
  const b = ch.bars.filter(x => x.closed !== false), n = b.length;
  const s = Math.max(1, Math.floor(ch.end - Math.max(ch.cw / ch.bw, 140))), e = Math.min(n - 2, Math.ceil(ch.end));
  let avg = 0, cnt = 0;
  for (let i = s; i <= e; i++) { avg += b[i].h - b[i].l; cnt++; }
  avg /= cnt || 1;
  const fvg = [];
  for (let i = s; i <= e; i++) {
    const a = b[i - 1], z = b[i + 1];
    if (z.l > a.h && z.l - a.h > 0.3 * avg) fvg.push({ type: 'fvg', dir: 'bull', t1: a.t, t2: z.t, p1: a.h, p2: z.l });
    else if (z.h < a.l && a.l - z.h > 0.3 * avg) fvg.push({ type: 'fvg', dir: 'bear', t1: a.t, t2: z.t, p1: a.l, p2: z.h });
  }
  const k = 4, piv = [];
  for (let i = Math.max(k, s); i <= Math.min(n - 1 - k, e); i++) {
    let H = true, L = true;
    for (let j = i - k; j <= i + k; j++) { if (j === i) continue; if (b[j].h >= b[i].h) H = false; if (b[j].l <= b[i].l) L = false; }
    if (H) piv.push({ i, hi: true }); if (L) piv.push({ i, hi: false });
  }
  let lh = null, ll = null;
  const tags = [];
  for (const p of piv) {
    const q = b[p.i];
    if (p.hi) { if (lh != null) tags.push({ type: 'tag', label: q.h > lh ? 'HH' : 'LH', t1: q.t, p1: q.h }); lh = q.h; }
    else { if (ll != null) tags.push({ type: 'tag', label: q.l > ll ? 'HL' : 'LL', t1: q.t, p1: q.l }); ll = q.l; }
  }
  return { fvg: fvg.slice(-6), tags: tags.slice(-10) };
}
