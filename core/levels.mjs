// 15m / 1h / 4h High / Low (Fred, 2026-12-03: 「每個chart 都可以自動show 15m High/Low, 1h High/Low, 4H high/ low. 咁就可以比
// agents 做個參考個SL, TP 應該係邊」). Definition (controller call): the high and low of the PREVIOUS completed candle on each
// timeframe relative to `at` (live charts: now; history / setups: the setup's start), UTC-aligned like Aster's klines.
// Record and display only: never gates, sizes or changes a trader.
import { MIN } from './pmr.mjs';

const H = 60 * MIN;
export const HTF = { m15: 15 * MIN, h1: H, h4: 4 * H };
export const HTF_LABEL = { m15: '15m', h1: '1h', h4: '4h' };
const SPAN = { '1m': MIN, '5m': 5 * MIN, '15m': 15 * MIN, '1h': H, '4h': 4 * H };

// htfLevels(bars1m, at): core 1m bars (t = close time). htfLevels({ '15m': [...], '1h': [...] }, at): chart klines by interval
// (t = open time); each timeframe is built from the coarsest given interval that divides it. → { m15: { h, l, t } | null, h1, h4 }
// with t = the candle's open time. Only candles that closed <= at count (no look-ahead); a candle older than the first bar
// given (partly covered) is null rather than a wrong high / low.
export function htfLevels(input, at) {
  const src = Array.isArray(input) ? [[MIN, input, b => b.t - MIN]]
    : Object.entries(input ?? {}).filter(([k, v]) => SPAN[k] && Array.isArray(v)).map(([k, v]) => [SPAN[k], v, b => b.t]);
  const out = {};
  for (const [key, S] of Object.entries(HTF)) {
    const [, bars, openOf] = src.filter(([s]) => s <= S && S % s === 0).sort((a, b) => b[0] - a[0])[0] ?? [];
    let best = null, first = Infinity;
    for (const b of bars ?? []) {
      const o = openOf(b);
      if (!Number.isFinite(o) || !(b.h >= b.l)) continue;
      first = Math.min(first, o);
      const c = Math.floor(o / S) * S;
      if (c + S > at) continue;
      if (!best || c > best.t) best = { h: b.h, l: b.l, t: c };
      else if (c === best.t) { best.h = Math.max(best.h, b.h); best.l = Math.min(best.l, b.l); }
    }
    out[key] = best && best.t >= first ? best : null;
  }
  return out;
}

// Flat list of the six levels: [{ key: 'h1L', tf: '1h', side: 'L', price, label: '1h Low' }].
export function levelList(levels) {
  return Object.keys(HTF).flatMap(k => levels?.[k] ? [['H', levels[k].h], ['L', levels[k].l]]
    .map(([side, price]) => ({ key: `${k}${side}`, tf: HTF_LABEL[k], side, price, label: `${HTF_LABEL[k]} ${side === 'H' ? 'High' : 'Low'}` })) : [])
    .filter(x => Number.isFinite(x.price));
}

const round = (x, d) => x == null || !Number.isFinite(x) ? null : Math.round(x * 10 ** d) / 10 ** d;
const IN_ATR = 0.5; // SL at most this × ATR inside a level = a note (the level's liquidity sits just past the stop)

// Where Fred's / a trader's SL and TP sit against those levels (record only). slVsLevels = the level the SL sits beyond that is
// closest to the SL (between the SL and the entry), distance in ATR; tpVsLevels = the level nearest the TP, `atr` signed
// (> 0 = the level lies beyond the TP); note = one Cantonese line when the SL sits ≤ 0.5 ATR inside a level.
export function levelsVs({ direction: d, entry, stop, target }, levels, atr) {
  const L = levelList(levels), inAtr = x => atr ? round(x / atr, 2) : null, pick = x => x && { key: x.key, label: x.label, price: x.price };
  const beyond = L.filter(x => d * (x.price - stop) >= 0 && d * (entry - x.price) > 0).sort((a, b) => d * (a.price - b.price))[0];
  const near = [...L].sort((a, b) => Math.abs(a.price - target) - Math.abs(b.price - target))[0];
  const inside = atr ? L.filter(x => d * (stop - x.price) > 0 && d * (stop - x.price) <= IN_ATR * atr).sort((a, b) => d * (b.price - a.price))[0] : null;
  return {
    slVsLevels: beyond ? { ...pick(beyond), atr: inAtr(Math.abs(beyond.price - stop)) } : null,
    tpVsLevels: near ? { ...pick(near), atr: inAtr(d * (near.price - target)) } : null,
    note: inside ? `SL 喺 ${inside.label} 入面 ${inAtr(Math.abs(stop - inside.price))} ATR` : null,
  };
}
