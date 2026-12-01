// Picks wall: the Screener's shortlist as interactive charts (zoom, pan, timeframes, older history on demand)
// where Fred marks FVG / OB / MSS / HH HL LH LL / liquidity and his own SL / target. Marks save to state.marks. His hand-drawn
// MSS and FVG / OB marks veto proposals against them (core/reviewer.mjs markCheck); auto marks never count. His SL / target
// are record only (Fred, 2026-11-28): drawn, and copied onto a proposal's plan.marks for review, never used for fills.
// The traders' own drawings (PMR 1H pattern, 15m POI, 5m FVG, SMC zone / sweep / structure level, entries, SL, TP) are the
// G layer. A pending PMR limit can be rejected from its tile (Fred, 2026-11-28): the order is cancelled, recorded as
// FRED_REJECT and replayed by the postmortem like any other decline.
// Chart candles come from Aster klines for display only. The scanner and paper fills keep using completed 1m bars.
import { chartBars } from '../core/aster.mjs';
import { fredCharts, fredStatus } from '../core/fred.mjs';
import { FIB, fibLevel, latestMss } from '../core/reviewer.mjs';
import { C, FONT, fmt, pct, statusColor } from './charts.mjs';
import * as zh from './zh.mjs';

const TFS = ['1m', '5m', '15m', '1h', '4h', '1d'];
const SPAN = { '1m': 6e4, '5m': 3e5, '15m': 9e5, '1h': 36e5, '4h': 144e5, '1d': 864e5 };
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
const PAST = '#c084fc', PAST_LABEL = { en: 'Past Entry', sl: 'Past SL', tp: 'Past Target' };
const DRAG = new Set(['fvg', 'ob', 'mss', 'fib']), TAGS = new Set(['HH', 'HL', 'LH', 'LL']), LEVELS = new Set(['en', 'sl', 'tp']);
const AX = 70, BX = 22, MAX_BARS = 4000, MAX_MARKS = 120;
const UP = C.up, DOWN = C.down, LIQ = '#fbbf24';
const WHY = { fred: '你嘅 plan', held: '持倉中', pinned: '★ 你 pin 咗', smc: 'SMC setup', setup: 'PMR setup', volume: '成交額' };

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const rgba = (hex, a) => `rgba(${parseInt(hex.slice(1, 3), 16)},${parseInt(hex.slice(3, 5), 16)},${parseInt(hex.slice(5, 7), 16)},${a})`;
const uid = () => Math.random().toString(36).slice(2, 10);
const short = s => String(s).replace(/USDT$/, '');
const pad = n => String(n).padStart(2, '0');
const LS = {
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

class Chart {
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
    this.bars = cache[`${this.src()}|${this.sym}|${this.tf}`]?.bars ?? [];
    this.reset();
    this.load();
  }
  // Same klines as the PMR Trader (mark or traded), so Fred marks the candles the trader sees.
  src() { return this.wall.api.state().cfg.pmrSource === 'mark' ? 'mark' : 'trade'; }
  async load(force = false) {
    const tf = this.tf, key = `${this.src()}|${this.sym}|${tf}`, c = cache[key];
    if (c && !force && Date.now() - c.at < 25_000) return;
    try {
      const rows = await chartBars(this.sym, tf, { limit: c ? 60 : 600, source: this.src() });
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
    const tf = this.tf, key = `${this.src()}|${this.sym}|${tf}`;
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
  // PMR levels and the Trader's live order / position for this symbol (read-only).
  layer() {
    if (!this.wall.layerOn()) return { zones: [], lines: [] };
    const s = this.wall.api.scan()[this.sym], st = this.wall.api.state(), zones = [], lines = [];
    if (s?.anchor) {
      lines.push({ price: s.anchor.boundary, color: C.boundary, label: `PMR ${zh.pat(s.anchor.type)} ${s.anchor.direction === 1 ? '↑' : '↓'}`, from: s.anchor.t - 36e5, dash: [6, 4] });
      lines.push({ price: s.anchor.target, color: C.target, label: 'PMR 1H target', from: s.anchor.t, dash: [2, 4] });
    }
    if (s?.poi) zones.push({ lo: s.poi.lo, hi: s.poi.hi, from: s.poi.knownAt - 9e5, label: `PMR 15m ${s.poi.type}` });
    const live = [...st.positions, ...st.orders].find(x => x.symbol === this.sym) ?? s?.plan;
    if (live) {
      const from = live.entryAt ?? live.plan?.signalAt ?? live.signalAt, fvg = (live.plan ?? live).fvg;
      if (fvg && Number.isFinite(fvg.lo)) zones.push({ lo: fvg.lo, hi: fvg.hi, from: (fvg.knownAt ?? from) - 15 * 6e4, label: 'PMR 5m FVG', color: 'rgba(96,165,250,.18)' });
      lines.push({ price: live.entry, color: C.entry, label: live.entryAt ? 'PMR 入場' : 'PMR 掛單', from, dash: [] },
        { price: live.stop, color: C.stop, label: 'PMR SL', from, dash: [] }, { price: live.target, color: C.target, label: 'PMR TP', from, dash: [] });
    }
    // SMC Trader's open position: its entry zone, the swept level, the structure level it broke, entry / SL / TP
    const sp = st.smc?.acct?.pos?.[this.sym];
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
    const cw = this.cw, ch = this.ch, b = this.bars, n = b.length, layer = this.layer(), [s, e] = this.scale(layer);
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
    const marks = this.wall.marksOf(this.sym);
    for (const m of marks) if (m.type === 'fvg' || m.type === 'ob') this.drawMark(m, 1);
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
    for (const p of (this.wall.api.state().fred?.past ?? []).filter(q => q.symbol === this.sym).slice(-3)) {
      const x0 = Math.max(0, this.xc(this.tIdx(p.t1)));
      c.globalAlpha = 0.5; c.strokeStyle = c.fillStyle = PAST; c.setLineDash([4, 4]); c.lineWidth = 1.2; c.textAlign = 'left';
      for (const [v, lb] of [[p.entry, 'E'], [p.stop, 'SL'], [p.target, 'TP']]) {
        const yy = Math.round(this.y(v)) + 0.5;
        c.beginPath(); c.moveTo(x0, yy); c.lineTo(cw, yy); c.stroke(); c.fillText(`Past ${lb} ${fmt(v)}`, x0 + 4, yy - 4);
      }
      c.setLineDash([]); c.lineWidth = 1; c.globalAlpha = 1;
    }
    for (const m of marks) if (m.type !== 'fvg' && m.type !== 'ob') this.drawMark(m, 1);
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
function detect(ch) {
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

// api: { state(), scan(), setMarks(sym, list), togglePick(sym, 'pin' | 'skip'), addPin(text), onClose() }
export function createChartWall(root, api) {
  let mode = LS.get('asd_fred_mode', 'coming') === 'past' ? 'past' : 'coming';
  let open = false, tool = 'cursor', dir = 'bull', layerOn = LS.get('asd_wall_layer', true), active = null, built = '', timer = 0, hintT = 0;
  const charts = {}, hist = {}, tfs = LS.get('asd_wall_tf', {});
  root.innerHTML = `
    <div class="cw-top"><h2>心水牆</h2><span class="muted" data-sub></span><button data-close title="Esc">✕ 返去 desk</button></div>
    <div class="cw-tools" role="toolbar" aria-label="畫圖工具">
      ${TOOLS.map(([k, l, s]) => `${k === 'en' ? `<span class="cw-seg" role="group" aria-label="Setup 類型"><button data-mode="coming" title="${MODE_HINT.coming}">Coming setup</button><button data-mode="past" class="past" title="${MODE_HINT.past}">Past setup<kbd>P</kbd></button></span>` : ''}<button data-tool="${k}" aria-pressed="false">${l}<kbd>${s}</kbd></button>${k === 'tp' ? '<span class="muted" data-coming aria-live="polite"></span>' : ''}`).join('')}
      <span class="sep"></span><button data-dir="bull" class="on" aria-pressed="true">Bull<kbd>B</kbd></button><button data-dir="bear" class="bear" aria-pressed="false">Bear</button>
      <span class="sep"></span><button data-do="auto" title="揀咗嗰個 chart 而家睇到嘅範圍">自動 FVG / swings<kbd>A</kbd></button>
      <button data-do="layer" aria-pressed="false" title="PMR 同 SMC Trader 自己畫嘅：1H 形態、15m POI、5m FVG、SMC zone / sweep / 結構位、入場、SL、TP">Trader 畫嘅嘢<kbd>G</kbd></button>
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
    api, tool: () => tool, dir: () => dir, layerOn: () => layerOn, marksOf,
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
      hint(ok ? `已經將 ${short(sym)} 存做 Past setup（紫色淡線）。` : ok === false ? 'Past：SL 同 Target 要喺 Entry 兩邊'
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
    $('[data-sub]').textContent = `Screener 心水 ${picks().length} 隻 · ${st2.cfg.collect?.pmr ? '收集數據模式：Reviewer 拒絕嘅單都照做' : st2.cfg.picksOnly ? 'Trader 只會喺呢度揀單' : 'Picks-only 已關：Trader 會做所有 watch 嘅股'} · 你手畫嘅 MSS 同 FVG/OB 會令 Trader 拒絕對頭嘅單（自動標記唔計）`;
  }
  function renderRail() {
    if (document.activeElement?.closest('.cw-rail input')) return;
    const st = api.state(), scan = api.scan(), ps = picks(), inPicks = new Set(ps.map(p => p.symbol));
    const others = Object.values(scan).filter(s => !inPicks.has(s.symbol));
    const dec = (st.decisions ?? []).filter(d => inPicks.has(d.symbol) || d.reason === 'NOT_IN_PICKS' || d.waived || d.overrode).slice(0, 8);
    const sym = s => `<b>${esc(short(s))}</b>`;
    rail.innerHTML = `
      <h3>Trader 揀單範圍</h3>
      <p class="muted">PMR 喺下面呢 ${ps.length} 隻出 proposal，Reviewer 核完先會落 paper 單。其他股就算出 proposal 都會記做「唔喺 picks」。</p>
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
      build(); setTool(tool); setLayer(layerOn); setMode(mode, false);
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
      if ((k === '+' || k === '=') && charts[active]) return charts[active].zoom(1.3);
      if (k === '-' && charts[active]) return charts[active].zoom(1 / 1.3);
    },
  });
  return wall;
}
