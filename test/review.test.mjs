import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_CFG } from '../core/desk.mjs';
import { MIN } from '../core/pmr.mjs';
import { atr1h, drawStats, reviewTrade } from '../core/review.mjs';

const H = 60 * MIN, cfg = DEFAULT_CFG;
const T0 = Date.parse('2026-11-23T15:00:00Z'); // the fill minute opens here
// 1m bar, t = close time
const bar = (open, l, h, c = (l + h) / 2) => ({ t: open + MIN, o: (l + h) / 2, h, l, c, v: 10, q: 1000, tb: 500 });
// minutes from T0 − 2 d to T0 + 2 d at 100.5–101 (1h true range 0.5 → ATR 0.5), overrides by open time
function series(over = {}) {
  const out = [];
  for (let t = T0 - 48 * H; t < T0 + 48 * H; t += MIN) out.push(over[t] ? bar(t, ...over[t]) : bar(t, 100.5, 101));
  return out;
}
const hour = (over, open, l, h, c) => { for (let i = 0; i < 60; i++) over[open + i * MIN] = [l, h, c]; return over; };
// Fred's long: fill bar at T0 (low 99.9), stopped on the T0 + 2 h minute (low 98.9).
const base = () => ({ [T0]: [99.9, 100.6], [T0 + 2 * H]: [98.9, 100.6] });
const OB = { type: 'ob', dir: 'bull', t1: T0 - 10 * H, t2: T0 - 9 * H, p1: 100.2, p2: 99.5, tf: '1h', id: 'z1', at: T0 - 8 * H };
const plan = (over = {}) => ({ symbol: 'NVDAUSDT', direction: 1, entry: 100, stop: 99, target: 102, fill: 100, fillAt: T0 + MIN,
  exit: 98.95, exitAt: T0 + 2 * H + MIN, status: 'lost', r: -1.05, mae: -1.1, mfe: 1, riskUnit: 1.05, marksAt: [OB], ...over });
const review = (item, over = base()) => reviewTrade(item, { bars1m: series(over), cfg });

test('atr1h: mean true range of the last 14 closed 1h bars', () => {
  assert.equal(atr1h(series(), T0), 0.5);
  // one wide hour among the last 14: (13 × 0.5 + 2) / 14; the hour still forming at `at` does not count
  const bars = series(hour(hour({}, T0 - 3 * H, 99, 101, 100.75), T0, 90, 110, 100));
  assert.ok(Math.abs(atr1h(bars, T0 + 30 * MIN) - 8.5 / 14) < 1e-9);
  assert.equal(atr1h([], T0), null);
});

test('zone: the OB holding the entry, width in ATR, depth from the near edge', () => {
  const { zone, sl, tp } = review(plan());
  assert.equal(zone.type, 'ob');
  assert.equal(zone.tf, '1h');
  assert.equal(zone.widthAtr, 1.4);
  assert.equal(zone.depthPct, 28.6); // (100.2 − 100) / 0.7
  assert.equal(zone.fib, null);
  assert.deepEqual([sl.atr, sl.pct, tp.r, tp.atr], [2, 1, 2, 4]);
  // a short into a bear FVG 99.8–100.5: near edge = the bottom
  const fvg = { type: 'fvg', dir: 'bear', t1: T0 - 10 * H, p1: 99.8, p2: 100.5, tf: '15m', id: 'z2', at: T0 - 8 * H };
  const s = review(plan({ direction: -1, stop: 101, target: 98, marksAt: [fvg], status: 'won' }), {});
  assert.equal(s.zone.type, 'fvg');
  assert.equal(s.zone.depthPct, 28.6); // (100 − 99.8) / 0.7
});

test('zone: same-direction zone preferred; zones not holding the entry or drawn after the fill are ignored', () => {
  const bear = { ...OB, type: 'fvg', dir: 'bear', id: 'z3', at: T0 - 2 * H };
  assert.equal(review(plan({ marksAt: [OB, bear] })).zone.type, 'ob');
  assert.equal(review(plan({ marksAt: [bear] })).zone.type, 'fvg'); // no bull zone: the latest holding one
  const above = { ...OB, p1: 100.6, p2: 100.3 };
  const later = { ...OB, at: T0 + 30 * MIN };
  const r = review(plan({ marksAt: [above, later] }));
  assert.equal(r.zone, null);
  assert.ok(r.verdicts.includes('入場位唔喺你畫嘅 OB / FVG 入面'));
  assert.equal(review(plan({ marksAt: [{ ...OB, at: undefined }] })).zone.type, 'ob'); // no `at` = drawn before
  // an auto-detected FVG never counts (invariant 7)
  const auto = review(plan({ marksAt: [{ ...OB, type: 'fvg', auto: true }] }));
  assert.equal(auto.zone, null);
});

test('zone: a Past setup judges marks by chart time, not draw time', () => {
  const past = ob => ({ id: 'past-e1', kind: 'past', symbol: 'NVDAUSDT', direction: 1, entry: 100, stop: 99, target: 102, t1: T0, tf: '1h',
    riskUnit: 1.05, marksAt: [ob], miss: { T: T0, hind: { result: 'stop', r: -1.05, exitAt: T0 + 2 * H + MIN, filled: true, fillAt: T0 + MIN } } });
  assert.equal(review(past({ ...OB, at: T0 + 48 * H })).zone.type, 'ob'); // drawn after T, chart bars before
  assert.equal(review(past({ ...OB, t1: T0 + H, t2: T0 + 2 * H, at: T0 + 48 * H })).zone, null); // its bars are after T
});

test('zone: no marks snapshot = unknown, left out of zone stats', () => {
  const r = review(plan({ marksAt: undefined }));
  assert.equal(r.zone, 'unknown');
  assert.ok(r.verdicts.includes('冇記錄你嘅標記'));
  assert.ok(!r.verdicts.includes('入場位唔喺你畫嘅 OB / FVG 入面'));
  const st = drawStats([{ status: 'lost', review: r }]);
  assert.deepEqual([st.n, st.byOutcome.lost.slAtr, st.byOutcome.lost.zoneWidthAtr, st.byTf], [1, 2, null, {}]);
  assert.equal(st.byZone.OB.n + st.byZone.FVG.n, 0);
});

test('zone: firstRetest', () => {
  assert.equal(review(plan()).zone.firstRetest, true);
  // touches inside the origin candle, or after it before price left the zone, do not count
  assert.equal(review(plan(), { ...base(), [T0 - 10 * H + 5 * MIN]: [99.6, 100.6], [T0 - 9 * H]: [99.6, 100.6] }).zone.firstRetest, true);
  // a box dragged past the fill: its right edge is ignored
  const long = { ...OB, t2: T0 + 5 * H };
  assert.equal(review(plan({ marksAt: [long] })).zone.firstRetest, true);
  assert.equal(review(plan({ marksAt: [long] }), { ...base(), [T0 - 5 * H]: [100.1, 100.6] }).zone.firstRetest, false);
  // a touch between the zone's end and the fill does
  const won = review(plan({ status: 'won', exitAt: T0 + 2 * H + MIN }), { [T0]: [99.9, 100.6], [T0 - 5 * H]: [100.1, 100.6], [T0 + 2 * H]: [100.5, 102.1] });
  assert.equal(won.zone.firstRetest, false);
  assert.ok(won.verdicts.includes('唔係第一次回踩都贏'));
});

test('zone: fib retracement of the entry from the latest fib drawn before the fill', () => {
  const fib = { type: 'fib', p1: 98, p2: 102, t1: T0 - 20 * H, t2: T0 - 12 * H, tf: '1h', id: 'f1', at: T0 - 7 * H };
  const after = { ...fib, p1: 96, id: 'f2', at: T0 + H };
  assert.equal(review(plan({ marksAt: [OB, fib, after] })).zone.fib, 0.5); // (102 − 100) / (102 − 98)
});

test('zone: maxPenPct and brokeClose (a 1h close beyond the far edge between fill and exit)', () => {
  const won = { status: 'won', exitAt: T0 + 3 * H + MIN };
  const over = hour({ [T0]: [99.9, 100.6], [T0 + 3 * H]: [100.5, 102.1] }, T0 + H, 99.2, 99.45, 99.3);
  const r = review(plan(won), over);
  assert.equal(r.zone.maxPenPct, 142.9); // (100.2 − 99.2) / 0.7
  assert.equal(r.zone.brokeClose, true);
  // the same close after the exit does not count
  const late = review(plan({ ...won, exitAt: T0 + 30 * MIN + MIN }), { ...over, [T0 + 30 * MIN]: [100.5, 102.1] });
  assert.equal(late.zone.brokeClose, false);
  assert.equal(late.zone.maxPenPct, 42.9); // fill bar low 99.9
  // a loser with a broken zone
  const lost = review(plan({ exitAt: T0 + 2 * H + 30 * MIN + MIN }), hour({ [T0]: [99.9, 100.6], [T0 + 2 * H + 30 * MIN]: [98.9, 99.4] }, T0 + H, 99.2, 99.45, 99.3));
  assert.ok(lost.verdicts.includes('1h 收穿你個 zone → zone 失效，stop 合理'));
});

test('sl: beyondSwing from confirmed 1h swing lows', () => {
  assert.equal(review(plan()).sl.beyondSwing, null); // flat hours: no fractal
  assert.equal(review(plan(), { ...base(), [T0 - 5 * H + 10 * MIN]: [99.3, 101] }).sl.beyondSwing, 'swing');
  assert.equal(review(plan(), { ...base(), [T0 - 5 * H + 10 * MIN]: [98.5, 101] }).sl.beyondSwing, 'inside');
  // the last closed hour before the fill has no closed right neighbour yet
  assert.equal(review(plan(), { ...base(), [T0 - H + 10 * MIN]: [99.3, 101] }).sl.beyondSwing, null);
  assert.equal(review(plan()).sl.maeR, -1.1);
});

test('sl: hunted = stopped, then the target within 24 h', () => {
  const h = review(plan(), { ...base(), [T0 + 5 * H]: [100.5, 102.1] });
  assert.equal(h.sl.hunted, true);
  assert.equal(h.sl.huntedAfterH, 3);
  assert.ok(h.verdicts.some(v => v.startsWith('SL 2 ATR，打咗之後 3 粒鐘去到 Target') && v.includes('俾人掃 stop')));
  const late = review(plan(), { ...base(), [T0 + 27 * H]: [100.5, 102.1] });
  assert.deepEqual([late.sl.hunted, late.sl.huntedAfterH], [false, null]);
});

test('tp: atLiquidity via a confirmed swing high or a liq mark drawn before the fill', () => {
  assert.equal(review(plan()).tp.atLiquidity, false);
  assert.equal(review(plan(), { ...base(), [T0 - 5 * H + 10 * MIN]: [100.5, 102.05] }).tp.atLiquidity, true);
  const liq = { type: 'liq', t1: T0 - 6 * H, p1: 102.08, side: 'BSL', tf: '1h', id: 'l1', at: T0 - 4 * H };
  assert.equal(review(plan({ marksAt: [OB, liq] })).tp.atLiquidity, true);
  assert.equal(review(plan({ marksAt: [OB, { ...liq, at: T0 + H }] })).tp.atLiquidity, false);
});

test('tp: mfePct and reachedThenReversed', () => {
  assert.equal(review(plan({ mfe: undefined })).tp.mfePct, 50); // from the bars: high 101 of a 2-point target distance
  const r = review(plan({ mfe: undefined }), { ...base(), [T0 + H]: [100.5, 101.7] });
  assert.equal(r.tp.mfePct, 85);
  assert.equal(r.tp.reachedThenReversed, true);
  assert.ok(r.verdicts.includes('去到 Target 嘅 85% 先折返 → Target 可能太遠'));
  // the plan's own MFE wins over the bars: 1.6R × 1.05 = 1.68 of 2
  assert.equal(review(plan({ mfe: 1.6 })).tp.mfePct, 84);
});

test('no look-ahead: what he saw does not change when bars after the fill change', () => {
  const a = series(base());
  const over = base();
  for (let t = T0 + MIN; t < T0 + 30 * H; t += MIN) over[t] = [100.4, 101.3];
  over[T0 + 2 * H] = [98.9, 100.6];
  over[T0 + 3 * H] = [99.3, 102.05]; // a swing low and a swing high after the fill
  const b = series(over);
  assert.equal(atr1h(a, T0 + MIN), atr1h(b, T0 + MIN));
  const [ra, rb] = [a, b].map(bars1m => reviewTrade(plan({ mfe: undefined }), { bars1m, cfg }));
  for (const f of ['widthAtr', 'depthPct', 'firstRetest']) assert.equal(ra.zone[f], rb.zone[f], f);
  for (const f of ['atr', 'pct', 'beyondSwing']) assert.equal(ra.sl[f], rb.sl[f], f);
  for (const f of ['atr', 'atLiquidity']) assert.equal(ra.tp[f], rb.tp[f], f);
  assert.notEqual(ra.tp.mfePct, rb.tp.mfePct); // after-fill fields do see them
});

test('a resolved Past setup: fill time from hind.fillAt, MAE from the bars', () => {
  const past = { id: 'past-e1', kind: 'past', symbol: 'NVDAUSDT', direction: 1, entry: 100, stop: 99, target: 102, t1: T0, tf: '1h',
    riskUnit: 1.05, marksAt: [OB], miss: { T: T0, hind: { result: 'stop', r: -1.05, exitAt: T0 + 2 * H + MIN, filled: true, fillAt: T0 + MIN } } };
  const r = review(past);
  assert.equal(r.zone.type, 'ob');
  assert.equal(r.sl.maeR, -1.05); // (98.9 − 100) / 1.05, 2 decimals
  assert.equal(r.tp.mfePct, 50);
});

test('drawStats: aggregates reviewed items by outcome, zone type and tf', () => {
  const rv = (zone, slAtr, hunted, tpR, rev) => ({ zone, sl: { atr: slAtr, hunted }, tp: { r: tpR, reachedThenReversed: rev }, verdicts: [] });
  const items = [
    { status: 'won', review: rv({ type: 'ob', tf: '1h', widthAtr: 1, depthPct: 20 }, 1, false, 2, false) },
    { status: 'lost', review: rv({ type: 'fvg', tf: '15m', widthAtr: 2, depthPct: 60 }, 0.5, true, 3, false) },
    { kind: 'past', miss: { hind: { result: 'stop' } }, review: rv(null, 0.7, false, 2, true) },
    { status: 'won' },
    { status: 'lost', review: { at: 1, error: 'no bars' } },
  ];
  assert.deepEqual(drawStats(items), {
    n: 3,
    byOutcome: { won: { n: 1, slAtr: 1, tpR: 2, zoneWidthAtr: 1, depthPct: 20 }, lost: { n: 2, slAtr: 0.6, tpR: 2.5, zoneWidthAtr: 2, depthPct: 60 } },
    huntedRate: 0.5, reversedRate: 0.5,
    byZone: { OB: { n: 1, winRate: 1 }, FVG: { n: 1, winRate: 0 } },
    byTf: { '1h': { n: 1, winRate: 1 }, '15m': { n: 1, winRate: 0 } },
  });
  assert.equal(drawStats([]).n, 0);
});
