// Nightly evaluator (GitHub Actions `evaluate.yml`, 22:30 UTC after the US close, plus manual dispatch). Grades the setup log
// (core/evaluate.mjs), reviews Fred's closed plans / resolved Past setups (core/review.mjs reviewTrade; this replaced the
// per-cycle 24 h review), recomputes state.lessons, and writes once. Record only: never touches orders, positions or rules.
// State comes from the private data repo (DATA_TOKEN, DATA_REPO, DATA_BRANCH) or local files (STATE_IN / STATE_OUT).
import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { DEFAULT_CFG } from '../core/desk.mjs';
import { evaluateGroup, mergeEvals, pickEval, setupPlan, setupSource } from '../core/evaluate.mjs';
import { store, update } from '../core/github.mjs';
import { MIN } from '../core/pmr.mjs';
import { analyzeTrade, applyReview, pickReview } from '../core/review.mjs';
import { withReviewMarks } from '../core/reviewmarks.mjs';
import { recordSetups } from '../core/setups.mjs';

const H = 60 * MIN, DAY = 24 * H;
const REVIEWS_MAX = 200;

// Evaluate on a read copy, one (symbol, source) fetch after another; returns { evals, reviews, apply(fresh) }. Never throws
// for one setup or one review: its failure is recorded as { at, error }.
export async function runEvaluations(prev, { now = Date.now(), get, log = () => {} } = {}) {
  const state = structuredClone(prev ?? {}), cfg = { ...DEFAULT_CFG, ...(state.cfg ?? {}) };
  recordSetups(state, { now }); // Fred's plans / Past setups not mirrored yet (idempotent by id)
  const groups = new Map();
  for (const s of pickEval(state, now)) {
    const source = setupSource(s, cfg), key = `${s.symbol}|${source}`;
    if (!groups.has(key)) groups.set(key, { symbol: s.symbol, source, items: [] });
    groups.get(key).items.push({ s, plan: setupPlan(state, s) });
  }
  const evals = new Map();
  // one fetch per symbol / source: up to start + 8 d, or Fred's real exit + 24 h when his plan closed later
  for (const { symbol, source, items } of groups.values())
    for (const [id, e] of await evaluateGroup(state, cfg, symbol, source, items, { now, get })) evals.set(id, e);
  // Fred's trade reviews: every new closed plan / resolved Past setup (partial before exit + 24 h) and last night's partial
  // ones (pickReview), one after another; an item reviewed or failed in this run is not picked again in it.
  const reviews = [];
  for (let it, i = 0; i < REVIEWS_MAX && (it = pickReview(state, now)); i++) {
    const rv = withReviewMarks(state, it.id, await analyzeTrade(state, it, { now, get }));
    applyReview(state, it.id, rv);
    reviews.push([it.id, rv]);
  }
  const bad = [...evals.values()].filter(e => e.error).length;
  log(`evaluated ${evals.size} setups (${bad} errors) in ${groups.size} fetches; ${reviews.length} trade reviews`);
  return {
    evals, reviews,
    // On the fresh copy: mirror Fred's setups, merge by id (another writer's new setups stay), reviews, then lessons.
    apply(fresh) {
      recordSetups(fresh, { now });
      for (const [id, rv] of reviews) applyReview(fresh, id, rv);
      return mergeEvals(fresh, evals, now);
    },
  };
}

// One line: setups logged per source and the seenAt span they cover, then counts by outcome (incl. waiting = partial) and
// the top code per source (rolling 30 d).
export function summary(state) {
  const S = state.setups ?? [], seen = S.map(s => s.seenAt).filter(Number.isFinite);
  const span = seen.length ? ((Math.max(...seen) - Math.min(...seen)) / DAY).toFixed(1) : '0';
  const L = state.lessons, src = ['pmr', 'smc', 'fred'].map(k => { const r = L.rolling[k], o = r.outcomes;
    return `${k} n ${r.n} tp ${o.tp} sl ${o.sl} open ${o.open} nofill ${o.nofill} closed ${o.closed ?? 0} waiting ${o.waiting}${r.top[0] ? ` top ${r.top[0].code} ${r.top[0].n}` : ''}`; });
  return `setups ${['pmr', 'smc', 'fred'].map(k => `${k} ${S.filter(s => s.source === k).length}`).join(' ')} over ${span} d; lessons (30 d): ${src.join(' | ')}`;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const env = process.env, now = Date.now(), log = s => console.log(s);
  if (env.STATE_IN || env.STATE_OUT) {
    const prev = env.STATE_IN ? JSON.parse(await readFile(env.STATE_IN, 'utf8').catch(() => '{}')) : {};
    const next = (await runEvaluations(prev, { now, log })).apply(structuredClone(prev));
    if (env.STATE_OUT) await writeFile(env.STATE_OUT, JSON.stringify(next, null, 1));
    console.log(summary(next));
  } else {
    if (!env.DATA_TOKEN) throw new Error('Set DATA_TOKEN (fine-grained token, Contents read/write on the data repo only).');
    const st = store({ token: env.DATA_TOKEN, repo: env.DATA_REPO || 'fredyu1996/aster-desk-data', branch: env.DATA_BRANCH || 'stocks-state' });
    const { state } = await st.read();
    if (!state) throw new Error('no state on the data branch');
    const work = await runEvaluations(state, { now, log });
    const res = await update(st, fresh => fresh ? work.apply(fresh) : null);
    console.log(res.skipped ? 'no state; nothing written' : summary(res.state));
  }
}
