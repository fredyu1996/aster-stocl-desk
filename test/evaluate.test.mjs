import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_CFG } from '../core/desk.mjs';
import { evaluateSetup, lessons, mergeEvals, pickEval } from '../core/evaluate.mjs';
import { MIN } from '../core/pmr.mjs';
import { atr1h } from '../core/review.mjs';
import { runEvaluations } from '../bot/evaluate.mjs';

const H = 60 * MIN, DAY = 24 * H, cfg = DEFAULT_CFG;
const T0 = Date.parse('2026-11-23T15:00:00Z'); // setup start (poiAt)
const NOW = T0 + 3 * DAY;
// 1m bar by open time, t = close time
const bar = (open, l, h, c = (l + h) / 2) => ({ t: open + MIN, o: (l + h) / 2, h, l, c });
// T0 − 2 d → T0 + 3 d at 100.5–101 (1h ATR 0.5), overrides { openTime: [l, h, c?] }
function series(over = {}) {
  const out = [];
  for (let t = T0 - 48 * H; t < T0 + 72 * H; t += MIN) out.push(over[t] ? bar(t, ...over[t]) : bar(t, 100.5, 101));
  return out;
}
const hour = (over, open, l, h, c) => { for (let i = 0; i < 60; i++) over[open + i * MIN] = [l, h, c]; return over; };
// PMR long: zone 99.6–100.4 (bull FVG), entry 100, stop 99.5, target 102 (risk 0.5, 4R).
const LONG = { id: 'pmr|X|1|2', source: 'pmr', symbol: 'XUSDT', direction: 1, zone: { type: 'fvg', lo: 99.6, hi: 100.4, tf: '15m' },
  entry: 100, stop: 99.5, target: 102, poiAt: T0, seenAt: T0 + 5 * MIN };
// Mirror around 100 (price p → 200 − p): a long case becomes the same short case.
const m = p => 200 - p;
const mirrorSetup = s => ({ ...s, direction: -s.direction, entry: m(s.entry), stop: m(s.stop), target: m(s.target),
  zone: s.zone && { ...s.zone, lo: m(s.zone.hi), hi: m(s.zone.lo) } });
const mirrorBars = bars => bars.map(b => ({ t: b.t, o: m(b.o), h: m(b.l), l: m(b.h), c: m(b.c) }));
const mirrorMarks = ms => ms.map(x => ({ ...x, p1: m(x.p1), ...(x.p2 != null ? { p2: m(x.p2) } : {}) }));
// Evaluate a long case and its mirrored short; both must give the same codes.
function both(over, setup = LONG, opts = {}) {
  const bars = series(over), L = evaluateSetup(setup, bars, { cfg, now: NOW, ...opts });
  const S = evaluateSetup(mirrorSetup(setup), mirrorBars(bars), { cfg, now: NOW, ...opts, marks: mirrorMarks(opts.marks ?? []) });
  assert.deepEqual(S.codes, L.codes, 'short mirrors long');
  assert.equal(S.outcome, L.outcome);
  return L;
}

test('NEVER_RETURNED: price never came back to the zone, then went to TP', () => {
  const e = both({ [T0 + 5 * H]: [100.6, 102.2] });
  assert.equal(e.outcome, 'nofill');
  assert.equal(e.filled, false);
  assert.deepEqual(e.codes, ['NEVER_RETURNED']);
  assert.match(e.notes[0], /100\.4/);
});

test('EDGE_TAP_NO_FILL: tapped the near edge, never reached the entry, then TP (the MU case)', () => {
  const e = both({ [T0 + 2 * H]: [100.3, 100.8], [T0 + 5 * H]: [100.6, 102.2] });
  assert.equal(e.outcome, 'nofill');
  assert.deepEqual(e.codes, ['EDGE_TAP_NO_FILL']);
  assert.equal(e.notes[0], '掂到 zone 邊 100.30，差入場 0.30%，冇入到就去咗 TP');
  // a tap without a TP afterwards is no diagnosis yet
  assert.deepEqual(both({ [T0 + 2 * H]: [100.3, 100.8] }).codes, []);
});

test('ZONE_BROKEN: a 1h close through the far edge (stopped by a real break)', () => {
  const e = both(hour({}, T0 + 2 * H, 99.0, 100.5, 99.3));
  assert.equal(e.outcome, 'sl');
  assert.deepEqual(e.codes, ['ZONE_BROKEN', 'CLEAN_LOSS']);
  assert.match(e.notes[0], /1h 收穿 zone 邊 99\.60/);
});

// A confirmed 1h swing low at 99.7 (0.2 above the stop) before the fill; fill T0 + 1 h; stopped T0 + 3 h; back up after.
const swingLow = () => hour(hour(hour({}, T0 - 6 * H, 100.4, 101), T0 - 5 * H, 99.7, 100.9), T0 - 4 * H, 100.4, 101);
const fillStop = (o = {}) => ({ ...o, [T0 + H]: [99.95, 100.6], [T0 + 3 * H]: [99.4, 100.6] });

test('STOP_IN_LIQUIDITY: stop within 0.5 ATR beyond a confirmed swing, then ≥ 1R back toward TP within 24 h (the CRCL case)', () => {
  const e = both(fillStop(swingLow()));
  assert.equal(e.outcome, 'sl');
  assert.deepEqual(e.codes, ['STOP_IN_LIQUIDITY']);
  assert.match(e.notes[0], /swing 99\.70/);
  // Fred's liq mark counts as liquidity too (drawn before the fill; auto marks never)
  const liq = { type: 'liq', p1: 99.65, at: T0 };
  assert.deepEqual(both(fillStop(), LONG, { marks: [liq] }).codes, ['STOP_IN_LIQUIDITY']);
  assert.deepEqual(both(fillStop(), LONG, { marks: [{ ...liq, auto: true }] }).codes, ['CLEAN_LOSS']);
  assert.deepEqual(both(fillStop(), LONG, { marks: [{ ...liq, at: T0 + 2 * H }] }).codes, ['CLEAN_LOSS'], 'drawn after the fill');
  // no reversal of 1R within 24 h → not liquidity, a clean loss
  const down = fillStop(swingLow());
  for (let t = T0 + 3 * H + MIN; t < T0 + 72 * H; t += MIN) down[t] = [99.0, 99.6];
  assert.deepEqual(both(down).codes, ['ZONE_BROKEN', 'CLEAN_LOSS']);
});

test('no look-ahead: a swing that forms after the fill is not liquidity; ATR only from bars <= fill', () => {
  const late = hour(hour(hour({}, T0 + 4 * H, 100.4, 101), T0 + 5 * H, 99.7, 100.9), T0 + 6 * H, 100.4, 101);
  late[T0 + H] = [99.95, 100.6]; late[T0 + 8 * H] = [99.4, 100.6];
  assert.deepEqual(both(late).codes, ['CLEAN_LOSS']);
  const bars = series(fillStop()), e = evaluateSetup(LONG, bars, { cfg, now: NOW });
  assert.equal(e.atr, atr1h(bars, e.fillAt));
  const wide = series(hour(fillStop(), T0 + 5 * H, 90, 110, 100));
  assert.equal(evaluateSetup(LONG, wide, { cfg, now: NOW }).atr, e.atr, 'a wide hour after the fill changes nothing');
});

test('only bars from 4 d before the start count: an older swing is not liquidity, whatever the caller fetched', () => {
  const older = (swingOpen) => { const out = [];
    for (let t = T0 - 6 * DAY; t < T0 - 48 * H; t += MIN) out.push(t >= swingOpen && t < swingOpen + H ? bar(t, 99.7, 100.9) : bar(t, 100.4, 101)); return out; };
  assert.deepEqual(evaluateSetup(LONG, [...older(T0 - 5 * DAY), ...series(fillStop())], { cfg, now: NOW }).codes, ['CLEAN_LOSS']);
  assert.deepEqual(evaluateSetup(LONG, [...older(T0 - 3 * DAY), ...series(fillStop())], { cfg, now: NOW }).codes, ['STOP_IN_LIQUIDITY']);
});

test('STOP_TOO_TIGHT_HUNT: stopped, ≤ 1 ATR past the stop, then TP within 24 h', () => {
  const e = both({ [T0 + H]: [99.95, 100.6], [T0 + 3 * H]: [99.4, 100.6], [T0 + 6 * H]: [100.6, 102.1] });
  assert.equal(e.outcome, 'sl');
  assert.deepEqual(e.codes, ['STOP_TOO_TIGHT_HUNT']);
  assert.match(e.notes[0], /SL 太緊/);
  // a deep run (2.2 ATR past the stop) before TP is not a tight stop
  const deep = both({ [T0 + H]: [99.95, 100.6], [T0 + 3 * H]: [98.4, 100.6], [T0 + 6 * H]: [100.6, 102.1] });
  assert.deepEqual(deep.codes, ['CLEAN_LOSS']);
  assert.match(deep.notes[0], /行過 SL 2\.\d+ ATR 先去 TP → 唔係 SL 太緊，係方向 \/ timing/);
});

test('TARGET_TOO_FAR: ≥ 80 % of the TP distance, then stopped or back below the entry', () => {
  const e = both({ [T0 + H]: [99.95, 100.6], [T0 + 2 * H]: [100.6, 101.7], [T0 + 3 * H]: [99.4, 100.6] });
  assert.equal(e.outcome, 'sl');
  assert.deepEqual(e.codes, ['TARGET_TOO_FAR']);
  assert.match(e.notes[0], /85%/);
  const open = both({ [T0 + H]: [99.95, 100.6], [T0 + 2 * H]: [100.6, 101.7], [T0 + 3 * H]: [99.8, 100.6] });
  assert.equal(open.outcome, 'open');
  assert.deepEqual(open.codes, ['TARGET_TOO_FAR']);
});

test('CLEAN_WIN / CLEAN_LOSS; r, MAE, MFE in R', () => {
  const w = both({ [T0 + H]: [99.95, 100.6], [T0 + 3 * H]: [100.6, 102.1] });
  assert.equal(w.outcome, 'tp');
  assert.deepEqual(w.codes, ['CLEAN_WIN']);
  assert.ok(w.r > 2.5 && w.r < 3.5, `net R ${w.r}`); // 4R gross, fees and exit slippage on the PMR cost model
  assert.ok(w.mfe > 3 && w.mae <= 0);
  assert.equal(w.exitAt, T0 + 3 * H + MIN);
  const l = both({ [T0 + H]: [99.95, 100.6], [T0 + 3 * H]: [98.4, 100.6] });
  assert.deepEqual(l.codes, ['CLEAN_LOSS']);
  assert.ok(l.r < -0.95 && l.r > -1.2, `net R ${l.r}`);
});

test('fill: limit at the entry from the start; PMR from poiAt, else seenAt; a TP touch before the fill ends the wait', () => {
  // touched before poiAt: ignored
  assert.equal(evaluateSetup(LONG, series({ [T0 - H]: [99.9, 100.6] }), { cfg, now: NOW }).filled, false);
  // 0.05 % above the entry: no fill for PMR / SMC (limit only)
  assert.equal(evaluateSetup(LONG, series({ [T0 + H]: [100.05, 100.6] }), { cfg, now: NOW }).filled, false);
  const e = evaluateSetup(LONG, series({ [T0 + H]: [99.95, 100.6] }), { cfg, now: NOW });
  assert.deepEqual([e.filled, e.fillAt, e.fillType, e.fill], [true, T0 + H + MIN, 'limit', 100]);
  // without poiAt the start is seenAt
  const { poiAt, ...noPoi } = LONG;
  assert.equal(evaluateSetup({ ...noPoi, seenAt: T0 + 2 * H }, series({ [T0 + H]: [99.95, 100.6] }), { cfg, now: NOW }).filled, false);
  // TP first, then a pullback to the entry: the setup is over, no fill
  const late = evaluateSetup(LONG, series({ [T0 + H]: [100.6, 102.2], [T0 + 3 * H]: [99.9, 100.6] }), { cfg, now: NOW });
  assert.equal(late.outcome, 'nofill');
  // SMC starts at seenAt
  const smc = { ...LONG, id: 'smc|X|1', source: 'smc', poiAt: undefined, seenAt: T0 + 2 * H };
  assert.equal(evaluateSetup(smc, series({ [T0 + H]: [99.95, 100.6] }), { cfg, now: NOW }).filled, false);
  assert.equal(evaluateSetup(smc, series({ [T0 + 3 * H]: [99.95, 100.6] }), { cfg, now: NOW }).fillAt, T0 + 3 * H + MIN);
});

const FRED = { id: 'a-b-c', source: 'fred', symbol: 'XUSDT', direction: 1, zone: null, entry: 100, stop: 99.5, target: 102, seenAt: T0, ref: { kind: 'plan', id: 'a-b-c' } };
const fredPlan = (o = {}) => ({ id: 'a-b-c', symbol: 'XUSDT', direction: 1, entry: 100, stop: 99.5, target: 102, activeAfter: T0, riskUnit: 0.58, status: 'pending', ...o });

test('fill: Fred\'s 0.1 % near-entry market rule; his own plan fill reused; his zone from his marks', () => {
  const near = evaluateSetup(FRED, series({ [T0 + H]: [100.05, 100.6] }), { cfg, now: NOW, plan: fredPlan() });
  assert.equal(near.filled, true);
  assert.equal(near.fillType, 'market');
  assert.ok(near.fill > 100.1 && near.fill < 100.2);
  // his plan's own fill is reused even where the bars would not fill it
  const own = evaluateSetup(FRED, series(), { cfg, now: NOW, plan: fredPlan({ status: 'filled', fill: 100.07, fillType: 'market', fillAt: T0 + 30 * MIN }) });
  assert.deepEqual([own.filled, own.fillAt, own.fill, own.fillType], [true, T0 + 30 * MIN, 100.07, 'market']);
  // zone from his bull FVG drawn before the start (the MU case: edge tap at 0.3 %, then TP)
  const fvg = { type: 'fvg', dir: 'bull', p1: 100.4, p2: 99.6, at: T0 - H, t1: T0 - 5 * H, tf: '15m' };
  const mu = evaluateSetup(FRED, series({ [T0 + 2 * H]: [100.3, 100.8], [T0 + 5 * H]: [100.6, 102.2] }), { cfg, now: NOW, plan: fredPlan(), marks: [fvg] });
  assert.deepEqual(mu.codes, ['EDGE_TAP_NO_FILL']);
  assert.deepEqual(evaluateSetup(FRED, series({ [T0 + 2 * H]: [100.3, 100.8], [T0 + 5 * H]: [100.6, 102.2] }), { cfg, now: NOW, plan: fredPlan(), marks: [{ ...fvg, at: T0 + H }] }).codes,
    ['NEVER_RETURNED'], 'a zone drawn after the start does not count');
  // a Past setup starts at its miss T
  const past = { ...FRED, id: 'past-1', ref: { kind: 'past', id: 'past-1' }, seenAt: T0 + 2 * DAY };
  assert.equal(evaluateSetup(past, series({ [T0 + H]: [99.95, 100.6] }), { cfg, now: NOW, plan: { ...fredPlan(), id: 'past-1', miss: { T: T0 } } }).filled, true);
});

test('partial: a stop graded before exit + 24 h is re-graded next night (no frozen CLEAN_LOSS)', () => {
  const over = { [T0 + H]: [99.95, 100.6], [T0 + 3 * H]: [99.4, 100.6], [T0 + 6 * H]: [100.6, 102.1] };
  const early = evaluateSetup(LONG, series(over), { cfg, now: T0 + 4 * H });
  assert.deepEqual([early.outcome, early.partial, early.codes], ['sl', true, []]);
  const st = { setups: [{ ...LONG, eval: early }] };
  assert.equal(pickEval(st, NOW).length, 1, 're-picked');
  const later = evaluateSetup(LONG, series(over), { cfg, now: NOW });
  assert.deepEqual([later.partial, later.codes], [false, ['STOP_TOO_TIGHT_HUNT']]);
});

test('partial: no NEVER_RETURNED while a no-fill is young and has no TP; final after 7 d; open is partial inside the window', () => {
  const young = evaluateSetup(LONG, series(), { cfg, now: NOW });
  assert.deepEqual([young.outcome, young.partial, young.codes], ['nofill', true, []]);
  const old = evaluateSetup(LONG, series(), { cfg, now: T0 + 8 * DAY });
  assert.deepEqual([old.partial, old.codes], [false, ['NEVER_RETURNED']]);
  assert.equal(evaluateSetup(LONG, series({ [T0 + H]: [99.95, 100.6] }), { cfg, now: NOW }).partial, true);
});

test('no bars after the start / no start: an error, not a believable no-fill', () => {
  assert.throws(() => evaluateSetup(LONG, [], { cfg, now: NOW }), /no bars/);
  assert.throws(() => evaluateSetup(LONG, series().filter(b => b.t < T0), { cfg, now: NOW }), /no bars/);
  assert.throws(() => evaluateSetup({ ...LONG, poiAt: undefined, seenAt: undefined }, series(), { cfg, now: NOW }), /no start/);
});

test('one 1m bar touching both the entry and TP: no fill, no NEVER_RETURNED, an ambiguity note', () => {
  const e = both({ [T0 + 2 * H]: [99.9, 102.2] });
  assert.deepEqual([e.outcome, e.partial, e.codes], ['nofill', false, []]);
  assert.equal(e.notes[0], '同一支 1m bar 掂晒 entry 同 TP，分唔到先後');
});

test('ZONE_BROKEN only on a stop; TARGET_TOO_FAR MFE from bars after the fill bar', () => {
  // filled, a 1h close under the far edge (99.6) without the stop (99.5): open, no ZONE_BROKEN
  const open = both(hour({ [T0 + H]: [99.95, 100.6] }, T0 + 2 * H, 99.52, 100.5, 99.55));
  assert.equal(open.outcome, 'open');
  assert.ok(!open.codes.includes('ZONE_BROKEN'));
  // 85 % reached only on the fill bar itself (order unknown) → not TARGET_TOO_FAR
  assert.deepEqual(both({ [T0 + H]: [99.95, 101.7], [T0 + 3 * H]: [99.4, 100.6] }).codes, ['CLEAN_LOSS']);
});

test('window: at most 7 d after the start and never past now; open / nofill until then', () => {
  const e = evaluateSetup(LONG, series({ [T0 + H]: [99.95, 100.6] }), { cfg, now: T0 + 2 * H });
  assert.equal(e.outcome, 'open');
  assert.equal(e.at, T0 + 2 * H);
});

const ev = (source, outcome, codes, at = NOW, seenAt = NOW - DAY) => ({ id: `${source}-${Math.random()}`, source, seenAt, eval: { at, outcome, codes } });

test('lessons: per source counts, top 3 codes with rate and n, small under 10, Cantonese points; night vs rolling 30 d', () => {
  const setups = [
    ...Array.from({ length: 5 }, () => ev('pmr', 'nofill', ['EDGE_TAP_NO_FILL'])),
    ...Array.from({ length: 3 }, () => ev('pmr', 'sl', ['STOP_IN_LIQUIDITY'])),
    ...Array.from({ length: 2 }, () => ev('pmr', 'tp', ['CLEAN_WIN'])),
    ev('pmr', 'sl', ['CLEAN_LOSS']),
    ev('pmr', 'nofill', ['NEVER_RETURNED'], NOW - 3 * DAY, NOW - 5 * DAY), // rolling only (evaluated 3 d ago)
    ev('pmr', 'tp', ['CLEAN_WIN'], NOW - 40 * DAY, NOW - 40 * DAY), // older than 30 d: neither
    ev('smc', 'sl', ['CLEAN_LOSS']),
    { ...ev('pmr', 'sl', ['STOP_TOO_TIGHT_HUNT']), eval: { at: NOW, outcome: 'sl', codes: ['STOP_TOO_TIGHT_HUNT'], partial: true } }, // waiting: outcomes only
    { id: 'err', source: 'fred', seenAt: NOW, eval: { at: NOW, error: 'no bars' } }, // errors ignored
  ];
  const L = lessons(setups, { now: NOW });
  assert.equal(L.at, NOW);
  const p = L.night.pmr;
  assert.equal(p.n, 11);
  assert.deepEqual(p.outcomes, { tp: 2, sl: 4, open: 0, nofill: 5, closed: 0, waiting: 1 });
  assert.deepEqual(p.top, [{ code: 'EDGE_TAP_NO_FILL', n: 5, rate: 0.455 }, { code: 'STOP_IN_LIQUIDITY', n: 3, rate: 0.273 }, { code: 'CLEAN_WIN', n: 2, rate: 0.182 }]);
  assert.equal(p.small, false);
  assert.equal(p.points.length, 3);
  assert.match(p.points[0], /11 個入面 5 個（45%）/);
  assert.equal(L.rolling.pmr.n, 12);
  assert.equal(L.rolling.pmr.codes.NEVER_RETURNED, 1);
  assert.equal(L.night.smc.small, true);
  assert.match(L.night.smc.points[0], /樣本太細/);
  assert.deepEqual([L.night.fred.n, L.night.fred.points], [0, []]);
});

test('pickEval: new, partial, errors under 7 d; mergeEvals onto a fresh copy keeps other writers\' setups', () => {
  const st = { setups: [
    { id: 'new', seenAt: NOW - 20 * DAY },
    { id: 'open', seenAt: NOW - 6 * DAY, eval: { at: 1, outcome: 'open', codes: [], partial: true } },
    { id: 'old-open', seenAt: NOW - 8 * DAY, eval: { at: 1, outcome: 'nofill', codes: [] } },
    { id: 'done', seenAt: NOW - DAY, eval: { at: 1, outcome: 'tp', codes: ['CLEAN_WIN'] } },
    { id: 'err', seenAt: NOW - DAY, eval: { at: 1, error: 'HTTP 429' } },
    { id: 'late-stop', seenAt: NOW - 9 * DAY, eval: { at: 1, outcome: 'sl', codes: [], partial: true } }] };
  assert.deepEqual(pickEval(st, NOW).map(s => s.id), ['new', 'open', 'err', 'late-stop'], 'a partial is re-picked whatever its age');
  const fresh = structuredClone(st);
  fresh.setups.push({ id: 'other-writer', seenAt: NOW });
  const good = { at: NOW, outcome: 'tp', codes: ['CLEAN_WIN'] };
  mergeEvals(fresh, new Map([['new', good], ['done', { at: NOW, error: 'HTTP 429' }], ['gone', good]]), NOW);
  assert.deepEqual(fresh.setups.map(s => s.id), ['new', 'open', 'old-open', 'done', 'err', 'late-stop', 'other-writer']);
  assert.deepEqual(fresh.setups[0].eval, good);
  assert.equal(fresh.setups[3].eval.outcome, 'tp', 'an error never replaces a good evaluation');
  assert.ok(fresh.lessons.rolling);
});

// Binance-style 1m mark rows; every bar 100.5–101 except one TP bar.
const klines = reqs => async (path, { symbol, startTime }) => {
  reqs.push({ path, symbol, startTime });
  return Array.from({ length: 1500 }, (_, i) => { const o = startTime + i * MIN, tp = o === T0 + 5 * H;
    return [o, 100.7, tp ? 102.2 : 101, 100.5, 100.8, 0, o + MIN - 1, 0, 0, 0, 0, 0]; });
};

test('runEvaluations: sequential fetch per symbol, evals applied onto a fresh copy, Fred reviews, never throws', async () => {
  const prev = { cfg: { ...DEFAULT_CFG, pmrSource: 'mark' }, marks: {}, fred: { plans: [], past: [] }, setups: [LONG, { ...LONG, id: 'bad', symbol: 'BADUSDT' }] };
  const reqs = [], get = async (path, q) => { if (q.symbol === 'BADUSDT') throw new Error('HTTP 429'); return klines(reqs)(path, q); };
  const work = await runEvaluations(prev, { now: NOW, get });
  assert.ok(reqs.every(q => q.path.includes('markPrice')));
  assert.deepEqual(reqs.map(q => q.startTime), [...reqs.map(q => q.startTime)].sort((a, b) => a - b));
  const fresh = structuredClone(prev);
  fresh.setups.push({ id: 'cycle-new', source: 'smc', seenAt: NOW });
  const next = work.apply(fresh);
  const byId = Object.fromEntries(next.setups.map(s => [s.id, s]));
  assert.deepEqual(byId[LONG.id].eval.codes, ['NEVER_RETURNED']);
  assert.equal(byId.bad.eval.error, 'HTTP 429');
  assert.ok(byId['cycle-new'] && !byId['cycle-new'].eval);
  assert.equal(next.lessons.night.pmr.n, 1);
});

test("Fred's closed plans keep their own fill / exit / R: a manual close is never re-walked to TP / SL", () => {
  // He closed at 100.8 two hours in; the bars later reach TP (102.2) and would have made it a win.
  const bars = series({ [T0 + 5 * H]: [100.6, 102.2] });
  const closed = fredPlan({ status: 'closed', reason: 'manual', fill: 100, fillType: 'limit', fillAt: T0 + 30 * MIN, exit: 100.8, exitAt: T0 + 2 * H, r: 1.37, mae: null, mfe: null });
  const e = evaluateSetup(FRED, bars, { cfg, now: NOW, plan: closed });
  assert.deepEqual([e.outcome, e.filled, e.fill, e.fillAt, e.exitAt, e.r, e.partial], ['closed', true, 100, T0 + 30 * MIN, T0 + 2 * H, 1.37, false]);
  assert.ok(e.mae <= 0 && e.mfe > 0, 'MAE / MFE from the bars fill → his exit');
  assert.ok(!e.codes.includes('CLEAN_WIN'));
  // a won plan keeps its own exit and R even where these bars would stop it first
  const won = fredPlan({ status: 'won', fill: 100, fillAt: T0 + 30 * MIN, exit: 102, exitAt: T0 + 4 * H, r: 3.4, mae: -0.2, mfe: 4 });
  const w = evaluateSetup(FRED, series({ [T0 + 3 * H]: [99.4, 100.6] }), { cfg, now: NOW, plan: won });
  assert.deepEqual([w.outcome, w.exitAt, w.r, w.mae, w.mfe], ['tp', T0 + 4 * H, 3.4, -0.2, 4]);
  // closed outcomes are counted in the lessons
  assert.equal(lessons([{ id: 'x', source: 'fred', seenAt: NOW, eval: e }], { now: NOW }).night.fred.outcomes.closed, 1);
});

test('lessons: an SMC candidate linked as entered is not counted twice (its entry row counts)', () => {
  const entry = { ...ev('smc', 'tp', ['CLEAN_WIN']), id: 'smc|X|1' };
  const cand = { ...ev('smc', 'tp', ['CLEAN_WIN']), id: 'smc|X|L|1|2', entered: 'smc|X|1' };
  const L = lessons([entry, cand], { now: NOW });
  assert.equal(L.night.smc.n, 1);
  assert.equal(L.rolling.smc.outcomes.tp, 1);
});

test('evaluator summary line: setups per source, seenAt span in days, waiting count', async () => {
  const { summary } = await import('../bot/evaluate.mjs');
  const setups = [ev('pmr', 'tp', ['CLEAN_WIN'], NOW, NOW - 3 * DAY), ev('pmr', 'sl', [], NOW, NOW - DAY),
    { ...ev('smc', 'sl', []), eval: { at: NOW, outcome: 'sl', codes: [], partial: true } }];
  const line = summary({ setups, lessons: lessons(setups, { now: NOW }) });
  assert.match(line, /^setups pmr 2 smc 1 fred 0 over 2\.0 d; lessons \(30 d\): pmr n 2 tp 1 sl 1 .* waiting 0 .*\| smc n 0 .* waiting 1/);
});

// Flat 100.5–101 bars from T0 − 4 d to `to`, overrides { openTime: [l, h] }.
const longSeries = (to, over = {}) => { const out = [];
  for (let t = T0 - 4 * DAY; t < to; t += MIN) out.push(over[t] ? bar(t, ...over[t]) : bar(t, 100.5, 101));
  return out; };

test("pickEval: a Fred setup graded open while his plan ran is re-picked once the plan closes, then graded with his real exit / R", () => {
  const filled = fredPlan({ status: 'filled', fill: 100, fillAt: T0 + 30 * MIN });
  const open = evaluateSetup(FRED, longSeries(T0 + 10 * DAY), { cfg, now: T0 + 10 * DAY, plan: filled });
  assert.deepEqual([open.outcome, open.partial], ['open', false], 'past the 7-day window: final open');
  const st = { setups: [{ ...FRED, eval: open }], fred: { plans: [filled] } };
  assert.equal(pickEval(st, T0 + 11 * DAY).length, 0, 'still running: not re-picked');
  Object.assign(filled, { status: 'lost', exit: 99.45, exitAt: T0 + 12 * DAY, r: -1.05 });
  assert.equal(pickEval(st, T0 + 14 * DAY).length, 1, 'his plan closed: re-picked');
  const e = evaluateSetup(FRED, longSeries(T0 + 14 * DAY), { cfg, now: T0 + 14 * DAY, plan: filled });
  assert.deepEqual([e.outcome, e.exitAt, e.r, e.partial], ['sl', T0 + 12 * DAY, -1.05, false]);
  st.setups[0].eval = e;
  assert.equal(pickEval(st, T0 + 15 * DAY).length, 0, 'graded with his exit: not picked again');
});

test("a Fred exit past the 7-day window: MAE / MFE up to his exit; no stop codes without bars to exit + 24 h", () => {
  const lost = fredPlan({ status: 'lost', fill: 100, fillAt: T0 + 30 * MIN, exit: 99.45, exitAt: T0 + 9 * DAY, r: -1.05, mae: null, mfe: null });
  const dip = { [T0 + 8 * DAY + 12 * H]: [99.6, 100.6] }; // after the 7-day window, before his exit
  const full = evaluateSetup(FRED, longSeries(T0 + 11 * DAY, dip), { cfg, now: T0 + 20 * DAY, plan: lost });
  assert.equal(full.mae, Math.round((99.6 - 100) / 0.58 * 1e4) / 1e4, 'the dip on day 8.5 counts');
  assert.deepEqual(full.codes, ['CLEAN_LOSS']);
  // bars only to start + 8 d (the old fetch): no stop codes, final, a note says why
  const short = evaluateSetup(FRED, longSeries(T0 + 8 * DAY), { cfg, now: T0 + 20 * DAY, plan: lost });
  assert.deepEqual([short.outcome, short.r, short.codes, short.partial], ['sl', -1.05, [], false]);
  assert.match(short.notes.at(-1), /K 線/);
  // exit + 24 h not reached yet: partial
  assert.equal(evaluateSetup(FRED, longSeries(T0 + 9 * DAY + H), { cfg, now: T0 + 9 * DAY + H, plan: lost }).partial, true);
});

test("runEvaluations fetches up to Fred's real exit + 24 h when his plan closed after the 8-day span", async () => {
  const reqs = [], plan = fredPlan({ status: 'lost', fill: 100, fillAt: T0 + 30 * MIN, exit: 99.45, exitAt: T0 + 9 * DAY, r: -1.05 });
  const st = { cfg: {}, setups: [{ ...FRED }], fred: { plans: [plan], past: [] } };
  const { evals } = await runEvaluations(st, { now: T0 + 20 * DAY, get: klines(reqs) });
  const e = evals.get(FRED.id);
  assert.equal(e.exitAt, T0 + 9 * DAY);
  assert.deepEqual(e.codes, ['TARGET_TOO_FAR'], 'the setup fetch reached exit + 24 h, so the stop is diagnosed (the TP spike at T0 + 5 h)');
});
