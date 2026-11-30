import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_CFG } from '../core/desk.mjs';
import { analyzePast, applyMiss, entryMinute, hindsight, liveCheck, pickPast, pmrMiss, pmrVerdict, skipKey, smcMiss } from '../core/miss.mjs';
import { MIN, Scanner } from '../core/pmr.mjs';
import { M5, makeCore, smcSource, SMC_ADJ, SMC_CFG } from '../core/smc.mjs';

const H = 60 * MIN, DAY = 24 * H;
const T0 = Date.parse('2026-11-23T15:00:00Z'); // a 1h bar open, 10:00 New York
const spec = { symbol: 'NVDAUSDT', tickSize: 0.01, stepSize: 0.01, minQty: 0.01, minNotional: 5 };
// Fred's long on the 1h chart: entry 100, SL 99, target 102.
const setup = (over = {}) => ({ id: 'past-e1', kind: 'past', symbol: 'NVDAUSDT', direction: 1, entry: 100, stop: 99, target: 102, t1: T0, tf: '1h',
  rr: 2, netRR: 1.8, riskUnit: 1.09, savedAt: T0 + 2 * DAY, ...over });
// 1m bars, t = close time: the bar that opens at `open` with [low, high].
const bar = (open, l, h) => ({ t: open + MIN, o: (l + h) / 2, h, l, c: (l + h) / 2, v: 10, q: 1000, tb: 500 });
// n minutes from `start` away from the entry (100.5–101), with overrides by minute index
const path = (n, start, over = {}) => Array.from({ length: n }, (_, i) => over[i] ? bar(start + i * MIN, ...over[i]) : bar(start + i * MIN, 100.5, 101));

test('entryMinute: first 1m bar inside the 1h bar that touches the entry', () => {
  // touches before the 1h bar opened do not count; T0 + 12 and T0 + 30 touch, so T = T0 + 12
  const bars = path(120, T0 - 30 * MIN, { 10: [99.8, 100.2], 42: [99.9, 100.1], 60: [99.9, 100.1] });
  assert.deepEqual(entryMinute(setup(), bars), { T: T0 + 12 * MIN, approx: false });
  // a 15m bar: only minutes inside its 15 minutes
  assert.deepEqual(entryMinute(setup({ tf: '15m', t1: T0 + 30 * MIN }), bars), { T: T0 + 30 * MIN, approx: false });
});

test('entryMinute: approx when none touches', () => {
  // the only touch is in the next 1h bar
  const bars = path(120, T0, { 61: [99.8, 100.2] });
  assert.deepEqual(entryMinute(setup(), bars), { T: T0, approx: true });
  assert.deepEqual(entryMinute(setup({ tf: 'weird' }), bars), { T: T0, approx: true }); // unknown tf = 1h
});

test('hindsight: stop beats target in one bar; target never on the fill bar; open after 7 days', () => {
  const cfg = DEFAULT_CFG, T = T0 + 12 * MIN;
  // the fill bar reaches the target (ignored), the next bar spans stop and target: stop
  const stop = hindsight(setup(), [bar(T - MIN, 99.9, 100.1), bar(T, 99.95, 102.5), bar(T + MIN, 98.9, 102.1)], T, cfg);
  assert.equal(stop.result, 'stop');
  assert.equal(stop.exitAt, T + 2 * MIN);
  assert.ok(Math.abs(stop.r + 1) < 0.05, `r ${stop.r}`);
  const target = hindsight(setup(), [bar(T, 99.95, 102.5), bar(T + MIN, 100.5, 102.1)], T, cfg);
  assert.equal(target.result, 'target');
  assert.equal(target.exitAt, T + 2 * MIN);
  assert.ok(target.r > 1.5, `r ${target.r}`);
  // filled, then nothing for 7 days; a target touch after the 7 days does not count
  const quiet = [bar(T, 99.95, 100.5), ...path(7 * 24 * 60, T + MIN), bar(T + 7 * DAY + 5 * MIN, 101, 102.5)];
  assert.deepEqual(hindsight(setup(), quiet, T, cfg), { result: 'open', r: null, exitAt: null, filled: true, fillAt: T + MIN });
  assert.deepEqual([stop.filled, stop.fillAt], [true, T + MIN]);
  // never reached the entry: open and not filled (「未入到價」)
  assert.deepEqual(hindsight(setup(), path(60, T), T, cfg), { result: 'open', r: null, exitAt: null, filled: false, fillAt: null });
});

// A plain random walk (seed 32, as test/desk.test.mjs) that gives one proposal with the loosened params.
const P = { poiWaitMin: 60, retestMin: 240, mssMin: 90, fvgMin: 30, entryWindowMin: 120, dispAtr: 0.8, poiDistAtr: 1.0, targetR: 2.5 };
function walk() {
  let x = 100, seed = 32;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647, T1 = Date.UTC(2026, 0, 5), out = [];
  for (let i = 0; i < 12000; i++) {
    const o = x; x = Math.max(5, x + (rnd() - 0.5) * 0.6 + Math.sin(i / 500) * 0.03);
    out.push({ t: T1 + i * MIN, o, c: x, h: Math.max(o, x) + rnd() * 0.15, l: Math.min(o, x) - rnd() * 0.15, v: 10, q: 1000, tb: 500 });
  }
  return out;
}
const ctx = { cfg: { ...DEFAULT_CFG, pmr: P }, equity: 1000, active: [], spec };

test('pmrMiss: no look-ahead', () => {
  const series = walk(), p = new Scanner('NVDAUSDT', series, { params: P }).proposals[0], T = p.signalAt;
  const s = setup({ direction: p.direction, entry: p.entry, stop: p.stop, target: p.target, t1: Math.floor(T / H) * H });
  const cut = pmrMiss(s, series.filter(b => b.t <= T), T, ctx), later = pmrMiss(s, series.filter(b => b.t <= T + 2 * DAY), T, ctx);
  assert.deepEqual(later, cut);
  assert.equal(cut.stage, 'QUALIFIED');
  assert.equal(cut.side, 'same');
  assert.equal(cut.at, T);
  assert.ok(cut.events.length <= 5 && cut.events.every(e => e.t <= T));
  assert.equal(typeof cut.gate.ok, 'boolean');
  assert.equal(cut.verdict, cut.gate.ok ? 'WOULD_ENTER' : `REVIEWER_${cut.gate.reason.split(' ')[0]}`);
  // the same minute against the other side
  assert.equal(pmrMiss({ ...s, direction: -s.direction }, series, T, ctx).verdict, 'OPPOSITE_SIDE');
});

test('pmrMiss: flat series → NO_1H_BREAKOUT', () => {
  const flat = Array.from({ length: 3 * 24 * 60 }, (_, i) => bar(T0 - 2 * DAY + i * MIN, 99.9, 100.1)), T = T0 + 12 * MIN;
  const r = pmrMiss(setup(), flat, T, ctx);
  assert.equal(r.verdict, 'NO_1H_BREAKOUT');
  assert.equal(r.side, 'none');
  assert.equal(r.gate, null);
});

test('pmrMiss: verdict table', () => {
  const T = T0, recent = [{ t: T - H }];
  const v = (status, reason = null, dir = 1, events = recent, gate) =>
    pmrVerdict({ status, reason, anchor: status === 'WAIT' ? null : { direction: dir }, plan: status === 'QUALIFIED' ? { direction: dir } : null }, events, setup(), T, gate);
  assert.equal(v('WAIT_RETEST', 'FRESH_CAUSAL_15M_POI', 1, [{ t: T - 25 * H }]), 'NO_1H_BREAKOUT');
  assert.equal(v('WAIT'), 'NO_1H_BREAKOUT');
  assert.equal(v('PATTERN_CONFIRMED'), 'NO_1H_BREAKOUT');
  assert.equal(v('WAIT_RETEST', 'FRESH_CAUSAL_15M_POI', -1), 'OPPOSITE_SIDE');
  assert.equal(v('WAIT_POI', 'SEARCH_CAUSAL_15M_ZONE'), 'WAIT_POI');
  assert.equal(v('SKIPPED', 'NO_FRESH_CAUSAL_POI'), 'NO_POI');
  assert.equal(v('WAIT_RETEST', 'FRESH_CAUSAL_15M_POI'), 'WAIT_RETEST');
  assert.equal(v('EXPIRED', 'EXPIRED_NO_TOUCH'), 'RETEST_TIMEOUT');
  assert.equal(v('POI_TOUCHED', 'FIRST_PARENT_RETEST'), 'WAIT_MSS');
  assert.equal(v('EXPIRED', 'NO_LTF_CONFIRMATION'), 'MSS_TIMEOUT');
  assert.equal(v('EXPIRED', 'NO_ASSOCIATED_FVG'), 'NO_FVG');
  assert.equal(v('LTF_CONFIRMED', '5M_MSS_DISPLACEMENT'), 'WAIT_ENTRY');
  assert.equal(v('EXPIRED', 'ENTRY_WINDOW_PASSED'), 'WINDOW_PASSED');
  assert.equal(v('CANCELLED', 'PARENT_POI_INVALIDATED'), 'SETUP_CANCELLED');
  assert.equal(v('SKIPPED', 'INVALID_PERPETUAL_PLAN'), 'INVALID_PLAN');
  assert.equal(v('QUALIFIED', 'PROPOSAL', 1, recent, { ok: true, reason: 'COLLECT' }), 'WOULD_ENTER');
  assert.equal(v('QUALIFIED', 'PROPOSAL', 1, recent, { ok: false, reason: 'NET_RR 0.80 < 1.2' }), 'REVIEWER_NET_RR');
  assert.equal(v('QUALIFIED', 'PROPOSAL', 1, recent, { ok: false, reason: 'RULE · avoid FLAG' }), 'REVIEWER_RULE');
  assert.equal(v('QUALIFIED', 'PROPOSAL', -1, recent, { ok: true }), 'OPPOSITE_SIDE');
  assert.equal(v('EXPIRED', 'SOMETHING_NEW'), 'EXPIRED');
});

test('smcMiss uses its own core: the live handle keeps its positions', async () => {
  const exInfo = { symbols: [{ symbol: 'NVDAUSDT', status: 'TRADING', contractType: 'PERPETUAL', quoteAsset: 'USDT', baseAsset: 'NVDA', underlyingSubType: ['STOCK'] }] };
  const src = await smcSource();
  const live = (await makeCore(src, exInfo)).h, fresh = (await makeCore(src, exInfo)).h;
  live.prep(SMC_CFG, SMC_ADJ, { pos: { AMDUSDT: { s: 'AMDUSDT', side: 'L', entry: 10, stop: 9, stop0: 9, qty: 1, t0: T0 } } });
  fresh.prep(SMC_CFG, SMC_ADJ, null);
  const before = live.account();
  const bars = Array.from({ length: 4 * 24 * 60 }, (_, i) => { const c = 100 + i * 0.01 + Math.sin(i / 7); return { t: T0 - 4 * DAY + (i + 1) * MIN, o: c - 0.05, h: c + 0.2, l: c - 0.2, c, q: 1000, tb: 600 }; });
  const r = smcMiss(setup(), bars, T0 - 3 * MIN, { h: fresh, cfg: DEFAULT_CFG });
  assert.deepEqual(live.positions(), ['AMDUSDT']);
  assert.deepEqual(live.account(), before);
  assert.equal(typeof r.verdict, 'string');
  assert.ok(['same', 'opposite', 'none'].includes(r.side));
  assert.equal(r.took, r.verdict === 'WOULD_ENTER');
  assert.equal(skipKey('q 52 < 65 at 15m: weak zone'), 'q # < # at 15m');
  // the core's scan rows name the base asset (b), as SM.lastScan builds them; the last 5m step's row is the one read
  const fake = cands => { const steps = []; return { steps, h: { positions: () => [], step: T => { steps.push(T); return { closed: [], scan: { t: T, cands } }; } } }; };
  const skipped = fake([{ b: 'AMD', side: 'L', took: true }, { b: 'NVDA', side: 'S', took: false, skip: 'q 52 < 65: weak' }]);
  assert.deepEqual(smcMiss(setup(), bars, T0 - 3 * MIN, { h: skipped.h }), { took: false, skip: 'q # < #', side: 'opposite', verdict: 'q # < #', enteredAt: null });
  assert.deepEqual([skipped.steps.length, skipped.steps[0], skipped.steps.at(-1)], [24, T0 - 2 * H, T0 - 5 * MIN]);
  assert.deepEqual(smcMiss(setup(), bars, T0 - 3 * MIN, { h: fake([{ b: 'NVDA', side: 'L', took: true }]).h }), { took: true, skip: null, side: 'same', verdict: 'WOULD_ENTER', enteredAt: T0 - 2 * H });
});

test('smcMiss: an entry at an earlier step is WOULD_ENTER even when the last step says already in a position', () => {
  const bars = Array.from({ length: 4 * 24 * 60 }, (_, i) => { const c = 100 + Math.sin(i / 7); return { t: T0 - 4 * DAY + (i + 1) * MIN, o: c, h: c + 0.2, l: c - 0.2, c, q: 1000, tb: 600 }; });
  const k = T0 - H; // the fresh core enters at this step and holds; later rows say 'already in a position'
  const holding = { pos: [], positions() { return this.pos; }, walk() {},
    step(T) { if (T === k) this.pos = ['NVDAUSDT']; return { closed: [], scan: { t: T, cands: [{ b: 'NVDA', side: 'L', took: T === k, skip: T > k ? 'already in a position' : 'q 50 < 65' }] } }; } };
  assert.deepEqual(smcMiss(setup(), bars, T0 - 3 * MIN, { h: holding }), { took: true, skip: null, side: 'same', verdict: 'WOULD_ENTER', enteredAt: k });
  // entered and stopped out inside the window, then no row at the last step: the closed trade still counts
  const stopped = { positions: () => [], walk() {},
    step: T => ({ closed: T === k + 3 * M5 ? [{ s: 'NVDAUSDT', side: 'L', t0: k, R: -1 }] : [], scan: { t: T, cands: [] } }) };
  assert.deepEqual(smcMiss(setup(), bars, T0 - 3 * MIN, { h: stopped }), { took: true, skip: null, side: 'same', verdict: 'WOULD_ENTER', enteredAt: k });
});

test('liveCheck reads decisions / trades within ±2 h only', () => {
  const T = T0;
  const state = {
    trades: [{ symbol: 'NVDAUSDT', entryAt: T + 3 * H }, { symbol: 'AMDUSDT', entryAt: T }],
    decisions: [{ t: T + 30 * MIN, symbol: 'NVDAUSDT', status: 'Declined', reason: 'NET_RR 0.90 < 1.2' }, { t: T - 3 * H, symbol: 'NVDAUSDT', status: 'Declined', reason: 'OLD' }],
    smc: { trades: [{ symbol: 'NVDAUSDT', entryAt: T - 2 * H }], decisions: [] },
  };
  assert.deepEqual(liveCheck(state, setup(), T), { pmr: 'declined: NET_RR 0.90 < 1.2', smc: 'entered' });
  state.trades.push({ symbol: 'NVDAUSDT', entryAt: T + H });
  state.smc = { trades: [], decisions: [{ t: T + 2 * H + MIN, symbol: 'NVDAUSDT', status: 'Declined', reason: 'late' }] };
  assert.deepEqual(liveCheck(state, setup(), T), { pmr: 'entered', smc: 'none recorded' });
  assert.deepEqual(liveCheck({}, setup(), T), { pmr: 'none recorded', smc: 'none recorded' });
});

test('pickPast: oldest unanalysed first; failed retried after 30 min only', () => {
  const now = T0, st = { fred: { past: [setup({ id: 'a', miss: { at: now - 5 * MIN, error: 'x' } }), setup({ id: 'b', miss: { at: now, T: 1 } }), setup({ id: 'c' }), setup({ id: 'd' })] } };
  assert.equal(pickPast(st, now).id, 'c');
  st.fred.past = st.fred.past.filter(p => p.id !== 'c' && p.id !== 'd');
  assert.equal(pickPast(st, now), null);
  assert.equal(pickPast(st, now + 25 * MIN).id, 'a');
  assert.equal(pickPast({}, now), null);
});
test('pickPast: an open 事後 is re-run every 6 h within 7 d of T, after un-analysed and failed ones', () => {
  const T = T0, ok = (id, at, result = 'open') => setup({ id, miss: { at, T, hind: { result } } });
  const st = { fred: { past: [ok('done', T, 'stop'), ok('open', T)] } };
  assert.equal(pickPast(st, T + 6 * H - 1), null);
  assert.equal(pickPast(st, T + 6 * H).id, 'open');
  assert.equal(pickPast(st, T + 7 * DAY), null); // the hindsight window is over
  st.fred.past.push(setup({ id: 'failed', miss: { at: T, error: 'x' } }));
  assert.equal(pickPast(st, T + 6 * H).id, 'failed');
  st.fred.past.push(setup({ id: 'new' }));
  assert.equal(pickPast(st, T + 6 * H).id, 'new');
});
test('pickPast: a failed refresh backs off 30 min and does not starve the other open setups', () => {
  const T = T0, ok = id => setup({ id, miss: { at: T, T, hind: { result: 'open' } } });
  const st = { fred: { past: [ok('a'), ok('b')] } }, now = T + 6 * H;
  assert.equal(pickPast(st, now).id, 'a');
  applyMiss(st, 'a', { at: now, error: 'HTTP 429' });
  assert.equal(st.fred.past[0].miss.refreshFailedAt, now);
  assert.equal(st.fred.past[0].miss.hind.result, 'open', 'the old report is kept');
  assert.equal(pickPast(st, now + MIN).id, 'b');
  applyMiss(st, 'b', { at: now + MIN, T, hind: { result: 'open' } });
  assert.equal(pickPast(st, now + 30 * MIN - 1), null);
  assert.equal(pickPast(st, now + 30 * MIN).id, 'a');
  applyMiss(st, 'a', { at: now + 30 * MIN, T, hind: { result: 'open' } });
  assert.equal(st.fred.past[0].miss.refreshFailedAt, undefined, 'a good report clears it');
});
// Binance-style 1m klines rows from startTime
const fakeGet = reqs => async (path, { startTime }) => {
  reqs.push(startTime);
  return Array.from({ length: 1500 }, (_, i) => { const o = startTime + i * MIN, c = 100 + Math.sin(o / 4e5);
    return [o, c, c + 0.2, c - 0.2, c, 10, o + MIN - 1, 1000, 5, 5, 500, 0]; });
};
test('analyzePast fetches its own window (older than 100 h) with the given get', async () => {
  const now = T0 + 10 * DAY, reqs = [], s = setup(), st = { cfg: { ...DEFAULT_CFG }, acct: { equity: 1000 }, rules: { active: [] }, fred: { past: [s] } };
  const exInfo = { symbols: [{ symbol: 'NVDAUSDT', status: 'TRADING', contractType: 'PERPETUAL', quoteAsset: 'USDT', baseAsset: 'NVDA', underlyingSubType: ['STOCK'] }] };
  const r = await analyzePast(st, s, { now, get: fakeGet(reqs), exInfo });
  assert.ok(!r.error, r.error);
  assert.ok(reqs.length && Math.min(...reqs) < T0 - 3 * DAY, 'replay window starts >3 d before t1');
  assert.equal(typeof r.pmr.verdict, 'string');
  assert.equal(typeof r.smc.verdict, 'string');
  assert.ok(['target', 'stop', 'open'].includes(r.hind.result));
  assert.deepEqual(r.settings, { preset: DEFAULT_CFG.pmrPreset, smcRaw: !!DEFAULT_CFG.collect?.smc });
});
test('analyzePast never rejects: a 429 becomes miss.error', async () => {
  const get = async () => { throw Object.assign(new Error('HTTP 429'), { status: 429 }); };
  const r = await analyzePast({ cfg: { ...DEFAULT_CFG }, fred: { past: [] } }, setup(), { now: T0, get });
  assert.deepEqual(r, { at: T0, error: 'HTTP 429' });
});
test('analyzePast: an empty (pre-listing) fetch is an error, not a report', async () => {
  const r = await analyzePast({ cfg: { ...DEFAULT_CFG }, fred: { past: [] } }, setup(), { now: T0 + 10 * DAY, get: async () => [] });
  assert.deepEqual(r, { at: T0 + 10 * DAY, error: 'no bars' });
});
test('analyzePast never fetches past now', async () => {
  const reqs = [], now = T0 + 30 * MIN; // inside the entry chart bar
  await analyzePast({ cfg: { ...DEFAULT_CFG }, fred: { past: [] } }, setup(), { now, get: fakeGet(reqs) });
  assert.equal(Math.min(...reqs), now - 4 * DAY - MIN, 'the 4 d window ends at now, not at the end of the chart bar');
});
test('applyMiss sets the report only on an existing setup', () => {
  const st = { fred: { past: [setup()] } };
  assert.equal(applyMiss(st, 'past-e1', { at: 1 }), true);
  assert.deepEqual(st.fred.past[0].miss, { at: 1 });
  assert.equal(applyMiss(st, 'gone', { at: 2 }), false);
  // a later failed run (browser 429 after the cloud succeeded) keeps the good report; a good one replaces it
  assert.equal(applyMiss(st, 'past-e1', { at: 3, error: 'HTTP 429' }), true);
  assert.deepEqual(st.fred.past[0].miss, { at: 1, refreshFailedAt: 3 });
  applyMiss(st, 'past-e1', { at: 4, T: 5 });
  assert.deepEqual(st.fred.past[0].miss, { at: 4, T: 5 });
});
