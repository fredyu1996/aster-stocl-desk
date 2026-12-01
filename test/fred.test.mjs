import assert from 'node:assert/strict';
import test from 'node:test';
import { cycle, freshState, normalize } from '../core/desk.mjs';
import { closeManual, deletePast, FRED_REV, fredCharts, fredSummary, fredStatus, fredSymbols, liveFredPlans, planOf, savePast, trackFred } from '../core/fred.mjs';
import { applyMiss, hindsight, pickPast } from '../core/miss.mjs';
import { MIN } from '../core/pmr.mjs';

const T0 = Date.parse('2026-11-23T15:00:00Z');
const AT = T0 + 30_000; // drawn half-way through the minute that closes at T0 + 1m
// Fred's long: entry 100, SL 99, target 102.
const marks = (en = 100, sl = 99, tp = 102, ids = ['e1', 's1', 't1'], at = AT) => [
  { type: 'en', t1: T0, p1: en, tf: '1h', id: ids[0], at }, { type: 'sl', t1: T0, p1: sl, tf: '1h', id: ids[1], at },
  { type: 'tp', t1: T0, p1: tp, tf: '1h', id: ids[2], at }, { type: 'ob', t1: T0, p1: 1, p2: 2, id: 'x', at }];
// 1m bars closing at T0 + i·MIN, [low, high] per bar, open = previous mid.
const bars = path => path.map(([l, h], i) => ({ t: T0 + i * MIN, o: (l + h) / 2, h, l, c: (l + h) / 2 }));
const state = m => { const s = freshState(); s.marks = { NVDAUSDT: m }; return s; };
// Past mode (Fred, 2026-12-01: Coming / Past chosen before drawing): his en / sl / tp drawn as Past carry mode 'past'.
const asPast = list => list.map(m => ['en', 'sl', 'tp'].includes(m.type) ? { ...m, mode: 'past' } : m);
const step = (s, path, now = T0 + path.length * MIN) => { trackFred(s, { NVDAUSDT: bars(path) }, { now }); return s; };

test('Fred plan: pending → filled → won, R from the PMR cost model, mae / mfe in R', () => {
  const s = step(state(marks()), [[100.5, 101], [100.6, 101], [99.9, 100.4], [100.2, 101], [101, 102.1]]);
  const p = s.fred.plans[0];
  assert.equal(p.id, 'e1-s1-t1');
  assert.equal(p.direction, 1);
  assert.equal(p.rr, 2);
  assert.ok(p.netRR < 2 && p.netRR > 1.6, `netRR ${p.netRR}`); // fees + slippage, as the PMR Trader's R:R
  assert.equal(p.status, 'won');
  assert.equal(p.fillAt, T0 + 2 * MIN);
  assert.equal(p.exitAt, T0 + 4 * MIN);
  assert.ok(Math.abs(p.r - p.netRR) < 0.01, `r ${p.r}`); // a clean target = the planned net R:R
  assert.ok(p.mae < 0 && p.mfe > 1.8, `mae ${p.mae} mfe ${p.mfe}`);
  assert.deepEqual(fredSummary(s.fred.plans), { closed: 1, wins: 1, winRate: 1, totalR: p.r, open: 0, pending: 0 });
});

test('Fred plan: stop beats target in one bar; a clean stop is about −1R', () => {
  const s = step(state(marks()), [[100.5, 101], [100.6, 101], [99.95, 100.5], [98.9, 102.5]]);
  const p = s.fred.plans[0];
  assert.equal(p.status, 'lost');
  assert.ok(Math.abs(p.r + 1) < 0.02, `r ${p.r}`);
});

test('Fred plan: target cannot fill on the fill bar; stop can', () => {
  const s = step(state(marks()), [[100.5, 101], [100.6, 101], [99.9, 102.5]]);
  assert.equal(s.fred.plans[0].status, 'filled');
  const t = step(state(marks()), [[100.5, 101], [100.6, 101], [98.5, 100.5]]);
  assert.equal(t.fred.plans[0].status, 'lost');
});

test('Fred plan: no fill on bars that opened before he drew it', () => {
  // Bar closing at T0 + 1m opened before AT and traded through 100: ignored.
  const s = step(state(marks()), [[100.5, 101], [99.5, 100.5], [100.2, 101]]);
  assert.equal(s.fred.plans[0].status, 'pending');
  assert.equal(fredSummary(s.fred.plans).pending, 1);
});

test('Fred plan: a mark replaced or erased before fill cancels it; a filled plan survives an edit', () => {
  const s = step(state(marks()), [[100.5, 101], [100.6, 101]]);
  s.marks.NVDAUSDT = marks(100, 98, 102, ['e1', 's2', 't1'], AT + MIN);
  step(s, [[100.5, 101], [100.6, 101], [100.6, 101], [99.5, 100.6]]);
  assert.equal(s.fred.plans[0].status, 'cancelled');
  assert.equal(s.fred.plans[0].reason, 'replaced');
  assert.equal(s.fred.plans[1].id, 'e1-s2-t1');
  assert.equal(s.fred.plans[1].status, 'filled');
  s.marks.NVDAUSDT = [];
  step(s, [[100.5, 101], [100.6, 101], [100.6, 101], [99.5, 100.6], [101, 102.2]]);
  assert.equal(s.fred.plans[1].status, 'won');
  const r = step(state(marks()), [[100.5, 101]]);
  r.marks.NVDAUSDT = marks().filter(m => m.type !== 'sl');
  step(r, [[100.5, 101], [99.5, 100.6]]);
  assert.equal(r.fred.plans[0].status, 'cancelled');
  assert.equal(r.fred.plans[0].reason, 'removed');
});

test('Fred plan: invalid or incomplete plans are skipped', () => {
  assert.equal(planOf('X', marks(100, 101, 102), {}), null); // SL on the target side
  assert.equal(planOf('X', marks().filter(m => m.type !== 'sl'), {}), null);
  assert.equal(planOf('X', marks(100, 99, 100), {}), null);
  const short = planOf('X', marks(50.71, 51.12, 48.44), { fee: 0.0004, slip: 0.0005 });
  assert.equal(short.direction, -1);
  const s = step(state(marks(100, 101, 102)), [[99, 101]]);
  assert.equal(s.fred.plans.length, 0);
  assert.deepEqual(fredSymbols(state(marks(100, 101, 102))), []);
  assert.deepEqual(fredSymbols(state(marks())), ['NVDAUSDT']);
});

test('Fred plans: old state normalizes, an error is stored, the cycle and traders are untouched', () => {
  const old = normalize({ cfg: {}, acct: { balance: 1000 } });
  assert.deepEqual(old.fred, { plans: [], past: [] });
  const bad = freshState(); bad.fred.plans = null;
  trackFred(bad, {}, { now: T0 });
  assert.match(bad.fred.error, /./);
  const s0 = state(marks());
  const mk = s => ({ t: s, universe: { watch: ['NVDAUSDT'], specs: { NVDAUSDT: {} }, board: [] },
    bars: { NVDAUSDT: bars([[100.5, 101], [100.6, 101], [99.9, 100.4]]) }, book: {}, funding: {} });
  const fake = (symbol, series) => ({ symbol, proposals: [], events: [], history: { 1: series, 5: [], 15: [], 60: [] }, last: series.at(-1), summary: () => ({ symbol, status: 'WAIT' }) });
  const now = T0 + 3 * MIN;
  const a = cycle(s0, mk(now), { now, makeScanner: fake });
  const b = cycle({ ...s0, marks: {} }, mk(now), { now, makeScanner: fake });
  assert.equal(a.fred.plans[0].status, 'filled');
  for (const k of ['orders', 'positions', 'trades', 'decisions', 'acct']) assert.deepEqual(a[k], b[k], k);
});

test('savePast snapshots en / sl / tp, removes the three marks, keeps other marks', () => {
  const s = state(asPast(marks()));
  const p = savePast(s, 'NVDAUSDT', AT + MIN);
  assert.equal(p.id, `past-e1-${AT + MIN}`);
  assert.equal(p.kind, 'past');
  assert.deepEqual([p.direction, p.entry, p.stop, p.target, p.t1, p.tf, p.rr], [1, 100, 99, 102, T0, '1h', 2]);
  assert.equal(s.fred.past.length, 1);
  assert.deepEqual(s.marks.NVDAUSDT.map(m => m.type), ['ob']);
});

test('savePast cancels the Coming plan from the same marks even when filled', () => {
  const s = step(state(marks()), [[100.5, 101], [100.6, 101], [99.9, 100.4]]);
  assert.equal(s.fred.plans[0].status, 'filled');
  s.marks.NVDAUSDT = asPast(s.marks.NVDAUSDT); // same ids (not reachable from the wall since Past mode, kept as a guard)
  savePast(s, 'NVDAUSDT', T0 + 5 * MIN);
  assert.equal(s.fred.plans[0].status, 'cancelled');
  assert.equal(s.fred.plans[0].reason, 'past');
  const sum = fredSummary(s.fred.plans);
  assert.deepEqual([sum.closed, sum.open, sum.pending], [0, 0, 0]);
});

test('savePast returns null without all three marks or with SL on the wrong side', () => {
  const a = state(asPast(marks()).filter(m => m.type !== 'sl'));
  assert.equal(savePast(a, 'NVDAUSDT', AT), null);
  assert.equal(a.marks.NVDAUSDT.length, 3);
  const b = state(asPast(marks(100, 101, 102)));
  assert.equal(savePast(b, 'NVDAUSDT', AT), null);
  assert.equal(b.marks.NVDAUSDT.length, 4);
});

test('deletePast removes one setup by id', () => {
  const s = state(asPast(marks()));
  const { id } = savePast(s, 'NVDAUSDT', AT);
  assert.equal(deletePast(s, id), true);
  assert.equal(deletePast(s, id), false);
  assert.equal(s.fred.past.length, 0);
});

test('trackFred never walks Past setups', () => {
  const s = state(asPast(marks()));
  savePast(s, 'NVDAUSDT', AT);
  step(s, [[100.5, 101], [99.9, 100.4], [99.9, 100.4]]);
  assert.equal(s.fred.plans.length, 0);
  assert.equal(s.fred.past[0].status, undefined);
});

test('old state without fred.past normalizes', () => {
  assert.deepEqual(normalize({ ...freshState(), fred: { plans: [] } }).fred.past, []);
});

test('savePast twice from re-created marks (Ctrl+Z) gives two ids, each analysed once', () => {
  const s = state(asPast(marks()));
  const a = savePast(s, 'NVDAUSDT', AT + MIN);
  s.marks.NVDAUSDT = asPast(marks()); // undo brings the same mark ids back
  const b = savePast(s, 'NVDAUSDT', AT + 2 * MIN);
  assert.notEqual(a.id, b.id);
  const now = AT + 3 * MIN, seen = [];
  for (let i = 0; i < 4; i++) { const p = pickPast(s, now); if (!p) break; seen.push(p.id); applyMiss(s, p.id, { at: now, T: T0, hind: { result: 'stop' } }); }
  assert.deepEqual(seen, [a.id, b.id]);
  assert.equal(deletePast(s, a.id), true);
  assert.deepEqual(s.fred.past.map(p => p.id), [b.id]);
});

test('savePast never removes a mark without an id', () => {
  const s = state([...asPast(marks()), { type: 'ob', t1: T0, p1: 1, p2: 2, at: AT }]);
  savePast(s, 'NVDAUSDT', AT);
  assert.deepEqual(s.marks.NVDAUSDT.map(m => m.type), ['ob', 'ob']);
});

// Near enough → market entry (Fred, 2026-11-30: 「如果差唔多到我個位,就市價入」), default 0.1 % (cfg.fredTolPct).
const fix6 = n => Math.round(n * 1e6) / 1e6;
const TOL = 0.001, SLIP = 0.0005;

test('Fred plan: a touch of the entry is still a limit fill at the entry', () => {
  const p = step(state(marks()), [[100.5, 101], [100.6, 101], [99.9, 100.4]]).fred.plans[0];
  assert.deepEqual([p.status, p.fill, p.fillType], ['filled', 100, 'limit']);
});

test('Fred plan: a bar that gaps through the entry is a limit fill at the entry, never a worse market fill', () => {
  const p = step(state(marks()), [[100.5, 101], [100.6, 101], [99.5, 99.8]]).fred.plans[0]; // long: whole bar below 100
  assert.deepEqual([p.status, p.fill, p.fillType], ['filled', 100, 'limit']);
});

test('Fred plan: a short that comes within 0.1 % fills at market with slippage against; outside it does not', () => {
  const s = step(state(marks(100, 101, 98)), [[99.5, 99.8], [99.5, 99.8], [99.6, 99.95]]);
  const p = s.fred.plans[0];
  assert.deepEqual([p.status, p.fillType, p.fillAt], ['filled', 'market', T0 + 2 * MIN]);
  assert.equal(p.fill, fix6(100 * (1 - TOL) * (1 - SLIP)));
  const far = step(state(marks(100, 101, 98)), [[99.5, 99.8], [99.5, 99.8], [99.6, 99.89]]);
  assert.equal(far.fred.plans[0].status, 'pending');
});

test('Fred plan: a long that comes within 0.1 % fills at market (mirror)', () => {
  const p = step(state(marks()), [[100.5, 101], [100.5, 101], [100.08, 100.5]]).fred.plans[0];
  assert.deepEqual([p.status, p.fillType], ['filled', 'market']);
  assert.equal(p.fill, fix6(100 * (1 + TOL) * (1 + SLIP)));
  assert.equal(step(state(marks()), [[100.5, 101], [100.5, 101], [100.11, 100.5]]).fred.plans[0].status, 'pending');
});

test('Fred plan: a near touch before an edit or erase fills the plan instead of cancelling it', () => {
  const s = step(state(marks()), [[100.5, 101], [100.6, 101]]);
  s.marks.NVDAUSDT = marks(100, 98, 102, ['e1', 's2', 't1'], T0 + 2 * MIN + 10_000);
  step(s, [[100.5, 101], [100.6, 101], [100.05, 100.6], [100.6, 101]]);
  assert.deepEqual([s.fred.plans[0].status, s.fred.plans[0].fillType, s.fred.plans[0].reason], ['filled', 'market', undefined]);
  assert.equal(s.fred.plans[1].id, 'e1-s2-t1');
  const r = step(state(marks()), [[100.5, 101], [100.6, 101]]);
  r.marks.NVDAUSDT = [];
  step(r, [[100.5, 101], [100.6, 101], [100.05, 100.6]]);
  assert.equal(r.fred.plans[0].status, 'filled');
});

test('Fred plans: the one-time rev re-walk revives a replaced plan that filled before cancelledAt, never a later or Past one', () => {
  const plan = (id, cancelledAt, reason = 'replaced') => ({ ...planOf('NVDAUSDT', marks(), freshState().cfg, AT), id,
    status: 'cancelled', reason, cancelledAt, checkedTo: T0 + MIN });
  const s = freshState();
  s.fred.plans = [plan('a', T0 + 3 * MIN), plan('b', T0 + 2 * MIN), plan('c', T0 + 3 * MIN, 'past')];
  const before = structuredClone(s.fred.plans);
  assert.deepEqual(fredSymbols(s), ['NVDAUSDT']); // bars are loaded for the re-walk
  // near touch closes at T0 + 3m: a (cancelled at 3m) fills, b (cancelled at 2m) does not; then the target
  trackFred(s, { NVDAUSDT: bars([[100.5, 101], [100.6, 101], [100.6, 101], [100.05, 100.6], [100.5, 101], [101, 102.2]]) }, { now: T0 + 6 * MIN });
  const [a, b, c] = s.fred.plans;
  assert.deepEqual([a.status, a.fillType, a.fillAt, a.reason, a.cancelledAt], ['won', 'market', T0 + 3 * MIN, undefined, undefined]);
  assert.deepEqual(b, before[1]);
  assert.deepEqual(c, before[2]);
  assert.equal(s.fred.rev, FRED_REV);
  assert.deepEqual(fredSymbols(s), []);
  // once done, never again
  s.fred.plans.push(plan('d', T0 + 3 * MIN));
  trackFred(s, { NVDAUSDT: bars([[100.5, 101], [100.6, 101], [100.6, 101], [100.05, 100.6]]) }, { now: T0 + 6 * MIN });
  assert.equal(s.fred.plans[3].status, 'cancelled');
});

test('Fred plans: an old account normalizes fredTolPct to 0.1 (%)', () => {
  assert.equal(normalize({ cfg: {}, acct: { balance: 1000 } }).cfg.fredTolPct, 0.1);
  assert.equal(normalize({ cfg: { fredTolPct: 0.2 } }).cfg.fredTolPct, 0.2);
});

test('Past setup hindsight uses the same tolerance', () => {
  const setup = { ...planOf('NVDAUSDT', marks(100, 101, 98), freshState().cfg, AT), t1: T0, tf: '1h' };
  const h = hindsight(setup, bars([[99.5, 99.8], [99.5, 99.8], [99.6, 99.95]]), T0, freshState().cfg);
  assert.deepEqual([h.filled, h.fillAt], [true, T0 + 2 * MIN]);
});

test('a closed plan keeps a snapshot of the marks at close, unaffected by later edits', () => {
  const s = step(state(marks()), [[100.5, 101], [100.6, 101], [99.9, 100.4], [100.2, 101], [101, 102.1]]);
  const p = s.fred.plans[0];
  assert.equal(p.status, 'won');
  assert.equal(p.marksAt.length, 4);
  s.marks.NVDAUSDT[0].p1 = 50; s.marks.NVDAUSDT.pop();
  assert.equal(p.marksAt.length, 4);
  assert.equal(p.marksAt[0].p1, 100);
});

test('savePast keeps marksAt including en/sl/tp', () => {
  const s = state(asPast(marks()));
  const p = savePast(s, 'NVDAUSDT', AT + MIN);
  assert.deepEqual(p.marksAt.map(m => m.type).sort(), ['en', 'ob', 'sl', 'tp']);
  assert.equal(s.marks.NVDAUSDT.length, 1);
  s.marks.NVDAUSDT[0].p1 = 7;
  assert.equal(p.marksAt.find(m => m.type === 'ob').p1, 1);
});

test('fredStatus: none / partial / pending / filled and past count', () => {
  const s = state([]);
  assert.deepEqual(fredStatus(s, 'NVDAUSDT'), { coming: 'none', past: 0 });
  s.marks.NVDAUSDT = marks().slice(0, 2);
  assert.equal(fredStatus(s, 'NVDAUSDT').coming, 'partial');
  s.marks.NVDAUSDT = marks();
  step(s, [[100.5, 101]]);
  assert.equal(fredStatus(s, 'NVDAUSDT').coming, 'pending');
  step(s, [[100.5, 101], [100.6, 101], [99.9, 100.4]]);
  assert.equal(fredStatus(s, 'NVDAUSDT').coming, 'filled');
  s.marks.NVDAUSDT = asPast(s.marks.NVDAUSDT);
  savePast(s, 'NVDAUSDT', T0 + 5 * MIN);
  assert.deepEqual(fredStatus(s, 'NVDAUSDT'), { coming: 'none', past: 1 });
});

test('fredStatus with all three drawn: closed after won / lost, pending before the next cycle, invalid, by marks once erased', () => {
  // drawn, not walked yet (the next cycle adds it)
  const s = state(marks());
  assert.equal(fredStatus(s, 'NVDAUSDT').coming, 'pending');
  // won, marks still on the chart
  step(s, [[100.5, 101], [100.6, 101], [99.9, 100.4], [100.2, 101], [101, 102.1]]);
  assert.equal(s.fred.plans[0].status, 'won');
  assert.equal(fredStatus(s, 'NVDAUSDT').coming, 'closed');
  // lost
  const l = step(state(marks()), [[100.5, 101], [100.6, 101], [99.9, 100.4], [98.5, 100]]);
  assert.equal(l.fred.plans[0].status, 'lost');
  assert.equal(fredStatus(l, 'NVDAUSDT').coming, 'closed');
  // SL on the target side: no plan can form
  assert.equal(fredStatus(state(marks(100, 101, 102)), 'NVDAUSDT').coming, 'invalid');
  // a filled plan whose marks he erased stays 'filled': the trade keeps running (invariant 14)
  const f = step(state(marks()), [[100.5, 101], [100.6, 101], [99.9, 100.4]]);
  assert.equal(fredStatus(f, 'NVDAUSDT').coming, 'filled');
  f.marks.NVDAUSDT = marks().filter(m => m.type !== 'tp');
  assert.equal(fredStatus(f, 'NVDAUSDT').coming, 'filled');
  f.marks.NVDAUSDT = [];
  assert.equal(fredStatus(f, 'NVDAUSDT').coming, 'filled');
  // a pending plan whose marks he erased follows the marks (the next cycle cancels it)
  const q = step(state(marks()), [[100.5, 101]]);
  assert.equal(fredStatus(q, 'NVDAUSDT').coming, 'pending');
  q.marks.NVDAUSDT = marks().filter(m => m.type !== 'tp');
  assert.equal(fredStatus(q, 'NVDAUSDT').coming, 'partial');
  q.marks.NVDAUSDT = [];
  assert.equal(fredStatus(q, 'NVDAUSDT').coming, 'none');
  // the same three marks back after a Past save (Ctrl+Z): that plan stays cancelled
  const c = state(marks());
  step(c, [[100.5, 101]]);
  const back = structuredClone(c.marks.NVDAUSDT);
  c.marks.NVDAUSDT = asPast(c.marks.NVDAUSDT);
  savePast(c, 'NVDAUSDT', AT + MIN);
  c.marks.NVDAUSDT = back;
  assert.equal(fredStatus(c, 'NVDAUSDT').coming, 'cancelled');
});

test('marksAt snapshots leave auto marks out (trackFred close and savePast)', () => {
  const auto = { type: 'fvg', auto: true, t1: T0, p1: 1, p2: 2, id: 'a1', at: AT };
  const s = step(state([...marks(), auto]), [[100.5, 101], [100.6, 101], [99.9, 100.4], [100.2, 101], [101, 102.1]]);
  assert.equal(s.fred.plans[0].status, 'won');
  assert.deepEqual(s.fred.plans[0].marksAt.map(m => m.id).sort(), ['e1', 's1', 't1', 'x']);
  const p = savePast(state([...asPast(marks()), auto]), 'NVDAUSDT', AT + MIN);
  assert.deepEqual(p.marksAt.map(m => m.id).sort(), ['e1', 's1', 't1', 'x']);
});

test('fredCharts: closed plans and Past setups by event time (exitAt / savedAt) newest first, then filled, pending, cancelled', () => {
  const s = freshState();
  const pl = (id, status, over = {}) => ({ id, symbol: `${id}USDT`, status, ...over });
  s.fred.plans = [pl('A', 'won', { exitAt: 1000 }), pl('F1', 'filled'), pl('C', 'cancelled', { reason: 'replaced' }), pl('B', 'lost', { exitAt: 3000 }),
    pl('Q', 'pending'), pl('F2', 'filled')];
  s.fred.past = [{ id: 'P1', kind: 'past', symbol: 'P1USDT', savedAt: 2000 }, { id: 'P2', kind: 'past', symbol: 'P2USDT', savedAt: 500 }];
  assert.deepEqual(fredCharts(s, 99).map(p => p.id), ['B', 'P1', 'A', 'P2', 'F2', 'F1', 'Q', 'C']);
  assert.deepEqual(fredCharts(s).map(p => p.id), ['B', 'P1']); // FRED_CHARTS
  // a Past setup saved after the newest close comes first
  s.fred.past.push({ id: 'P3', kind: 'past', symbol: 'P3USDT', savedAt: 4000 });
  assert.deepEqual(fredCharts(s).map(p => p.id), ['P3', 'B']);
  assert.deepEqual(fredCharts(freshState()), []);
});

// Manual close (Fred, 2026-12-01: 「平倉掣可以咁做」): 我平咗倉 at his price / time, R on the close() formula.
const filledLong = () => step(state(marks()), [[100.5, 101], [100.6, 101], [99.9, 100.4]]);
const SHORT = [[99.5, 99.8], [99.5, 99.8], [99.9, 100.2]];

test('closeManual: long at the target price = the same exit and R as a target close', () => {
  const won = step(state(marks()), [[100.5, 101], [100.6, 101], [99.9, 100.4], [100.2, 101], [101, 102.1]]).fred.plans[0];
  const s = filledLong(), p = s.fred.plans[0], now = T0 + 10 * MIN;
  assert.equal(closeManual(s, p.id, { price: 102, at: T0 + 4 * MIN, now }), true);
  assert.deepEqual([p.status, p.reason, p.exit, p.exitAt, p.r], ['closed', 'manual', won.exit, T0 + 4 * MIN, won.r]);
  assert.deepEqual(p.marksAt.map(m => m.id).sort(), ['e1', 's1', 't1', 'x']);
});

test('closeManual: short at the stop price = the same exit and R as a stop close', () => {
  const lost = step(state(marks(100, 101, 98)), [...SHORT, [100.5, 101.2]]).fred.plans[0];
  assert.equal(lost.status, 'lost');
  const s = step(state(marks(100, 101, 98)), SHORT), p = s.fred.plans[0];
  assert.equal(p.status, 'filled');
  assert.equal(closeManual(s, p.id, { price: 101, at: T0 + 3 * MIN, now: T0 + 3 * MIN }), true);
  assert.deepEqual([p.status, p.exit, p.r], ['closed', lost.exit, lost.r]);
});

test('closeManual refuses pending, unknown id, time before fill or in the future, price <= 0', () => {
  const q = step(state(marks()), [[100.5, 101]]);
  assert.equal(closeManual(q, q.fred.plans[0].id, { price: 101, at: T0 + MIN, now: T0 + 2 * MIN }), false);
  const s = filledLong(), id = s.fred.plans[0].id, now = T0 + 10 * MIN, fillAt = s.fred.plans[0].fillAt;
  assert.equal(closeManual(s, 'nope', { price: 101, at: now, now }), false);
  assert.equal(closeManual(s, id, { price: 101, at: fillAt - MIN, now }), false);
  assert.equal(closeManual(s, id, { price: 101, at: now + MIN, now }), false);
  assert.equal(closeManual(s, id, { price: 0, at: now, now }), false);
  assert.equal(closeManual(s, id, { price: -5, at: now, now }), false);
  assert.equal(closeManual(s, id, { price: NaN, at: now, now }), false);
  assert.equal(s.fred.plans[0].status, 'filled');
  assert.equal(closeManual(s, id, { price: 101, at: fillAt, now }), true);
  assert.equal(closeManual(s, id, { price: 101, at: now, now }), false, 'already closed');
});

test('closeManual counts in the record: fredSummary win by r > 0, fredStatus closed, fredCharts closed group by exitAt', () => {
  const s = filledLong(), p = s.fred.plans[0];
  closeManual(s, p.id, { price: 101, at: T0 + 5 * MIN, now: T0 + 5 * MIN });
  assert.deepEqual(fredSummary(s.fred.plans), { closed: 1, wins: 1, winRate: 1, totalR: p.r, open: 0, pending: 0 });
  assert.equal(fredStatus(s, 'NVDAUSDT').coming, 'closed');
  s.fred.past = [{ id: 'P', kind: 'past', symbol: 'PUSDT', savedAt: T0 }];
  assert.deepEqual(fredCharts(s).map(x => x.id), [p.id, 'P']);
  const l = filledLong(), lp = l.fred.plans[0];
  closeManual(l, lp.id, { price: 99.5, at: T0 + 5 * MIN, now: T0 + 5 * MIN });
  assert.ok(lp.r < 0);
  assert.deepEqual([fredSummary(l.fred.plans).closed, fredSummary(l.fred.plans).wins], [1, 0]);
  // never walked again
  step(l, [[100.5, 101], [100.6, 101], [99.9, 100.4], [100.2, 101], [101, 102.1]]);
  assert.equal(lp.status, 'closed');
});

// Coming / Past chosen before drawing (Fred, 2026-12-01): Past marks never form a Coming plan.
const pastSet = (en, sl, tp) => asPast(marks(en, sl, tp, ['pe', 'ps', 'pt'], AT + MIN)).filter(m => m.type !== 'ob');

test('planOf / trackFred / fredSymbols ignore Past-mode marks', () => {
  assert.equal(planOf('X', asPast(marks()), {}), null);
  assert.equal(planOf('X', [...marks(), ...pastSet(200, 199, 205)], {}).id, 'e1-s1-t1');
  assert.deepEqual(fredSymbols(state(asPast(marks()))), []);
  assert.equal(step(state(asPast(marks())), [[100.5, 101], [100.6, 101], [99.9, 100.4]]).fred.plans.length, 0);
});

test('savePast uses only Past-mode marks and keeps the Coming ones; refuses incomplete / invalid', () => {
  const s = state([...marks(), ...pastSet(200, 199, 205)]);
  const p = savePast(s, 'NVDAUSDT', AT + 2 * MIN);
  assert.deepEqual([p.id, p.entry, p.stop, p.target, p.direction], [`past-pe-${AT + 2 * MIN}`, 200, 199, 205, 1]);
  assert.deepEqual(s.marks.NVDAUSDT.map(m => m.id), ['e1', 's1', 't1', 'x']);
  assert.equal(savePast(state(marks()), 'NVDAUSDT', AT), null, 'Coming marks are never saved as Past');
  const inc = state(pastSet(200, 199, 205).filter(m => m.type !== 'tp'));
  assert.equal(savePast(inc, 'NVDAUSDT', AT), null);
  assert.equal(inc.marks.NVDAUSDT.length, 2);
  const bad = state(pastSet(200, 201, 205));
  assert.equal(savePast(bad, 'NVDAUSDT', AT), null);
  assert.equal(bad.marks.NVDAUSDT.length, 3);
});

test('fredStatus reads only Coming marks: Past marks drawn → none / partial', () => {
  assert.deepEqual(fredStatus(state(pastSet(200, 199, 205)), 'NVDAUSDT'), { coming: 'none', past: 0 });
  assert.equal(fredStatus(state([...pastSet(200, 199, 205), marks()[0]]), 'NVDAUSDT').coming, 'partial');
  assert.equal(fredStatus(state([...pastSet(200, 199, 205), ...marks()]), 'NVDAUSDT').coming, 'pending');
});

test('closeManual before the last walked bar drops the walk MAE / MFE (they include bars after the close)', () => {
  const s = step(state(marks()), [[100.5, 101], [100.6, 101], [99.9, 100.4], [100.2, 101.9]]); // spike after the fill
  const p = s.fred.plans[0];
  assert.ok(p.mfe > 1.5 && p.checkedTo === T0 + 3 * MIN, `mfe ${p.mfe}`);
  assert.equal(closeManual(s, p.id, { price: 100.3, at: T0 + 2 * MIN, now: T0 + 4 * MIN }), true);
  assert.deepEqual([p.mfe, p.mae], [null, null]);
  const q = filledLong().fred.plans[0], s2 = filledLong();
  closeManual(s2, s2.fred.plans[0].id, { price: 100.3, at: s2.fred.plans[0].checkedTo, now: T0 + 4 * MIN });
  assert.deepEqual([s2.fred.plans[0].mfe, s2.fred.plans[0].mae], [q.mfe, q.mae], 'closed at the last walked bar: kept');
});

test('liveFredPlans: complete Coming marks with no plan yet show as a display-only draft; never Past marks or a known id', () => {
  const s = state(marks());
  const [d] = liveFredPlans(s, AT);
  assert.equal(d.id, 'e1-s1-t1');
  assert.equal(d.draft, true);
  assert.equal(d.status, 'pending');
  assert.deepEqual(s.fred.plans, []); // never written to state
  assert.deepEqual(liveFredPlans(state(asPast(marks())), AT), []);
  assert.deepEqual(liveFredPlans(state(marks().filter(m => m.type !== 'tp')), AT), []);
  step(s, [[100.5, 101]]); // the cycle adds the plan: the draft gives way to it
  assert.deepEqual(liveFredPlans(s, AT).map(p => [p.id, !!p.draft]), [['e1-s1-t1', false]]);
  // a cancelled or closed plan with the same id: no draft either
  s.fred.plans[0].status = 'cancelled';
  assert.deepEqual(liveFredPlans(s, AT), []);
});

test('liveFredPlans: an edited pending plan is replaced by the draft (one card); filled plans always show', () => {
  const s = step(state(marks()), [[100.5, 101]]);
  s.marks.NVDAUSDT = marks(100, 98, 102, ['e1', 's2', 't1'], AT + MIN);
  assert.deepEqual(liveFredPlans(s, AT).map(p => [p.id, !!p.draft]), [['e1-s2-t1', true]]);
  s.marks.NVDAUSDT = []; // erased: the pending plan is cancelled next cycle, so it is hidden now
  assert.deepEqual(liveFredPlans(s, AT), []);
  const f = step(state(marks()), [[100.5, 101], [100.6, 101], [99.9, 100.4]]);
  assert.equal(f.fred.plans[0].status, 'filled');
  f.marks.NVDAUSDT = marks(100, 98, 103, ['e2', 's2', 't2'], AT + 3 * MIN);
  assert.deepEqual(liveFredPlans(f, AT).map(p => [p.id, p.status, !!p.draft]), [['e1-s1-t1', 'filled', false], ['e2-s2-t2', 'pending', true]]);
});
