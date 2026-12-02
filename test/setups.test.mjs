import assert from 'node:assert/strict';
import test from 'node:test';
import { cycle, freshState, normalize } from '../core/desk.mjs';
import { MIN } from '../core/pmr.mjs';
import { SETUP_CAPS, SETUPS_MAX, recordSetups, recordSmc } from '../core/setups.mjs';
import { framesFrom1m, H, M5, makeCore, smcCycle, smcSource, viewAt, SMC_ADJ, SMC_CFG } from '../core/smc.mjs';

const T0 = Date.parse('2026-11-23T15:00:00Z'), H_ = 60 * MIN, DAY_ = 24 * H_;
const A_T = T0 - 60 * MIN, POI_AT = T0 - 45 * MIN;
const longAnchor = { type: 'FLAG', direction: 1, boundary: 99.5, target: 104, t: A_T };
const longPoi = { type: 'FVG', lo: 99.4, hi: 99.9, knownAt: POI_AT };

// A Scanner stand-in: what cycle() and recordSetups read (summary, proposals, tickSize).
function scanner(symbol, { anchor = longAnchor, poi = longPoi, status = 'WAIT_RETEST', proposals = [] } = {}) {
  return { symbol, tickSize: 0.01, proposals, events: [], history: { 1: [], 5: [], 15: [], 60: [] }, last: null,
    summary: () => ({ symbol, status, reason: 'FRESH_CAUSAL_15M_POI', anchor, poi, plan: null }) };
}
const flat = n => Array.from({ length: n }, (_, i) => ({ t: T0 - (n - 1 - i) * MIN, o: 100, h: 100.1, l: 99.9, c: 100, v: 1, q: 100, tb: 50 }));
const market = now => ({ t: now, universe: { watch: ['NVDAUSDT'], specs: { NVDAUSDT: { tickSize: 0.01 } }, board: [] },
  bars: { NVDAUSDT: flat(30) }, book: {}, funding: {} });

test('PMR: one setup per POI across repeated cycles, recorded at the POI without a proposal', () => {
  const make = (symbol, series, opts) => scanner(symbol);
  let s = cycle(freshState(), market(T0), { now: T0, makeScanner: make });
  s = cycle(s, market(T0 + 5 * MIN), { now: T0 + 5 * MIN, makeScanner: make });
  s = cycle(s, market(T0 + 10 * MIN), { now: T0 + 10 * MIN, makeScanner: make });
  assert.equal(s.setups.length, 1);
  const x = s.setups[0];
  assert.equal(x.id, `pmr|NVDAUSDT|${A_T}|${POI_AT}`);
  assert.equal(x.source, 'pmr');
  assert.equal(x.seenAt, T0);
  assert.deepEqual(x.zone, { type: 'FVG', lo: 99.4, hi: 99.9, tf: '15m' });
  assert.equal(x.proposal, undefined);
});

test('PMR levels: entry = POI midpoint, stop one tick beyond the far edge, target = the 1H target (long and short)', () => {
  const s = freshState();
  recordSetups(s, { now: T0, scanners: {
    NVDAUSDT: scanner('NVDAUSDT'),
    TSLAUSDT: scanner('TSLAUSDT', { anchor: { type: 'FLAG', direction: -1, boundary: 100.5, target: 96, t: A_T }, poi: { type: 'OB', lo: 100.1, hi: 100.6, knownAt: POI_AT } }),
  } });
  const [long, short] = s.setups;
  assert.deepEqual([long.direction, long.entry, long.stop, long.target], [1, 99.65, 99.39, 104]);
  assert.deepEqual([short.direction, short.entry, short.stop, short.target], [-1, 100.35, 100.61, 96]);
  assert.equal(short.zone.type, 'OB');
});

test('PMR: no setup before the POI; a later proposal of the same scanner setup is linked to it', () => {
  const s = freshState();
  recordSetups(s, { now: T0, scanners: { NVDAUSDT: scanner('NVDAUSDT', { poi: null, status: 'WAIT_POI' }) } });
  assert.equal(s.setups.length, 0);
  recordSetups(s, { now: T0, scanners: { NVDAUSDT: scanner('NVDAUSDT') } });
  const p = { id: `NVDAUSDT-${T0 + 30 * MIN}`, symbol: 'NVDAUSDT', direction: 1, entry: 99.8, stop: 99.3, target: 104, signalAt: T0 + 30 * MIN,
    pattern: { type: 'FLAG', t: A_T, boundary: 99.5, target: 104, atr: 1 }, poi: { ...longPoi, confluence: false } };
  recordSetups(s, { now: T0 + 30 * MIN, scanners: { NVDAUSDT: scanner('NVDAUSDT', { status: 'QUALIFIED', proposals: [p] }) } });
  assert.equal(s.setups.length, 1);
  assert.deepEqual(s.setups[0].proposal, { entry: 99.8, stop: 99.3, target: 104, signalAt: T0 + 30 * MIN });
  assert.equal(s.setups[0].seenAt, T0);
});

test("PMR: Fred's latest hand-drawn fib before the POI is attached; auto and later fibs are not", () => {
  const s = freshState();
  s.marks.NVDAUSDT = [
    { id: 'f1', type: 'fib', p1: 98, p2: 102, t1: A_T - 120 * MIN, t2: A_T - 60 * MIN, at: 1 },
    { id: 'f2', type: 'fib', p1: 99, p2: 101, t1: A_T - 120 * MIN, t2: A_T - 60 * MIN, at: 2 },
    { id: 'f3', type: 'fib', p1: 90, p2: 110, t1: A_T, t2: POI_AT + 60 * MIN, at: 3 },
    { id: 'f4', type: 'fib', p1: 90, p2: 110, t1: A_T - 120 * MIN, t2: A_T, at: 4, auto: true },
  ];
  recordSetups(s, { now: T0, scanners: { NVDAUSDT: scanner('NVDAUSDT') } });
  // f2: entry 99.65 sits (101 − 99.65) / (101 − 99) = 0.675 of the leg
  assert.equal(s.setups[0].fibRet, 0.675);
  assert.deepEqual([s.setups[0].fib.a, s.setups[0].fib.b], [99, 101]);
  const bare = freshState();
  recordSetups(bare, { now: T0, scanners: { NVDAUSDT: scanner('NVDAUSDT') } });
  assert.equal(bare.setups[0].fibRet, undefined);
});

test("Fred: Coming plans and Past setups are mirrored once, id = plan / past id, ref pointing to them", () => {
  const s = freshState();
  s.fred.plans = [{ id: 'a-b-c', symbol: 'CRCLUSDT', direction: -1, entry: 50.7, stop: 52, target: 48.4, createdAt: T0, status: 'pending' }];
  s.fred.past = [{ id: 'past-a-123', kind: 'past', symbol: 'SKHYUSDT', direction: 1, entry: 114.19, stop: 110.64, target: 125, t1: T0 - H, tf: '1h', savedAt: T0 + MIN }];
  recordSetups(s, { now: T0 + 5 * MIN });
  recordSetups(s, { now: T0 + 10 * MIN });
  assert.equal(s.setups.length, 2);
  const [plan, past] = s.setups;
  assert.deepEqual([plan.id, plan.source, plan.direction, plan.entry, plan.stop, plan.target, plan.seenAt], ['a-b-c', 'fred', -1, 50.7, 52, 48.4, T0]);
  assert.deepEqual(plan.ref, { kind: 'plan', id: 'a-b-c' });
  assert.deepEqual([past.id, past.symbol, past.seenAt], ['past-a-123', 'SKHYUSDT', T0 + MIN]);
  assert.deepEqual(past.ref, { kind: 'past', id: 'past-a-123' });
});

test(`cap per source (pmr ${SETUP_CAPS.pmr}, smc ${SETUP_CAPS.smc}, fred ${SETUP_CAPS.fred}): oldest of that source dropped, others untouched`, () => {
  assert.equal(SETUPS_MAX, 400);
  const s = freshState(), fill = (source, n) => Array.from({ length: n }, (_, i) => ({ id: `${source}${i}`, source, seenAt: T0 + n - i }));
  // newest first in the array: eviction goes by seenAt, not by position
  s.setups = [...fill('pmr', SETUP_CAPS.pmr), ...fill('smc', SETUP_CAPS.smc), ...fill('fred', SETUP_CAPS.fred)];
  const fredItem = (id, savedAt) => ({ id, symbol: 'X', direction: 1, entry: 2, stop: 1, target: 3, savedAt });
  s.fred.past = [fredItem('past-old', T0), fredItem('past-new', T0 + 1000)];
  recordSetups(s, { now: T0 + 1000, scanners: { NVDAUSDT: scanner('NVDAUSDT') } });
  const count = src => s.setups.filter(x => x.source === src).length;
  assert.deepEqual([count('pmr'), count('smc'), count('fred')], [SETUP_CAPS.pmr, SETUP_CAPS.smc, SETUP_CAPS.fred]);
  assert.ok(!s.setups.some(x => x.id === `pmr${SETUP_CAPS.pmr - 1}`)); // the oldest PMR went
  assert.ok(s.setups.some(x => x.id === `pmr|NVDAUSDT|${A_T}|${POI_AT}`));
  assert.ok(!s.setups.some(x => x.id === `fred${SETUP_CAPS.fred - 1}`)); // the oldest Fred item made room for past-new
  assert.ok(s.setups.some(x => x.id === 'past-new'));
  assert.ok(!s.setups.some(x => x.id === 'past-old')); // older than every Fred item kept: not added
  // a full Fred log never evicts PMR / SMC setups
  recordSetups(s, { now: T0 + 2000 });
  assert.equal(count('smc'), SETUP_CAPS.smc);
});

test('a setup-recording bug never aborts the cycle: the trade state stays and setupsError says why', () => {
  const bad = (symbol, series) => Object.defineProperty(scanner(symbol), 'tickSize', { get() { throw new Error('rec boom'); } });
  const s = cycle(freshState(), market(T0), { now: T0, makeScanner: bad });
  assert.equal(s.setupsError, 'rec boom');
  assert.equal(s.lastCycle.t, T0);
  assert.equal(s.scan.length, 1);
  const ok = cycle(s, market(T0 + 5 * MIN), { now: T0 + 5 * MIN, makeScanner: (symbol) => scanner(symbol) });
  assert.equal(ok.setupsError, undefined);
  assert.equal(ok.setups.length, 1);
});

test('SMC: a recording bug never stops the steps; entries are recorded on steps without a scan too', () => {
  const now = T0 + 3 * 24 * H;
  const opened = T => [{ s: 'NVDAUSDT', side: 'L', tf: '15m', kind: 'FVG', lo: 99, hi: 99.5, entry: 99.3, stop: 98.8, target: 101, t: T }];
  const core = step => ({ h: { prep() {}, positions: () => [], walk() {}, equity: () => 1000, account: () => ({ start: 1000, cash: 1000, pos: {} }), step } });
  const mk = () => ({ ...freshState(), smc: { acct: null, lastStep: now - 3 * M5, trades: [], decisions: [] } });
  const mkt = { t: now, universe: { watch: ['NVDAUSDT'] }, bars: { NVDAUSDT: flat(10) }, funding: {} };
  const s = mk(), seen = [];
  smcCycle(s, mkt, core(T => { seen.push(T); return { closed: [], scan: { cands: [{ b: 'NVDA', side: 'L', took: true }] }, get opened() { throw new Error('smc rec boom'); } }; }), { now });
  assert.equal(seen.length, 3);
  assert.equal(s.smc.lastStep, now);
  assert.equal(s.smc.decisions.length, 3);
  assert.equal(s.smc.setupsError, 'smc rec boom');
  const t = mk();
  smcCycle(t, mkt, core(T => ({ closed: [], scan: null, opened: opened(T) })), { now });
  assert.equal(t.setups.filter(x => x.ref?.kind === 'trade').length, 3);
  assert.equal(t.smc.setupsError, undefined);
});

test('an old state without setups normalizes to an empty log', () => {
  const { setups, ...old } = freshState();
  assert.deepEqual(normalize(old).setups, []);
  assert.deepEqual(normalize({ ...old, setups: 'bad' }).setups, []);
  assert.equal(normalize({ ...old, setups: [{ id: 'x' }] }).setups.length, 1);
});

test('SMC: an entry and the skipped in-zone candidates with full levels are recorded once per zone', () => {
  const s = freshState(), T = T0;
  const out = {
    scan: { cands: [{ b: 'NVDA', side: 'L', took: true, skip: '' }, { b: 'AMD', side: 'S', took: false, skip: 'at the edge of the zone' }] },
    opened: [{ s: 'NVDAUSDT', side: 'L', tf: '15m', kind: 'FVG', lo: 99, hi: 99.5, entry: 99.3, stop: 98.8, target: 101, t: T }],
    zones: [
      { s: 'NVDAUSDT', side: 'L', tf: '15m', kind: 'FVG', lo: 99, hi: 99.5, entry: 99.3, stop: 98.8, target: 101 },
      { s: 'AMDUSDT', side: 'S', tf: '1h', kind: 'OB', lo: 150, hi: 151, entry: 150.2, stop: 151.5, target: 147 },
      { s: 'METAUSDT', side: 'L', tf: '15m', kind: 'FVG', lo: 500, hi: 501, entry: 500.5, stop: 499, target: null },
    ],
  };
  recordSmc(s, out, T);
  recordSmc(s, { ...out, opened: [] }, T + M5);
  assert.equal(s.setups.length, 2);
  const [entry, cand] = s.setups;
  assert.deepEqual([entry.id, entry.source, entry.direction, entry.entry, entry.stop, entry.target], [`smc|NVDAUSDT|${T}`, 'smc', 1, 99.3, 98.8, 101]);
  assert.deepEqual(entry.zone, { type: 'FVG', lo: 99, hi: 99.5, tf: '15m' });
  assert.deepEqual(entry.ref, { kind: 'trade', id: `smc|NVDAUSDT|${T}` });
  assert.deepEqual([cand.id, cand.direction, cand.entry, cand.stop, cand.target, cand.skip], ['smc|AMDUSDT|S|150|151', -1, 150.2, 151.5, 147, 'at the edge of the zone']);
  // the skipped zone is entered later: one more setup (the entry), linked from the candidate
  recordSmc(s, { scan: { cands: [] }, opened: [{ s: 'AMDUSDT', side: 'S', tf: '1h', kind: 'OB', lo: 150, hi: 151, entry: 150.8, stop: 151.5, target: 147, t: T + 2 * M5 }], zones: [] }, T + 2 * M5);
  assert.equal(s.setups.length, 3);
  assert.equal(s.setups[1].entered, `smc|AMDUSDT|${T + 2 * M5}`);
});

test('SMC cycle records the steps it runs into the setup log', () => {
  const now = T0 + 3 * 24 * H;
  const h = { prep() {}, positions: () => [], walk() {}, equity: () => 1000, account: () => ({ start: 1000, cash: 1000, pos: {} }),
    step: T => ({ closed: [], scan: { cands: [{ b: 'NVDA', side: 'L', took: false, skip: 'regime' }] },
      zones: [{ s: 'NVDAUSDT', side: 'L', tf: '15m', kind: 'FVG', lo: 99, hi: 99.5, entry: 99.3, stop: 98.8, target: 101 }], opened: [] }) };
  const s = { ...freshState(), smc: { acct: null, lastStep: now - 3 * M5, trades: [], decisions: [] } };
  smcCycle(s, { t: now, universe: { watch: ['NVDAUSDT'] }, bars: { NVDAUSDT: flat(10) }, funding: {} }, { h }, { now });
  assert.equal(s.setups.length, 1);
  assert.equal(s.setups[0].seenAt, now - 2 * M5);
  assert.equal(s.setups[0].skip, 'regime');
});

test('the sandboxed SMC core reports its in-zone reads and new positions per step (vendor unchanged)', async () => {
  const { h } = await makeCore(await smcSource(), { symbols: [{ symbol: 'NVDAUSDT', status: 'TRADING', contractType: 'PERPETUAL', quoteAsset: 'USDT', baseAsset: 'NVDA', underlyingSubType: ['STOCK'] }] });
  h.prep(SMC_CFG, SMC_ADJ, null);
  const ones = Array.from({ length: 4 * 24 * 60 }, (_, i) => ({ t: T0 + (i + 1) * MIN, o: 100, h: 100.1, l: 99.9, c: 100, q: 1e4, tb: 5e3 }));
  const D = framesFrom1m(ones), T = T0 + 4 * 24 * H, v = viewAt(D, T);
  const out = h.step(T, { NVDAUSDT: { k: v.k, h: v.h, tk: { last: v.last, pct: 1, qv: 5e6 } } }, { NVDAUSDT: { side: 'G', t0: T, px0: v.last, pct0: 1, lastTop: T, rank: 1 } }, {});
  assert.ok(Array.isArray(out.zones));
  assert.ok(Array.isArray(out.opened));
});

test('Fred: a plan cancelled without a fill (a replaced draft) is not a setup; an already-logged one is dropped with its eval', async () => {
  const { lessons } = await import('../core/evaluate.mjs');
  const s = freshState();
  const plan = { id: 'a-b-c', symbol: 'CRCLUSDT', direction: -1, entry: 50.7, stop: 52, target: 48.4, createdAt: T0, status: 'pending' };
  s.fred.plans = [plan];
  recordSetups(s, { now: T0 + 5 * MIN });
  assert.equal(s.setups.length, 1);
  s.setups[0].eval = { at: T0 + DAY_, start: T0, outcome: 'sl', r: -1, codes: ['CLEAN_LOSS'], partial: false };
  // Fred moved his marks before any fill: the plan is cancelled 'replaced' and a new one takes its place.
  Object.assign(plan, { status: 'cancelled', reason: 'replaced', cancelledAt: T0 + H_ });
  s.fred.plans.push({ ...plan, id: 'd-e-f', status: 'pending', createdAt: T0 + H_, cancelledAt: undefined, reason: undefined });
  recordSetups(s, { now: T0 + H_ + 5 * MIN });
  assert.deepEqual(s.setups.map(x => x.id), ['d-e-f']);
  assert.equal(lessons(s.setups, { now: T0 + DAY_ }).rolling.fred.n, 0, 'the replaced draft is not in the lessons');
  // a cancelled plan that had filled (e.g. revived by FRED_REV) stays a setup
  s.fred.plans.push({ ...plan, id: 'g-h-i', status: 'cancelled', fillAt: T0 + 2 * H_ });
  recordSetups(s, { now: T0 + 3 * H_ });
  assert.deepEqual(s.setups.map(x => x.id), ['d-e-f', 'g-h-i']);
});
