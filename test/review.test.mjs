import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_CFG } from '../core/desk.mjs';
import { MIN } from '../core/pmr.mjs';
import { analyzeTrade, applyReview, atr1h, drawStats, pickReview, reviewTrade } from '../core/review.mjs';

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
  assert.deepEqual([st.n, st.coming.byOutcome.lost.slAtr, st.coming.byOutcome.lost.zoneWidthAtr, st.coming.byTf], [1, 2, null, {}]);
  assert.equal(st.coming.byZone.OB.n + st.coming.byZone.FVG.n, 0);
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
  // the fill's own approach: minutes walking into the zone before the fill bar are not an earlier retest
  const walk = { ...base(), [T0 - 3 * MIN]: [100.25, 100.6], [T0 - 2 * MIN]: [100.15, 100.4], [T0 - MIN]: [100.05, 100.3] };
  assert.equal(review(plan(), walk).zone.firstRetest, true);
  // a genuine earlier touch that left the zone again (above) before that approach is
  assert.equal(review(plan(), { ...walk, [T0 - 3 * H]: [100.1, 100.6] }).zone.firstRetest, false);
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
  assert.equal(h.sl.pastStopAtr, 0.2); // the stop bar's low 98.9: 0.1 beyond the stop / ATR 0.5
  const late = review(plan(), { ...base(), [T0 + 27 * H]: [100.5, 102.1] });
  assert.deepEqual([late.sl.hunted, late.sl.huntedAfterH, late.sl.pastStopAtr], [false, null, null]);
  // hunted after a run 6 ATR past the stop: a wider SL would not have survived → neutral line, not 「SL 太緊」
  const deep = review(plan(), { ...base(), [T0 + 3 * H]: [96, 100.6], [T0 + 5 * H]: [100.5, 102.1] });
  assert.deepEqual([deep.sl.hunted, deep.sl.pastStopAtr], [true, 6]);
  assert.ok(!deep.verdicts.some(v => v.includes('俾人掃 stop')));
  assert.ok(deep.verdicts.includes('打咗 SL 之後 3 粒鐘去到 Target，但中間行過 SL 6 ATR → 唔係 SL 太緊，係方向 / timing'));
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

test('drawStats: Coming and Past apart, by outcome, zone type and tf; huntedRate counts only a tight SL', () => {
  const rv = (zone, slAtr, hunted, tpR, rev, pastStopAtr = hunted ? 0.5 : null) =>
    ({ zone, sl: { atr: slAtr, hunted, pastStopAtr }, tp: { r: tpR, reachedThenReversed: rev }, verdicts: [] });
  const pastItem = (result, review) => ({ kind: 'past', miss: { hind: { result } }, review });
  const items = [
    { status: 'won', review: rv({ type: 'ob', tf: '1h', widthAtr: 1, depthPct: 20 }, 1, false, 2, false) },
    { status: 'lost', review: rv({ type: 'fvg', tf: '15m', widthAtr: 2, depthPct: 60 }, 0.5, true, 3, false) },
    { status: 'lost', review: rv({ type: 'ob', tf: '15m', widthAtr: 1, depthPct: 40 }, 1.5, true, 1, false, 3) }, // hunted after a deep run
    pastItem('stop', rv(null, 0.7, false, 2, true)),
    pastItem('target', rv({ type: 'ob', tf: '1h', widthAtr: 1, depthPct: 50 }, 1.2, false, 2, false)),
    { status: 'won' },
    { status: 'lost', review: { at: 1, error: 'no bars' } },
    { status: 'lost', review: { ...rv(null, 0.4, false, 2, false), partial: true } }, // not final yet: left out
  ];
  assert.deepEqual(drawStats(items), {
    n: 5,
    coming: {
      n: 3,
      byOutcome: { won: { n: 1, slAtr: 1, tpR: 2, zoneWidthAtr: 1, depthPct: 20 }, lost: { n: 2, slAtr: 1, tpR: 2, zoneWidthAtr: 1.5, depthPct: 50 } },
      huntedRate: 0.5, reversedRate: 0,
      byZone: { OB: { n: 2, winRate: 0.5 }, FVG: { n: 1, winRate: 0 } },
      byTf: { '1h': { n: 1, winRate: 1 }, '15m': { n: 2, winRate: 0 } },
    },
    past: {
      n: 2,
      byOutcome: { won: { n: 1, slAtr: 1.2, tpR: 2, zoneWidthAtr: 1, depthPct: 50 }, lost: { n: 1, slAtr: 0.7, tpR: 2, zoneWidthAtr: null, depthPct: null } },
      huntedRate: 0, reversedRate: 1,
      byZone: { OB: { n: 1, winRate: 1 }, FVG: { n: 0, winRate: null } },
      byTf: { '1h': { n: 1, winRate: 1 } },
    },
  });
  const none = drawStats([]);
  assert.deepEqual([none.n, none.coming.n, none.past.n, none.coming.huntedRate], [0, 0, 0, null]);
});

// ---- Task 3: one review per cycle, own fetch, errors stored ----
const DAY = 24 * H;
const closed = (id, exitAt, over = {}) => plan({ id, exitAt, fillAt: exitAt - 2 * H, marksAt: [], ...over });
const pastOf = (id, exitAt, result = 'stop', over = {}) => ({ id, kind: 'past', symbol: 'NVDAUSDT', direction: 1, entry: 100, stop: 99, target: 102,
  t1: exitAt - 3 * H, tf: '1h', marksAt: [], miss: { at: 1, T: exitAt - 2 * H, hind: { result, fillAt: exitAt - 2 * H, exitAt } }, ...over });

test('pickReview: oldest closed item by exit, right after the exit; a partial review again on a later run; open / pending never', () => {
  const st = { fred: { plans: [closed('p2', T0 + H), closed('open', T0 - 5 * H, { status: 'filled' }), closed('pend', T0 - 5 * H, { status: 'pending', exitAt: null })],
    past: [pastOf('x1', T0), pastOf('xo', T0 - 9 * H, 'open')] } };
  assert.equal(pickReview(st, T0 - 1), null, 'not before its exit');
  assert.equal(pickReview(st, T0).id, 'x1', 'no 24 h wait');
  assert.equal(pickReview(st, T0 + H).id, 'x1', 'oldest exit first, plans and Past setups together');
  st.fred.past[0].review = { at: T0 + H, zone: null, partial: true };
  assert.equal(pickReview(st, T0 + H).id, 'p2', 'new items first');
  st.fred.plans[0].review = { at: T0 + H, zone: null, partial: true };
  assert.equal(pickReview(st, T0 + H), null, 'a partial reviewed in this run is not re-picked in it');
  assert.equal(pickReview(st, T0 + 2 * H).id, 'x1', 'a partial is re-run on a later run');
  applyReview(st, 'x1', { at: T0 + 2 * H, error: 'HTTP 429' });
  assert.equal(st.fred.past[0].review.partial, true, 'an error never replaces a partial review');
  assert.equal(pickReview(st, T0 + 2 * H).id, 'p2', 'a failed refresh is not picked again in the same run');
  st.fred.plans[0].review = { at: T0 + 2 * DAY, zone: null, partial: false };
  st.fred.past[0].review = { at: T0 + 2 * DAY, zone: null, partial: false };
  assert.equal(pickReview(st, T0 + 9 * DAY), null, 'a final review is final');
  assert.equal(pickReview({}, T0), null);
});

test('pickReview: a failed review is retried after 30 min, after new items; a failed retry waits again', () => {
  const now = T0 + 2 * DAY, st = { fred: { plans: [closed('bad', T0, { review: { at: now, error: 'HTTP 429' } }), closed('new', T0 + H)], past: [] } };
  assert.equal(pickReview(st, now).id, 'new');
  st.fred.plans[1].review = { at: now, zone: null };
  assert.equal(pickReview(st, now + 30 * MIN - 1), null);
  assert.equal(pickReview(st, now + 30 * MIN).id, 'bad');
  applyReview(st, 'bad', { at: now + 30 * MIN, error: 'HTTP 429' });
  assert.equal(pickReview(st, now + 59 * MIN), null, 'backs off 30 min from the failed re-run');
  assert.equal(pickReview(st, now + 60 * MIN).id, 'bad');
});

test('applyReview: plans or past by id; an error never replaces a good review', () => {
  const st = { fred: { plans: [closed('p', T0)], past: [pastOf('x', T0)] } };
  assert.equal(applyReview(st, 'x', { at: 1, zone: null }), true);
  assert.deepEqual(st.fred.past[0].review, { at: 1, zone: null });
  assert.equal(applyReview(st, 'p', { at: 2, error: 'no bars' }), true);
  assert.deepEqual(st.fred.plans[0].review, { at: 2, error: 'no bars' });
  applyReview(st, 'x', { at: 3, error: 'HTTP 429' }); // browser 429 after the cloud succeeded
  assert.deepEqual(st.fred.past[0].review, { at: 1, zone: null, refreshFailedAt: 3 });
  applyReview(st, 'p', { at: 4, zone: null });
  assert.deepEqual(st.fred.plans[0].review, { at: 4, zone: null });
  assert.equal(applyReview(st, 'gone', { at: 5 }), false);
  assert.equal(applyReview({}, 'p', { at: 5 }), false);
});

// Binance-style 1m kline rows from startTime (1500 per page), recording each request.
const klines = reqs => async (path, { startTime }) => {
  reqs.push({ path, startTime });
  return Array.from({ length: 1500 }, (_, i) => { const o = startTime + i * MIN; return [o, 100.5, 101, 100.5, 100.8, 10, o + MIN - 1, 1000, 5, 5, 500, 0]; });
};
const stOf = (cfgOver = {}) => ({ cfg: { ...DEFAULT_CFG, ...cfgOver }, fred: { plans: [], past: [] } });

test('analyzeTrade: fetches [fill − 4 d, min(exit + 24 h, now)] of the PMR source, in sequential chunks', async () => {
  const reqs = [], item = closed('p', T0 + 10 * DAY, { fillAt: T0 }); // a 10-day hold: more than one fetchBars window
  const r = await analyzeTrade(stOf({ pmrSource: 'mark' }), item, { now: T0 + 30 * DAY, get: klines(reqs) });
  assert.ok(!r.error, r.error);
  assert.equal(r.at, T0 + 30 * DAY);
  assert.ok(r.sl && r.tp && Array.isArray(r.verdicts));
  assert.equal(r.partial, false, 'exit + 24 h has passed');
  assert.ok(reqs.every(q => q.path.includes('markPrice')), 'cfg.pmrSource');
  const starts = reqs.map(q => q.startTime);
  assert.equal(Math.min(...starts), T0 - 4 * DAY - MIN, 'starts 4 d before the fill');
  assert.ok(Math.max(...starts) < T0 + 11 * DAY && Math.max(...starts) > T0 + 9 * DAY, 'reaches exit + 24 h');
  assert.deepEqual(starts, [...starts].sort((a, b) => a - b), 'one request after another, in time order');
  // capped at now
  const reqs2 = [];
  assert.equal((await analyzeTrade(stOf(), closed('p', T0, { fillAt: T0 - H }), { now: T0 + 2 * H, get: klines(reqs2) })).partial, true, 'inside the 24 h window');
  assert.ok(reqs2.every(q => q.startTime < T0 + 2 * H));
});

test('analyzeTrade: a Past setup uses hind.fillAt / exitAt', async () => {
  const reqs = [], r = await analyzeTrade(stOf(), pastOf('x', T0 + 2 * H), { now: T0 + 5 * DAY, get: klines(reqs) });
  assert.ok(!r.error, r.error);
  assert.equal(Math.min(...reqs.map(q => q.startTime)), T0 - 4 * DAY - MIN);
});

test('analyzeTrade never rejects: empty → no bars, 429 → error, a reviewTrade throw → error', async () => {
  const item = closed('p', T0 + 2 * H, { fillAt: T0 }), now = T0 + 5 * DAY;
  assert.deepEqual(await analyzeTrade(stOf(), item, { now, get: async () => [] }), { at: now, error: 'no bars' });
  const get429 = async () => { throw Object.assign(new Error('HTTP 429'), { status: 429 }); };
  assert.deepEqual(await analyzeTrade(stOf(), item, { now, get: get429 }), { at: now, error: 'HTTP 429' });
  assert.deepEqual(await analyzeTrade(stOf(), { ...item, status: 'filled' }, { now, get: klines([]) }), { at: now, error: 'not a closed trade' });
  assert.deepEqual(await analyzeTrade(stOf(), { ...item, fillAt: null }, { now, get: klines([]) }), { at: now, error: 'not a closed trade' });
});

// Manual close (Fred, 2026-12-01): outcome from the sign of r; hunted / reversed only after a stop exit.
const manual = (over = {}) => plan({ status: 'closed', reason: 'manual', exit: 99.5, r: -0.52, mfe: undefined, ...over });
test('a manual close: outcome by r, no hunted / reversed, the manual verdict', () => {
  const over = { ...base(), [T0 + H]: [100.5, 101.7], [T0 + 5 * H]: [100.5, 102.1] }; // 85 % of the way, then target touched after the exit
  const r = review(manual(), over);
  assert.deepEqual([r.sl.hunted, r.sl.huntedAfterH, r.sl.pastStopAtr, r.tp.reachedThenReversed], [false, null, null, false]);
  assert.ok(r.verdicts.includes('你手動平倉：R -0.52，MFE 去到 Target 嘅 85%'), r.verdicts.join(' | '));
  assert.ok(!r.verdicts.some(v => v.includes('stop') || v.includes('折返')), r.verdicts.join(' | '));
  const w = review(manual({ exit: 101.5, r: 1.38 }), over);
  assert.ok(w.verdicts.includes('你手動平倉：R 1.38，MFE 去到 Target 嘅 85%'));
  const S = drawStats([{ ...manual(), review: r }, { ...manual({ r: 1.38 }), review: w }]);
  assert.deepEqual([S.coming.byOutcome.won.n, S.coming.byOutcome.lost.n], [1, 1]);
});

test('pickReview picks a manual close right after its exit', () => {
  const st = { fred: { plans: [closed('m', T0, { status: 'closed', reason: 'manual', r: 0.4 })], past: [] } };
  assert.equal(pickReview(st, T0 - 1), null);
  assert.equal(pickReview(st, T0).id, 'm');
});

test('a manual close reads MAE / MFE from the bars fill → exit, never the walk values', () => {
  const over = { ...base(), [T0 + H]: [100.5, 101.7], [T0 + 30 * H]: [90, 110] }; // a later spike after the exit
  const r = review(manual({ mfe: 9.5, mae: -3 }), over);
  assert.equal(r.tp.mfePct, 85);
  assert.equal(r.sl.maeR, -1.05); // the stop-minute low 98.9 inside fill → exit: (98.9 − 100) / 1.05
  assert.ok(r.verdicts.includes('你手動平倉：R -0.52，MFE 去到 Target 嘅 85%'));
});

test('drawStats: hunted / reversed rates count stop exits only, never manual losses', () => {
  const rv = (hunted, rev) => ({ sl: { hunted, pastStopAtr: hunted ? 0.5 : null }, tp: { reachedThenReversed: rev }, zone: null });
  const S = drawStats([plan({ review: rv(true, true) }), manual({ review: rv(false, false) }), manual({ id: 'm2', review: rv(false, false) })]);
  assert.deepEqual([S.coming.byOutcome.lost.n, S.coming.huntedRate, S.coming.reversedRate], [3, 1, 1]);
  assert.deepEqual([drawStats([manual({ review: rv(false, false) })]).coming.huntedRate], [null]);
});
