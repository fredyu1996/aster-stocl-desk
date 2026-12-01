// Fred's trade review (2026-11-30: 「點簡OB, FVG, 點放target 同SL」): features of his zone, SL and target on one closed plan
// or resolved Past setup, plus a few fixed Cantonese verdicts; drawStats aggregates them for the Digest. Pure, record only.
// No look-ahead: "what he saw" (zone pick, freshness, ATR, swings, fib, liquidity) uses marks with `at` <= fill time and
// 1m bars closed <= fill time; MAE / MFE / penetration / brokeClose use bars fill → exit; `hunted` uses exit → exit + 24 h.
import { tfMs } from './miss.mjs';
import { MIN } from './pmr.mjs';

const H = 60 * MIN;
const HUNT_MS = 24 * H; // stop-hunt window after the exit
const REVERSED_PCT = 80; // stopped after reaching this % of the target distance
const LIQ_ATR = 0.2; // target within this × ATR of a swing / liq mark = at liquidity
const round = (x, d) => x == null || !Number.isFinite(x) ? null : Math.round(x * 10 ** d) / 10 ** d;

// 1h bars (t = close time) from 1m bars closed <= at.
function hours(bars1m, at) {
  const m = new Map();
  for (const b of bars1m) {
    if (b.t > at) continue;
    const open = Math.floor((b.t - MIN) / H) * H, h = m.get(open);
    if (!h) m.set(open, { t: open + H, o: b.o, h: b.h, l: b.l, c: b.c, last: b.t });
    else { h.h = Math.max(h.h, b.h); h.l = Math.min(h.l, b.l); if (b.t > h.last) { h.c = b.c; h.last = b.t; } }
  }
  return [...m.values()].filter(h => h.t <= at).sort((a, b) => a.t - b.t);
}

// Mean true range of the last n 1h bars closed <= at (plain mean, not Wilder); null without bars.
export function atr1h(bars1m, at, n = 14) {
  const hs = hours(bars1m, at);
  const tr = hs.map((h, i) => i ? Math.max(h.h - h.l, Math.abs(h.h - hs[i - 1].c), Math.abs(h.l - hs[i - 1].c)) : h.h - h.l).slice(-n);
  return tr.length ? tr.reduce((s, x) => s + x, 0) / tr.length : null;
}

// 3-bar fractals on 1h bars closed <= at: a bar's high (low) beats both neighbours; the right neighbour closed <= at too.
function swings(bars1m, at) {
  const hs = hours(bars1m, at), highs = [], lows = [];
  for (let i = 1; i < hs.length - 1; i++) {
    if (hs[i].h > hs[i - 1].h && hs[i].h > hs[i + 1].h) highs.push(hs[i].h);
    if (hs[i].l < hs[i - 1].l && hs[i].l < hs[i + 1].l) lows.push(hs[i].l);
  }
  return { highs, lows };
}

const outcome = item => item.status === 'won' || item.status === 'lost' ? item.status
  : ({ target: 'won', stop: 'lost' })[item.miss?.hind?.result] ?? null;
const drawnBy = (marks, at) => (marks ?? []).filter(m => m && (m.at ?? -Infinity) <= at).sort((a, b) => (a.at ?? -Infinity) - (b.at ?? -Infinity));

export function reviewTrade(item, { bars1m = [] } = {}) {
  const result = outcome(item), hind = item.miss?.hind;
  const fillT = item.fillAt ?? hind?.fillAt ?? item.miss?.T, exitT = item.exitAt ?? hind?.exitAt;
  if (!result || fillT == null || exitT == null) throw new Error('not a closed trade');
  const d = item.direction, entry = item.entry, fill = item.fill ?? entry;
  const risk = item.riskUnit ?? Math.abs(entry - item.stop), tpDist = Math.abs(item.target - entry);
  const atr = atr1h(bars1m, fillT), perAtr = x => atr ? x / atr : null;
  const marks = drawnBy(item.marksAt, fillT), sw = swings(bars1m, fillT);
  const during = bars1m.filter(b => b.t >= fillT && b.t <= exitT); // includes the fill bar, like walkPlan's MAE / MFE
  const worst = during.length ? (d === 1 ? Math.min(...during.map(b => b.l)) : Math.max(...during.map(b => b.h))) : fill;
  const best = during.length ? (d === 1 ? Math.max(...during.map(b => b.h)) : Math.min(...during.map(b => b.l))) : fill;

  // Zone: same-direction OB / FVG holding the entry, latest drawn; else the latest one holding it.
  const holding = marks.filter(m => (m.type === 'ob' || m.type === 'fvg') && Number.isFinite(m.p2) && Math.min(m.p1, m.p2) <= entry && entry <= Math.max(m.p1, m.p2));
  const zm = holding.filter(m => m.dir === (d === 1 ? 'bull' : 'bear')).at(-1) ?? holding.at(-1);
  let zone = null;
  if (zm) {
    const lo = Math.min(zm.p1, zm.p2), hi = Math.max(zm.p1, zm.p2), w = hi - lo;
    const near = d === 1 ? hi : lo, far = d === 1 ? lo : hi;
    // Zone end = close of its last chart bar (a drag can go either way, so the later of t1 / t2).
    const end = Math.max(zm.t1, zm.t2 ?? zm.t1) + tfMs(zm.tf);
    const fib = marks.filter(m => m.type === 'fib' && Number.isFinite(m.p2) && m.p2 !== m.p1).at(-1);
    zone = {
      type: zm.type, tf: zm.tf, widthAtr: round(perAtr(w), 2),
      depthPct: round(w ? Math.abs(near - entry) / w * 100 : 0, 1),
      firstRetest: !bars1m.some(b => b.t - MIN >= end && b.t < fillT && b.l <= hi && b.h >= lo),
      fib: fib ? round((fib.p2 - entry) / (fib.p2 - fib.p1), 3) : null,
      maxPenPct: round(w ? Math.max(0, d * (near - worst)) / w * 100 : 0, 1),
      brokeClose: hours(bars1m, exitT).some(h => h.t > fillT && d * (far - h.c) > 0),
    };
  }

  // SL: nearest confirmed swing on the stop side; hunted = stopped, then the target touched within 24 h.
  const stopSide = d === 1 ? sw.lows.filter(p => p < entry) : sw.highs.filter(p => p > entry);
  const swing = stopSide.length ? (d === 1 ? Math.max(...stopSide) : Math.min(...stopSide)) : null;
  const hunt = result === 'lost' ? bars1m.find(b => b.t > exitT && b.t <= exitT + HUNT_MS && (d === 1 ? b.h >= item.target : b.l <= item.target)) : null;
  const sl = {
    atr: round(perAtr(Math.abs(entry - item.stop)), 2), pct: round(Math.abs(entry - item.stop) / entry * 100, 2),
    beyondSwing: swing == null ? null : d * (swing - item.stop) > 0 ? 'swing' : 'inside',
    maeR: item.mae ?? round(d * (worst - fill) / risk, 2), hunted: !!hunt, huntedAfterH: hunt ? round((hunt.t - exitT) / H, 1) : null,
  };

  // Target: at an opposing confirmed swing or one of his liq marks (± LIQ_ATR × ATR); MFE as % of the target distance.
  const tol = LIQ_ATR * (atr ?? 0), pools = [...(d === 1 ? sw.highs : sw.lows), ...marks.filter(m => m.type === 'liq').map(m => m.p1)];
  const mfePct = round(Math.abs(item.target - fill) ? d * (best - fill) / Math.abs(item.target - fill) * 100 : null, 1);
  const tp = {
    r: round(tpDist / Math.abs(entry - item.stop), 2), atr: round(perAtr(tpDist), 2),
    atLiquidity: pools.some(p => Math.abs(p - item.target) <= tol), mfePct,
    reachedThenReversed: result === 'lost' && mfePct >= REVERSED_PCT,
  };

  // Verdicts: fixed rules, first to last; each one line.
  const verdicts = [];
  if (!zone) verdicts.push('入場位唔喺你畫嘅 OB / FVG 入面');
  if (sl.hunted) verdicts.push(`SL ${sl.atr ?? '?'} ATR，打咗之後 ${sl.huntedAfterH} 粒鐘去到 Target → 俾人掃 stop，SL 可能太緊`);
  if (tp.reachedThenReversed) verdicts.push(`去到 Target 嘅 ${Math.round(mfePct)}% 先折返 → Target 可能太遠`);
  if (zone?.brokeClose && result === 'lost') verdicts.push('1h 收穿你個 zone → zone 失效，stop 合理');
  if (result === 'lost' && sl.beyondSwing === 'inside' && !zone?.brokeClose) verdicts.push('SL 冇放過最近嘅 1h swing → 可以考慮放喺 swing 外面');
  if (zone && !zone.firstRetest) verdicts.push(result === 'won' ? '唔係第一次回踩都贏' : '唔係第一次回踩，zone 已經俾人試過 → 揀新鮮啲嘅 zone');
  return { zone, sl, tp, verdicts };
}

// Aggregates over items with a good review (no review / review.error ignored). Rates are fractions of the losers
// (only a stopped trade can be hunted or reverse); winRate per zone type / tf over items with a zone.
export function drawStats(items = []) {
  const rows = items.filter(i => i?.review && !i.review.error && outcome(i)).map(i => ({ won: outcome(i) === 'won', r: i.review }));
  const avg = xs => { const v = xs.filter(Number.isFinite); return v.length ? round(v.reduce((s, x) => s + x, 0) / v.length, 3) : null; };
  const side = list => ({ n: list.length, slAtr: avg(list.map(x => x.r.sl?.atr)), tpR: avg(list.map(x => x.r.tp?.r)),
    zoneWidthAtr: avg(list.map(x => x.r.zone?.widthAtr)), depthPct: avg(list.map(x => x.r.zone?.depthPct)) });
  const lost = rows.filter(x => !x.won), rate = k => lost.length ? round(k / lost.length, 3) : null;
  const group = key => {
    const out = {};
    for (const x of rows.filter(x => x.r.zone)) (out[key(x.r.zone)] ??= []).push(x);
    return Object.fromEntries(Object.entries(out).map(([k, l]) => [k, { n: l.length, winRate: round(l.filter(x => x.won).length / l.length, 3) }]));
  };
  return {
    n: rows.length, byOutcome: { won: side(rows.filter(x => x.won)), lost: side(lost) },
    huntedRate: rate(lost.filter(x => x.r.sl?.hunted).length), reversedRate: rate(lost.filter(x => x.r.tp?.reachedThenReversed).length),
    byZone: { OB: { n: 0, winRate: null }, FVG: { n: 0, winRate: null }, ...group(z => z.type.toUpperCase()) }, byTf: group(z => z.tf),
  };
}
