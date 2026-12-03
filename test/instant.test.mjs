import assert from 'node:assert/strict';
import test from 'node:test';
import { freshState, normalize } from '../core/desk.mjs';
import { closeManual, trackFred } from '../core/fred.mjs';
import { applyInstant, instantPass, pickInstant } from '../core/instant.mjs';
import { MIN } from '../core/pmr.mjs';
import { pmrId, recordSetups } from '../core/setups.mjs';

const H = 60 * MIN, T0 = Date.parse('2026-11-23T15:00:00Z'), AT = T0 + 30_000;
const marks = [
  { id: 'e1', type: 'en', t1: T0, p1: 100, at: AT }, { id: 's1', type: 'sl', t1: T0, p1: 99, at: AT }, { id: 't1', type: 'tp', t1: T0, p1: 102, at: AT }];
const bars = path => path.map(([l, h], i) => ({ t: T0 + i * MIN, o: (l + h) / 2, h, l, c: (l + h) / 2 }));
// Binance-style 1m kline rows from startTime, recording each request.
const klines = reqs => async (path, { startTime }) => {
  reqs.push({ path, startTime });
  return Array.from({ length: 1500 }, (_, i) => { const o = startTime + i * MIN; return [o, 100.5, 101, 100.5, 100.8, 10, o + MIN - 1, 1000, 5, 5, 500, 0]; });
};
const fail = async () => { throw new Error('HTTP 429'); };

// Fred's long filled on the third minute (low 99.9), logged as a setup, then closed by hand at 100.6 (我平咗倉).
function closedPlan({ log = true } = {}) {
  const s = normalize(freshState());
  s.marks = { NVDAUSDT: marks };
  trackFred(s, { NVDAUSDT: bars([[100.5, 101], [100.6, 101], [99.9, 100.4]]) }, { now: T0 + 3 * MIN });
  if (log) recordSetups(s, { now: T0 + 3 * MIN });
  const p = s.fred.plans[0];
  assert.equal(p.status, 'filled');
  assert.equal(closeManual(s, p.id, { price: 100.6, at: T0 + 5 * MIN, now: T0 + 6 * MIN }), true);
  return s;
}

test('instant: closing a plan → the next cycle picks it and stores a partial review; one item per cycle', async () => {
  const base = closedPlan(), now = T0 + 10 * MIN, id = base.fred.plans[0].id;
  assert.deepEqual(pickInstant(base, now), { kind: 'review', id, exitAt: T0 + 5 * MIN });
  const next = structuredClone(base), reqs = [];
  const res = await instantPass(base, next, { now, get: klines(reqs) });
  assert.equal(res.kind, 'review');
  const rv = next.fred.plans[0].review;
  assert.ok(rv && !rv.error, rv?.error);
  assert.equal(rv.partial, true, 'before exit + 24 h');
  assert.equal(rv.at, now);
  // cap: the same cycle left the setup's evaluation alone
  assert.equal(next.setups.find(x => x.id === id).eval, undefined);
  // next cycle: the setup of the closed plan gets its evaluation (his own exit), then nothing is left
  const n2 = structuredClone(next);
  assert.equal((await instantPass(next, n2, { now: now + 5 * MIN, get: klines([]) })).kind, 'eval');
  const e = n2.setups.find(x => x.id === id).eval;
  assert.ok(e && !e.error, e?.error);
  assert.deepEqual([e.outcome, e.exitAt], ['closed', T0 + 5 * MIN]);
  assert.equal(pickInstant(n2, now + 10 * MIN), null);
  assert.equal(await instantPass(n2, structuredClone(n2), { now: now + 10 * MIN, get: fail }), null, 'nothing to do: no fetch');
});

test('instant: a failed fetch is stored and retried after 30 min; never rejects', async () => {
  const base = closedPlan({ log: false }), now = T0 + 10 * MIN, next = structuredClone(base);
  const res = await instantPass(base, next, { now, get: fail });
  assert.deepEqual(next.fred.plans[0].review, { at: now, error: 'HTTP 429' });
  assert.equal(res.result.error, 'HTTP 429');
  assert.equal(pickInstant(next, now + 29 * MIN), null);
  assert.equal(pickInstant(next, now + 30 * MIN)?.kind, 'review');
  await instantPass(next, next, { now: now + 30 * MIN, get: klines([]) });
  assert.ok(next.fred.plans[0].review.partial && !next.fred.plans[0].review.error);
});

test('instant: a PMR / SMC setup whose trade closed after its last evaluation; newest exit first', () => {
  const s = normalize(freshState()), now = T0 + 10 * H, id = pmrId('MUUSDT', T0 - 2 * H, T0 - H);
  s.setups = [{ id, source: 'pmr', symbol: 'MUUSDT', direction: 1, entry: 10, stop: 9, target: 12, poiAt: T0 - H, seenAt: T0 },
    { id: 'smc|AUSDT|5', source: 'smc', symbol: 'AUSDT', direction: 1, entry: 10, stop: 9, target: 12, seenAt: T0, eval: { at: T0 + 9 * H, outcome: 'tp', codes: [] } }];
  s.trades = [{ id: 'x', symbol: 'MUUSDT', exitAt: T0 + 2 * H, plan: { pattern: { t: T0 - 2 * H }, poi: { knownAt: T0 - H } } }];
  s.smc = { trades: [{ id: 'smc|AUSDT|5', exitAt: T0 + 3 * H }] };
  assert.deepEqual(pickInstant(s, now), { kind: 'eval', id, exitAt: T0 + 2 * H }, 'the SMC setup was graded after its close');
  s.setups[1].eval.at = T0 + H; // graded before the close → due, and its exit is newer
  assert.equal(pickInstant(s, now).id, 'smc|AUSDT|5');
  // a failed refresh of a good evaluation waits 30 min
  assert.equal(applyInstant(s, { kind: 'eval', id: 'smc|AUSDT|5', result: { at: now, error: 'HTTP 429' } }), true);
  assert.equal(s.setups[1].eval.outcome, 'tp');
  assert.equal(pickInstant(s, now + MIN).id, id);
  assert.equal(pickInstant(s, now + 30 * MIN).id, 'smc|AUSDT|5');
  assert.equal(applyInstant(s, { kind: 'eval', id: 'gone', result: { at: now } }), false);
});

test('instant: a retried driver step (update() conflict) reuses the memoized result, no second fetch', async () => {
  const base = closedPlan({ log: false }), now = T0 + 10 * MIN, memo = new Map(), reqs = [];
  const a = await instantPass(base, structuredClone(base), { now, get: klines(reqs), memo });
  const n = reqs.length;
  assert.ok(n > 0);
  const next = structuredClone(base), b = await instantPass(base, next, { now, get: klines(reqs), memo });
  assert.equal(reqs.length, n, 'no fetch on the retry');
  assert.deepEqual(b, a);
  assert.ok(next.fred.plans[0].review.partial, 'applied onto the retry copy');
});

test('instant: a fetch slower than the time budget is skipped (nothing applied, nothing memoized)', async () => {
  const base = closedPlan({ log: false }), memo = new Map(), next = structuredClone(base);
  const slow = () => new Promise(r => setTimeout(() => r([]), 200));
  assert.equal(await instantPass(base, next, { now: T0 + 10 * MIN, get: slow, memo, budget: 20 }), null);
  assert.equal(next.fred.plans[0].review, undefined);
  assert.equal(memo.size, 0);
});

test('instant: errors are retried only within 7 days of the exit', () => {
  const s = closedPlan(), exit = s.fred.plans[0].exitAt, id = s.fred.plans[0].id;
  s.fred.plans[0].review = { at: exit + MIN, error: 'HTTP 429' };
  s.setups.find(x => x.id === id).eval = { at: exit + MIN, error: 'HTTP 429' };
  assert.equal(pickInstant(s, exit + 6 * 24 * H)?.id, id);
  assert.equal(pickInstant(s, exit + 7 * 24 * H + MIN), null);
});
