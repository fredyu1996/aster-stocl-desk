// Fred's 1h order-block setup (core/fredob.mjs) on Aster stock perps. REPORT ONLY: never touches the live desk.
// Fred, 2026-11-29: codify his own chart plans (CRCL short, NVDA / SKHY longs) and measure whether they have an edge.
//  · Universe: today's top FOB_TOP (20) stock perps by 24h quote volume, plus CRCL, NVDA and SKHY (his examples).
//  · Bars: Aster mark-price 1m klines from listing (from 2025-07-01); 1h candles built from them (a partial hour never counts).
//  · Costs: taker fee 0.04 % per side on entry + exit notional, stop exits slipped ~0.05 % of the median price in ticks (the
//    bot/ict-aster.mjs model), target exits at the level. Funding is NOT modelled (holds last hours to days, so it matters).
//  · Variants (all reported, none picked): net R:R ≥ {2, 3} × wait {48 h, 120 h}, plus the SKHY-style sweep filter on 3 / 120 h.
//  · Calibration: Fred's three plans vs the detector's setups on the same symbols.
// Env: FOB_SYMBOLS (comma list, replaces the universe), FOB_TOP, FOB_CACHE (dir, same { from, bars } files as BT_CACHE),
//      FOB_OUT (JSON report path), FOB_FEE (0.0004), FOB_SLIP (0.0005).
// Run: FOB_CACHE=/tmp/bars FOB_OUT=/tmp/fredob.json node bot/fredob-aster.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isStock, specOf } from '../core/aster.mjs';
import { detect, H1, simulate } from '../core/fredob.mjs';
import { MIN } from '../core/pmr.mjs';
import { bars1m, report } from './backtest.mjs';

export const FOB_VARIANTS = {
  'rr2-48h': { minRR: 2, waitH: 48 }, 'rr2-120h': { minRR: 2, waitH: 120 },
  'rr3-48h': { minRR: 3, waitH: 48 }, 'rr3-120h': { minRR: 3, waitH: 120 },
  'rr3-120h-sweep': { minRR: 3, waitH: 120, sweep: true },
};
// Fred's plans as he drew them (prices from his chart; OB times = 1h candle open, UTC)
export const FRED_PLANS = [
  { s: 'CRCLUSDT', side: 'short', obOpen: '2026-11-27T13:00Z', obHi: 51.06, obLo: 50.36, entry: 50.71, sl: 51.12, tp: 48.44 },
  { s: 'NVDAUSDT', side: 'long', obOpen: '2026-11-23T12:00Z', obHi: 136.65, obLo: 134.16, entry: 135.68, tp: 171.53 },
  { s: 'SKHYUSDT', side: 'long', entry: 114.19, sl: 110.64, tp: 125.91 },
];
const EXAMPLES = FRED_PLANS.map(p => p.s), TOL = 0.003; // calibration tolerance: 0.3 % of price
const iso = t => new Date(t).toISOString().slice(0, 16);
const median = xs => { const a = [...xs].sort((x, y) => x - y); return a[Math.floor(a.length / 2)]; };

// cache: { from, bars } per source and symbol, as bot/backtest.mjs (BT_CACHE) and bot/ict-aster.mjs write it
async function loadBars(symbol, from, to, dir) {
  const file = dir && path.join(dir, `mark-${symbol}.json`);
  let c = null;
  try { c = file && JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* no cache yet */ }
  let have = Array.isArray(c) ? c : c?.bars ?? [];
  if (!have.length || !(c.from <= from)) have = await bars1m(symbol, from, to, undefined, 'mark');
  else if (have.at(-1).t < to) have = have.concat(await bars1m(symbol, have.at(-1).t, to, undefined, 'mark'));
  if (file) { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file, JSON.stringify({ from: Math.min(from, c?.from ?? from), bars: have })); }
  return have.filter(b => b.t > from && b.t <= to);
}

// calibration: the detector's event for each of Fred's plans and how far each field is from his
export function calibrate(plan, events) {
  const obClose = plan.obOpen ? Date.parse(plan.obOpen) + H1 : null;
  const near = (a, b) => b == null || a == null ? null : Math.abs(a - b) <= TOL * b;
  const pool = events.filter(e => e.side === plan.side && e.ob);
  const ev = obClose ? pool.find(e => e.ob.t === obClose)
    : pool.filter(e => e.stop != null && near(e.stop, plan.sl)).sort((a, b) => Math.abs(a.entry - plan.entry) - Math.abs(b.entry - plan.entry))[0];
  if (!ev) return { ...plan, verdict: 'not found', candidates: pool.filter(e => e.knownAt >= Date.UTC(2026, 10, 20)).map(brief) };
  const fields = { obHi: [ev.ob.hi, plan.obHi], obLo: [ev.ob.lo, plan.obLo], entry: [ev.entry, plan.entry], sl: [ev.stop, plan.sl], tp: [ev.target, plan.tp] };
  const diff = Object.fromEntries(Object.entries(fields).filter(([, [, f]]) => f != null).map(([k, [m, f]]) => [k, { model: m == null ? null : +m.toFixed(4), fred: f, ok: near(m, f) }]));
  const bad = Object.entries(diff).filter(([, v]) => !v.ok).map(([k]) => k);
  return { ...plan, verdict: bad.length ? 'partially' : 'reproduced', differs: bad, diff, event: brief(ev) };
}
const brief = e => ({ side: e.side, status: e.status, bosClose: iso(e.knownAt), bos: e.bos && +e.bos.toFixed(4), obOpen: e.ob && iso(e.ob.t - H1),
  obHi: e.ob && +e.ob.hi.toFixed(4), obLo: e.ob && +e.ob.lo.toFixed(4), entry: e.entry, stop: e.stop, target: e.target, sweep: e.sweep });

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const env = process.env, T0 = Date.now(), fee = env.FOB_FEE ? +env.FOB_FEE : 0.0004, slip = env.FOB_SLIP ? +env.FOB_SLIP : 0.0005;
  const [info, tickers] = await Promise.all(['exchangeInfo', 'ticker/24hr'].map(p => fetch('https://fapi.asterdex.com/fapi/v1/' + p).then(r => r.json())));
  const specs = Object.fromEntries(info.symbols.filter(isStock).map(s => [s.symbol, specOf(s)]));
  const top = tickers.filter(t => specs[t.symbol]).sort((a, b) => +b.quoteVolume - +a.quoteVolume).slice(0, +env.FOB_TOP || 20).map(t => t.symbol);
  const list = env.FOB_SYMBOLS ? env.FOB_SYMBOLS.split(',').filter(Boolean) : [...new Set([...top, ...EXAMPLES])];
  const END = Math.floor(Date.now() / MIN) * MIN, FROM = Date.UTC(2025, 6, 1);
  const trades = Object.fromEntries(Object.keys(FOB_VARIANTS).map(k => [k, []]));
  const funnels = {}, cancels = {}, open = {}, perSymbol = {}, calibration = [];
  let first = Infinity;
  const add = (o, k, src) => { o[k] ??= {}; for (const [n, v] of Object.entries(src)) o[k][n] = (o[k][n] ?? 0) + v; };
  const queue = list.filter(s => specs[s] || console.error(`skip ${s}: not a trading Aster stock perp`));
  // two symbols at a time (1500-bar kline pages weigh 10 of Aster's 2,400 per minute); each symbol's bars are dropped once
  // its events and trades are kept; a symbol whose fetch fails is skipped and listed
  const failed = {};
  await Promise.all(Array.from({ length: 2 }, async () => {
    for (let s; (s = queue.shift());) {
      const t1 = Date.now(), bars = await loadBars(s, FROM, END, env.FOB_CACHE).catch(e => { failed[s] = e.message; console.error(`skip ${s}: ${e.message}`); return []; });
      if (bars.length < 10_000) { console.error(`skip ${s}: ${bars.length} bars`); continue; }
      first = Math.min(first, bars[0].t);
      const tick = specs[s].tickSize, px = median(bars.slice(-20_000).map(b => b.c)), slipTicks = Math.max(0, Math.round(px * slip / tick));
      const events = detect(bars, { tick });
      perSymbol[s] = { first: iso(bars[0].t), bars: bars.length, tick, slipTicks, bos: events.length, setups: events.filter(e => e.status === 'SETUP').length, totR: {} };
      for (const [k, v] of Object.entries(FOB_VARIANTS)) {
        const r = simulate(events, bars, { symbol: s, tick, fee, slipTicks, ...v });
        trades[k].push(...r.trades); add(funnels, k, r.funnel); add(cancels, k, r.cancels); add(open, k, { open: r.open, pending: r.pending });
        perSymbol[s].totR[k] = +r.trades.reduce((a, t) => a + t.R, 0).toFixed(2);
      }
      for (const p of FRED_PLANS) if (p.s === s) calibration.push(calibrate(p, events));
      console.error(`${s}: ${bars.length} bars from ${perSymbol[s].first.slice(0, 10)} · ${events.length} BOS · ${perSymbol[s].setups} setups · ${JSON.stringify(perSymbol[s].totR)} · ${((Date.now() - t1) / 1e3).toFixed(0)} s`);
    }
  }));
  const split = first + (END - first) / 2;
  const variants = Object.fromEntries(Object.entries(FOB_VARIANTS).map(([k, v]) => {
    const rep = report(trades[k], split);
    const topSymbols = Object.entries(rep.bySymbol).sort((a, b) => b[1].totR - a[1].totR).map(([s, x]) => ({ s, n: x.n, totR: x.totR }));
    return [k, { params: v, all: rep.all, halves: rep.halves, bySide: rep.bySide, exits: rep.exits, funnel: funnels[k], cancels: cancels[k], ...open[k],
      ambiguous: trades[k].filter(t => t.ambiguous).length, topSymbols: topSymbols.length > 8 ? [...topSymbols.slice(0, 5), ...topSymbols.slice(-3)] : topSymbols, trades: trades[k] }];
  }));
  const out = { study: 'FRED_1H_OB', source: 'mark', from: first, to: END, split, fee, slip, funding: 'not modelled', symbols: Object.keys(perSymbol), failed, perSymbol, variants, calibration, runS: Math.round((Date.now() - T0) / 1e3) };
  if (env.FOB_OUT) fs.writeFileSync(env.FOB_OUT, JSON.stringify(out, null, 1));
  const f = s => s?.n ? `n ${s.n} · win ${s.win}% · avg ${s.avgR}R · tot ${s.totR}R · PF ${s.pf} · maxDD ${s.maxDD}R` : 'n 0';
  const lines = [`Fred 1h OB study · mark bars · ${out.symbols.length} symbols · ${iso(first).slice(0, 10)} → ${iso(END).slice(0, 10)} · split ${iso(split).slice(0, 10)} · ${out.runS} s · funding not modelled`];
  for (const [k, v] of Object.entries(variants)) {
    lines.push(`[${k}] ${f(v.all)}`, `   halves: ${f(v.halves[0])} | ${f(v.halves[1])}`,
      `   sides: ${Object.entries(v.bySide).map(([s, x]) => `${s} n ${x.n} ${x.totR}R`).join(' · ')} · exits: ${Object.entries(v.exits).map(([s, x]) => `${s} ${x.n} (${x.totR}R)`).join(' · ')} · open ${v.open} · ambiguous fills ${v.ambiguous}`,
      `   funnel: ${Object.entries(v.funnel).map(([s, x]) => `${s} ${x}`).join(' → ')} · cancels: ${Object.entries(v.cancels).map(([s, x]) => `${s} ${x}`).join(' · ')}`,
      `   symbols: ${v.topSymbols.map(x => `${x.s} ${x.totR}R (n ${x.n})`).join(' · ')}`);
  }
  for (const c of calibration) lines.push(`calibration ${c.s} ${c.side}: ${c.verdict}${c.differs?.length ? ' (differs: ' + c.differs.map(k => `${k} model ${c.diff[k].model} vs Fred ${c.diff[k].fred}`).join(', ') + ')' : ''}${c.event ? ' · ' + JSON.stringify(c.event) : ''}`);
  console.log(lines.join('\n'));
}
