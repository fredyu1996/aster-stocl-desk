import test from 'node:test';
import assert from 'node:assert/strict';
import { detect, economics, H1, simulate } from '../core/fredob.mjs';
import { MIN } from '../core/pmr.mjs';

const T0 = Date.UTC(2026, 0, 5);
// hourly [o, h, l, c] → 1m bars whose 1h aggregate is exactly that candle
const fromHours = hours => hours.flatMap(([o, h, l, c], n) => Array.from({ length: 60 }, (_, m) => {
  const t = T0 + (n * 60 + m + 1) * MIN;
  return m ? { t, o: c, h: c, l: c, c, v: 1 } : { t, o, h, l, c, v: 1 };
}));
// a synthetic bull leg: swing high 120 (liquidity), swing low 90 (protective), swing high 100 broken by bar 11
const HOURS = [[105, 106, 104, 105.5], [105.5, 108, 105, 107.5], [107.5, 120, 107, 110], [110, 111, 104, 105], [105, 106, 100, 101],
  [101, 102, 95, 96], [96, 97, 90, 91], [91, 99, 92, 98], [98, 100, 96, 97], [97, 98, 93, 94], [94, 95, 92.5, 93], [93, 106, 92.8, 105],
  [105, 107, 104, 106]];

test('fredob: bull OB, entry at its midpoint, stop past the protective swing, target = untaken swing high', () => {
  const ev = detect(fromHours(HOURS), { tick: 0.01 }).find(e => e.status === 'SETUP');
  assert.ok(ev);
  assert.equal(ev.side, 'long');
  assert.equal(ev.knownAt, T0 + 12 * H1); // close of bar 11, the BOS candle
  assert.equal(ev.bos, 100);
  assert.deepEqual(ev.ob, { t: T0 + 11 * H1, hi: 95, lo: 92.5 });
  assert.equal(ev.entry, 93.75);
  assert.equal(ev.stop, 89.99);
  assert.equal(ev.target, 120);
  // mirrored series gives the bear OB
  const bear = detect(fromHours(HOURS.map(([o, h, l, c]) => [200 - o, 200 - l, 200 - h, 200 - c])), { tick: 0.01 }).find(e => e.status === 'SETUP');
  assert.equal(bear.side, 'short');
  assert.deepEqual([bear.entry, bear.stop, bear.target], [106.25, 110.01, 80]);
});

test('fredob: detector is causal: a prefix of the bars yields exactly the prefix of the events', () => {
  let x = 100, seed = 11;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const series = [];
  for (let i = 0; i < 30_000; i++) {
    const o = x; x = Math.max(5, x + Math.sin(i / 700) * 0.01 + (rnd() - 0.5) * 0.12);
    series.push({ t: T0 + (i + 1) * MIN, o, c: x, h: Math.max(o, x) + rnd() * 0.03, l: Math.min(o, x) - rnd() * 0.03, v: 1 });
  }
  const full = detect(series);
  assert.ok(full.filter(e => e.status === 'SETUP').length > 3);
  for (const cut of [7_000, 15_031, 29_999]) {
    const end = series[cut - 1].t;
    assert.deepEqual(detect(series.slice(0, cut)), full.filter(e => e.knownAt <= end));
  }
});

// a hand-made long setup known at T0: entry 100, stop 98, target 104; 1m bars from T0
const SETUP = { id: 'L', side: 'long', status: 'SETUP', knownAt: T0, ob: {}, entry: 100, stop: 98, target: 104, sweep: false };
const run = (bars, o = {}) => simulate([SETUP], bars.map(([o, h, l, c], i) => ({ t: T0 + (i + 1) * MIN, o, h, l, c, v: 1 })), { minRR: 1, waitH: 1, ...o });

test('fredob: stop beats target in the same bar; a clean stop is −1R with costs', () => {
  const r = run([[100.5, 100.6, 99.5, 99.8], [99.8, 105, 97, 101]], { fee: 0.0004, slipTicks: 2 });
  assert.equal(r.trades.length, 1);
  assert.equal(r.trades[0].why, 'Stop');
  assert.ok(Math.abs(r.trades[0].R + 1) < 1e-9);
  const x = economics(SETUP, { tick: 0.01, fee: 0.0004, slipTicks: 2 });
  assert.ok(x.risk > 2 && x.reward < 4);
});

test('fredob: the target cannot fill on the fill bar', () => {
  const r = run([[100.5, 105, 99.5, 103], [103, 103.5, 102, 103], [103, 104.5, 102, 104]]);
  assert.equal(r.trades.length, 1);
  assert.equal(r.trades[0].why, 'Target');
  assert.equal(r.trades[0].t1, T0 + 3 * MIN);
  assert.equal(r.trades[0].ambiguous, true);
});

test('fredob: cancel before fill: target first, gap through the stop, wait limit; limit is live only from the next bar', () => {
  const target = run([[101, 104.2, 100.5, 103], [103, 103, 99, 99.5]]);
  assert.deepEqual([target.trades.length, target.cancels], [0, { TARGET_BEFORE_FILL: 1 }]);
  const gap = run([[97.5, 97.8, 96, 97], [97, 100, 96, 99]]);
  assert.deepEqual([gap.trades.length, gap.cancels], [0, { STOP_BEFORE_FILL: 1 }]);
  const wait = run([...Array(60).fill([101, 101.2, 100.8, 101]), [101, 101, 99, 99.5]]);
  assert.deepEqual([wait.trades.length, wait.cancels], [0, { EXPIRED: 1 }]);
  // a setup known at T0 + 1 min does not use the bar that closes at T0 + 1 min
  const late = simulate([{ ...SETUP, knownAt: T0 + MIN }], [{ t: T0 + MIN, o: 100.5, h: 100.6, l: 99, c: 99.5, v: 1 }], { minRR: 1 });
  assert.equal(late.funnel.order, 0);
});

test('fredob: one position per symbol; each limit keeps its own lifetime; min R:R filters', () => {
  const s2 = { ...SETUP, id: 'L2', knownAt: T0 + MIN, entry: 101, stop: 99 };
  const bars = [[101.5, 101.6, 101.2, 101.4], [101.4, 101.5, 100.5, 100.8], [100.8, 101, 99.8, 100.2], [100.8, 104.5, 100.8, 104],
    [104, 104, 100.5, 100.6]].map(([o, h, l, c], i) => ({ t: T0 + (i + 1) * MIN, o, h, l, c, v: 1 }));
  const r = simulate([SETUP, s2], bars, { minRR: 1, fee: 0 });
  // bar 2 fills s2 (101); bar 3 would fill SETUP (100) while s2 is open, so SETUP is pulled; s2 hits its target on bar 4
  assert.deepEqual(r.cancels, { BUSY: 1 });
  assert.equal(r.trades.length, 1);
  assert.equal(r.trades[0].setupAt, T0 + MIN);
  assert.equal(r.trades[0].why, 'Target');
  // without s2, SETUP stays live through bars 1–2 (no fill) and fills on bar 3
  assert.equal(simulate([SETUP], bars, { minRR: 1 }).trades[0].t0, T0 + 3 * MIN);
  assert.equal(simulate([SETUP], bars, { minRR: 3 }).funnel.order, 0);
});
