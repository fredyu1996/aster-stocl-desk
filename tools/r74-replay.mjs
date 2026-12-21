// R74 equivalence replay: proves the record-only fill evidence changes no trading behaviour versus `main`.
// Same input state + same captured market → step `now` minute by minute through real bars; each version (this checkout and a
// `main` worktree) runs bot/run.mjs's step() core — cycle() then withSmc() with a fresh SMC core — and its output is saved and
// reloaded (persistable + JSON round-trip) as the next input. After each minute the two states must be deep-equal once the
// R74 fields are removed. No orders anywhere: paper state only, public Aster REST only for the one-time market capture.
//
// One command (main worktree at ../aster-stocl-desk-main: `git worktree add ../aster-stocl-desk-main main`):
//   node tools/r74-replay.mjs --state <state.json> --market <market.json> [--from 2026-12-18T14:30Z] [--minutes 390]
//                             [--main ../aster-stocl-desk-main] [--out <last-branch-state.json>] [--fresh] [--inject]
// --market is captured from Aster (loadMarket + longer fetchBars) when the file does not exist, and reused afterwards.
// --fresh starts from an empty desk (the state's cfg, its SMC account without positions or cooldowns) instead of the whole state.
// --inject adds, at --from, one pending PMR limit per watched symbol (at the last close, stop / target ±0.3 %) and up to 3 held
// SMC longs (stop −0.4 %, target +1.2 %, half off at +1.2R), so fills, stops, targets and partial legs happen on real bars.
// The state may be private: only counts and ids are printed; keep it and --out outside the repo.
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';

const { values: a } = parseArgs({ options: { state: { type: 'string' }, market: { type: 'string' }, main: { type: 'string', default: '../aster-stocl-desk-main' },
  from: { type: 'string', default: '2026-12-18T14:30:00Z' }, minutes: { type: 'string', default: '390' }, out: { type: 'string' }, fresh: { type: 'boolean' }, inject: { type: 'boolean' } } });
if (!a.state || !a.market) throw new Error('usage: node tools/r74-replay.mjs --state <state.json> --market <market.json> [--from ISO] [--minutes N]');
const MIN = 60_000, M5 = 5 * MIN, HISTORY_MIN = 6000;
const branchDir = fileURLToPath(new URL('..', import.meta.url)), mainDir = resolve(branchDir, a.main);
const load = async dir => {
  const m = async f => import(pathToFileURL(resolve(dir, 'core', f)).href);
  const [desk, smc] = await Promise.all([m('desk.mjs'), m('smc.mjs')]);
  return { desk, smc, src: await smc.smcSource() };
};
const [B, M] = await Promise.all([load(branchDir), load(mainDir)]);
if (B.desk.fillEvidence === undefined || M.desk.fillEvidence !== undefined) throw new Error('expected the R74 branch here and main at --main');

const input = JSON.parse(await readFile(a.state, 'utf8'));
const from = Math.floor(Date.parse(a.from) / MIN) * MIN, steps = +a.minutes;

if (!existsSync(a.market)) {
  const { loadMarket, fetchBars, asterGet } = await import(pathToFileURL(resolve(branchDir, 'core/aster.mjs')).href);
  const { fredSymbols } = await import(pathToFileURL(resolve(branchDir, 'core/fred.mjs')).href);
  const base = B.desk.normalize(structuredClone(input)), now = Date.now();
  const held = [...base.orders, ...base.positions].map(x => x.symbol).concat(base.pins ?? []);
  const m = await loadMarket(base.cfg, held, { now, extra: fredSymbols(base) });
  const first = from - HISTORY_MIN * MIN - 5 * MIN, barsBy = {};
  // fetchBars reads at most 8 × 1500 bars: older history in 10,000-minute chunks ending at earlier `now`s.
  const fetchAll = async (s, source) => {
    const out = [];
    const get = async (p, q) => { for (let i = 0; ; i++) try { return await asterGet(p, q); } catch (e) { if (e.status !== 429 || i > 5) throw e; await new Promise(r => setTimeout(r, 30_000 * (i + 1))); } };
    for (let end = now; end > first; end -= 10_000 * MIN) out.unshift(...await fetchBars(s, { minutes: Math.min(10_000, Math.ceil((end - first) / MIN)), now: end, source, get }));
    const seen = new Set();
    return out.filter(b => !seen.has(b.t) && seen.add(b.t)).sort((x, y) => x.t - y.t);
  };
  for (const [source, set] of [[m.pmrSource, m.bars], [m.smcSource, m.smcBars], ['trade', m.tradeBars]])
    for (const s of Object.keys(set)) (barsBy[source] ??= {})[s] ??= await fetchAll(s, source);
  const { universe, book, funding, info, pmrSource, smcSource } = m;
  await writeFile(a.market, JSON.stringify({ t: now, universe, book, funding, info, pmrSource, smcSource, barsBy }));
  console.log(`captured ${Object.keys(barsBy).map(k => `${k}:${Object.keys(barsBy[k]).length} symbols`).join(', ')} → ${a.market}`);
}
const cap = JSON.parse(await readFile(a.market, 'utf8'));
for (const set of Object.values(cap.barsBy)) for (const bars of Object.values(set)) for (const b of bars) Object.freeze(b); // a mutated bar throws

// The market loadMarket() would have returned at `now`: same object identity between sources as loadMarket's.
const lo = (arr, t) => { let l = 0, h = arr.length; while (l < h) { const x = (l + h) >> 1; if (arr[x].t <= t) l = x + 1; else h = x; } return l; };
function marketAt(now) {
  const by = Object.fromEntries(Object.entries(cap.barsBy).map(([src, set]) => [src, Object.fromEntries(Object.entries(set)
    .map(([s, bars]) => [s, bars.slice(lo(bars, now - HISTORY_MIN * MIN - MIN), lo(bars, Math.floor(now / MIN) * MIN))]))]));
  return { t: now, universe: cap.universe, bars: by[cap.pmrSource], smcBars: by[cap.smcSource], tradeBars: by.trade, pmrSource: cap.pmrSource,
    smcSource: cap.smcSource, bars5: {}, news: {}, book: cap.book, funding: cap.funding, info: cap.info };
}

// bot/run.mjs step() without its network extras (learn sample, posture, miss report, instant grading): cycle, then withSmc.
async function step(V, prev, now) {
  const core = await V.smc.makeCore(V.src, cap.info); // a fresh core per run, as each Actions run is a new process
  const next = V.smc.withSmc(V.desk.cycle(V.desk.normalize(prev), marketAt(now), { now, by: 'cloud' }), marketAt(now), core, { now });
  return JSON.parse(JSON.stringify(V.desk.persistable(next)));
}

// Only the R74 record-only fields are removed, at the places the branch writes them.
const legs = ['paperEvidence', 'exitEvidence', 'paperExits'];
function strip(s) {
  s = structuredClone(s);
  delete s.evidenceError;
  for (const p of s.positions ?? []) delete p.paperEvidence;
  for (const t of s.trades ?? []) for (const k of legs) delete t[k];
  if (s.smc) {
    delete s.smc.evidenceError;
    for (const t of s.smc.trades ?? []) for (const k of legs) delete t[k];
    for (const p of Object.values(s.smc.acct?.pos ?? {})) delete p.paperEvidence;
  }
  return s;
}
function firstDiff(x, y, path = '$') {
  if (isDeepStrictEqual(x, y)) return null;
  if (!x || !y || typeof x !== 'object' || typeof y !== 'object' || Array.isArray(x) !== Array.isArray(y)) return path;
  for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) {
    if (!(k in x) || !(k in y)) return `${path}.${k} (only in ${k in x ? 'main' : 'branch'})`;
    const d = firstDiff(x[k], y[k], `${path}.${k}`);
    if (d) return d;
  }
  return path;
}

let start = structuredClone(input);
// fresh: no positions, no cooldowns; the SMC account keeps its saved `created` (a brand-new core stamps the wall clock)
if (a.fresh) start = JSON.parse(JSON.stringify({ ...M.desk.normalize({ cfg: input.cfg }),
  smc: input.smc?.acct ? { acct: { ...input.smc.acct, pos: {}, cool: {}, eqs: [] }, trades: [], decisions: [], on: true } : undefined }));
start.seen = {}; // the live run already saw this window's proposals
start.smc = { ...(start.smc ?? { acct: null, trades: [], decisions: [], on: true }), lastStep: from - M5 };
if (a.inject) {
  const fix = x => +x.toPrecision(8), last = (set, s) => set[s]?.[lo(set[s], from) - 1]?.c;
  start.orders ??= [];
  cap.universe.watch.forEach((symbol, i) => {
    const p = last(cap.barsBy[cap.pmrSource], symbol), d = i % 2 ? -1 : 1, id = `r74-inject|${symbol}|${from}`;
    if (!p) return;
    const plan = { id, symbol, direction: d, entry: p, stop: fix(p * (1 - d * 0.003)), target: fix(p * (1 + d * 0.003)), signalAt: from, expiresAt: from + 24 * 60 * MIN,
      grade: 'C', pattern: { type: 'r74_inject' }, poi: { type: 'FVG' } };
    start.orders.push({ id, symbol, direction: d, entry: p, stop: plan.stop, target: plan.target, qty: 1, riskUSDT: fix(p * 0.003), netRR: 1, plan, by: 'r74-inject', activeAfter: from, checkedTo: from });
  });
  const acct = start.smc.acct ?? { on: true, start: 1000, cash: 1000, pos: {}, cool: {}, day: null, paused: null, eqs: [] };
  start.smc.acct = { ...acct, pos: { ...acct.pos } };
  for (const s of cap.universe.watch.slice(0, 3)) {
    const p = last(cap.barsBy[cap.smcSource], s);
    if (p) start.smc.acct.pos[s] = { side: 'L', b: s.replace(/USDT$/, ''), qty: 1, qty0: 1, entry: p, stop: fix(p * 0.996), stop0: fix(p * 0.996), target: fix(p * 1.012), rr: 3,
      t: from - M5, risk: fix(p * 0.004), realized: 0, fees: 0, funding: 0, why: 'r74-inject', be: false, tp1: false, maxR: 0, exits: [], tf: '15m', holdH: 12, tp1R: 1.2, zone: null, zoneKind: 'OB' };
  }
}
let sm = start, sb = start, diff = null;
const n = { pmrFills: 0, pmrExits: 0, smcEntries: 0, smcExits: 0, smcLegs: 0, smcPartialTrades: 0, pmrEvidence: 0, smcEvidence: 0 };
const t0 = Date.now();
for (let i = 1; i <= steps && !diff; i++) {
  const now = from + i * MIN + 1000;
  const [nm, nb] = [await step(M, sm, now), await step(B, sb, now)];
  // by count (trades are never trimmed): a replayed plan can reuse the id and fill minute of a live trade in the input state
  n.pmrFills += nb.positions.length + nb.trades.length - sb.positions.length - sb.trades.length;
  n.pmrExits += nb.trades.length - sb.trades.length;
  n.pmrEvidence += nb.trades.filter(t => t.exitEvidence).length - sb.trades.filter(t => t.exitEvidence).length;
  const open = s => new Set(Object.values(s.smc?.acct?.pos ?? {}).map(p => p.t)), smcIds = new Set((sb.smc?.trades ?? []).map(t => t.id));
  const newTrades = (nb.smc?.trades ?? []).filter(t => !smcIds.has(t.id)), wasOpen = open(sb);
  n.smcEntries += [...open(nb)].filter(t => !wasOpen.has(t)).length + newTrades.filter(t => !wasOpen.has(t.entryAt)).length;
  for (const t of newTrades) { n.smcExits++; n.smcLegs += t.paperExits?.length ?? 0; if (t.paperExits?.length > 1) n.smcPartialTrades++; if (t.exitEvidence) n.smcEvidence++; }
  if (nb.evidenceError || nb.smc?.evidenceError) console.log(`minute ${i}: evidenceError recorded (pmr ${!!nb.evidenceError}, smc ${!!nb.smc?.evidenceError})`);
  diff = firstDiff(strip(nm), strip(nb));
  if (diff) console.log(`DIFF at minute ${i}: ${diff}`);
  [sm, sb] = [nm, nb];
}
const partialOpen = Object.values(sb.smc?.acct?.pos ?? {}).reduce((k, p) => k + (p.exits?.length ?? 0), 0);
console.log(`replayed ${steps} minutes from ${new Date(from).toISOString()} in ${((Date.now() - t0) / 1000).toFixed(0)} s; scenario ${a.fresh ? 'fresh desk' : 'input state'}${a.inject ? ' + injected orders / SMC positions' : ''}`);
console.log(`PMR fills ${n.pmrFills}, exits ${n.pmrExits} (with exitEvidence ${n.pmrEvidence}); open positions ${sb.positions.length}, orders ${sb.orders.length}`);
console.log(`SMC entries ${n.smcEntries}, closed trades ${n.smcExits} (legs ${n.smcLegs}, multi-leg ${n.smcPartialTrades}, with exitEvidence ${n.smcEvidence}); open ${Object.keys(sb.smc?.acct?.pos ?? {}).length} with ${partialOpen} partial legs`);
if (a.out) await writeFile(a.out, JSON.stringify(sb, null, 1));
console.log(diff ? `RESULT: DIFFERENT (first diff ${diff})` : 'RESULT: IDENTICAL (main vs branch, R74 fields removed)');
process.exitCode = diff ? 1 : 0;
