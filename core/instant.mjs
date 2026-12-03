// Instant review at close (Fred, 2026-12-03: 「做完每一個trade 後,系統應該要自動即刻做review, 唔應該等到夜晚」). Each cycle the
// drivers (bot/run.mjs, the trading browser in ui/app.mjs) grade at most ONE item that closed since it was last graded: a Fred
// plan (won / lost / closed) without a review → reviewTrade (core/review.mjs analyzeTrade), or a setup (PMR / SMC / Fred) whose
// trade closed after its last evaluation → evaluateSetup (core/evaluate.mjs evaluateGroup). Own fetch, never rejects; an
// error is stored and retried after 30 min. Results are partial until exit + 24 h exactly as in the nightly evaluator, which
// keeps finalising them and computing the lessons. Record only: never touches orders, positions, rules or a trader.
import { DEFAULT_CFG } from './desk.mjs';
import { evaluateGroup, mergeEval, setupPlan, setupSource } from './evaluate.mjs';
import { isClosed } from './fred.mjs';
import { MIN } from './pmr.mjs';
import { analyzeTrade, applyReview } from './review.mjs';
import { pmrId } from './setups.mjs';

const RETRY = 30 * MIN, RETRY_DAYS = 7 * 24 * 60 * MIN; // errors retried after 30 min, only within 7 d of the exit (like pickEval)
export const INSTANT_BUDGET = 20_000; // a grading slower than this is skipped this cycle (the write must not wait)

// Exit time of the closed trade behind each setup id: PMR trades by their POI (pmrId), SMC trades by id (= the entry setup's
// id), Fred's closed plans by plan id.
function closedTrades(state) {
  const m = new Map();
  for (const t of state.trades ?? []) if (t.plan?.pattern?.t != null && t.plan?.poi?.knownAt != null && Number.isFinite(t.exitAt))
    m.set(pmrId(t.symbol, t.plan.pattern.t, t.plan.poi.knownAt), t.exitAt);
  for (const t of state.smc?.trades ?? []) if (Number.isFinite(t.exitAt)) m.set(t.id, t.exitAt);
  for (const p of state.fred?.plans ?? []) if (isClosed(p) && Number.isFinite(p.exitAt)) m.set(p.id, p.exitAt);
  return m;
}
const quiet = (r, now) => !(now - (r.refreshFailedAt ?? -Infinity) < RETRY);

// The one item to grade now, newest exit first (the nightly run sweeps any backlog): { kind: 'review' | 'eval', id, exitAt } or null.
export function pickInstant(state, now) {
  const due = [];
  for (const p of state?.fred?.plans ?? [])
    if (isClosed(p) && p.exitAt <= now && (!p.review || (p.review.error && now - p.review.at >= RETRY && now - p.exitAt < RETRY_DAYS))) due.push({ kind: 'review', id: p.id, exitAt: p.exitAt });
  const exits = closedTrades(state ?? {});
  for (const s of state?.setups ?? []) {
    const x = exits.get(s.id), e = s.eval;
    if (!(x <= now)) continue;
    if (!e || (e.error ? now - e.at >= RETRY && now - x < RETRY_DAYS : e.at < x && quiet(e, now))) due.push({ kind: 'eval', id: s.id, exitAt: x });
  }
  return due.sort((a, b) => b.exitAt - a.exitAt)[0] ?? null;
}

// Grades the picked item with its own fetch. Never rejects: { kind, id, result } (result.error on failure) or null.
export async function runInstant(state, pick, { now = Date.now(), get } = {}) {
  if (!pick) return null;
  try {
    if (pick.kind === 'review') {
      const p = state.fred.plans.find(x => x.id === pick.id);
      return { ...pick, result: await analyzeTrade(state, p, { now, get }) };
    }
    const s = state.setups.find(x => x.id === pick.id), cfg = { ...DEFAULT_CFG, ...(state.cfg ?? {}) };
    const evals = await evaluateGroup(state, cfg, s.symbol, setupSource(s, cfg), [{ s, plan: setupPlan(state, s) }], { now, get });
    return { ...pick, result: evals.get(s.id) };
  } catch (e) { return { ...pick, result: { at: now, error: String(e?.message ?? e) } }; }
}

// On the fresh copy (invariant 4): an error never replaces a good review / evaluation; an item gone meanwhile is skipped.
// Lessons are left to the nightly run.
export function applyInstant(state, res) {
  if (!res?.result) return false;
  if (res.kind === 'review') return applyReview(state, res.id, res.result);
  const s = state.setups?.find(x => x.id === res.id);
  if (s) mergeEval(s, res.result);
  return !!s;
}

// Run fn() once per key: a driver step that update() re-runs after a write conflict reuses the first result (`memo` = a Map
// living for one process run / refresh). A result of null is not kept.
export async function once(memo, key, fn) {
  if (memo?.has(key)) return memo.get(key);
  const v = await fn();
  if (v != null) memo?.set(key, v);
  return v;
}

// Driver step: pick from the state the cycle started from, grade (memoized by pick, within `budget` ms, else skipped this
// cycle), apply onto `next` (the state about to be written).
export async function instantPass(base, next, { now = Date.now(), get, memo, budget = INSTANT_BUDGET } = {}) {
  const pick = pickInstant(base, now);
  if (!pick) return null;
  const res = await once(memo, `${pick.kind}|${pick.id}`, () => {
    let timer;
    const late = new Promise(r => { timer = setTimeout(r, budget, null); timer.unref?.(); });
    return Promise.race([runInstant(base, pick, { now, get }), late]).finally(() => clearTimeout(timer));
  });
  if (res) applyInstant(next, res);
  return res;
}
