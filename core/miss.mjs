// Miss report for Fred's Past setups: why the PMR Trader and the SMC Trader did not enter at his entry minute.
// Pure replays on bars the caller fetched. No look-ahead: each replay sees only 1m bars with close time t <= T
// (T = the entry minute's open time). Record only: nothing here touches state or the live SMC core.
import { walkPlan } from './fred.mjs';
import { MIN, Scanner } from './pmr.mjs';
import { preTrade } from './reviewer.mjs';
import { framesFrom1m, M5, runStep } from './smc.mjs';

const H = 60 * MIN, DAY = 24 * H;
const TF = { '1m': MIN, '5m': 5 * MIN, '15m': 15 * MIN, '1h': H, '4h': 4 * H, '1d': DAY };
export const tfMs = tf => TF[tf] ?? H;

// The first minute inside Fred's chart bar that touched his entry; none → the chart bar's open, flagged approx.
export function entryMinute(setup, bars1m) {
  const end = setup.t1 + tfMs(setup.tf);
  const b = bars1m.find(b => b.t - MIN >= setup.t1 && b.t - MIN < end && b.l <= setup.entry && setup.entry <= b.h);
  return b ? { T: b.t - MIN, approx: false } : { T: setup.t1, approx: true };
}

// What the setup did from T on, with the plan tracker's fill rules, for at most 7 days.
export function hindsight(setup, bars1m, T, cfg) {
  const p = { ...setup, status: 'pending', activeAfter: T, checkedTo: 0 };
  walkPlan(p, bars1m.filter(b => b.t <= T + 7 * DAY), cfg, T + 7 * DAY);
  return p.status === 'won' || p.status === 'lost' ? { result: p.status === 'won' ? 'target' : 'stop', r: p.r, exitAt: p.exitAt } : { result: 'open', r: null, exitAt: null };
}

// Scanner (status, reason) → verdict, first match, after the breakout and side checks (see pmrVerdict). Exported for the UI.
export const PMR_VERDICT = Object.freeze([
  ['WAIT_POI', null, 'WAIT_POI'], ['SKIPPED', 'NO_FRESH_CAUSAL_POI', 'NO_POI'], ['WAIT_RETEST', null, 'WAIT_RETEST'],
  ['EXPIRED', 'EXPIRED_NO_TOUCH', 'RETEST_TIMEOUT'], ['POI_TOUCHED', null, 'WAIT_MSS'], ['EXPIRED', 'NO_LTF_CONFIRMATION', 'MSS_TIMEOUT'],
  ['EXPIRED', 'NO_ASSOCIATED_FVG', 'NO_FVG'], ['LTF_CONFIRMED', null, 'WAIT_ENTRY'], ['EXPIRED', 'ENTRY_WINDOW_PASSED', 'WINDOW_PASSED'],
  ['CANCELLED', null, 'SETUP_CANCELLED'], ['SKIPPED', 'INVALID_PERPETUAL_PLAN', 'INVALID_PLAN'],
].map(([status, reason, verdict]) => Object.freeze({ status, reason, verdict })));

// gate = the preTrade result for a QUALIFIED proposal; without it QUALIFIED stays 'QUALIFIED'.
export function pmrVerdict(summary, events, setup, T, gate = null) {
  const { status, reason, anchor } = summary;
  if (!events.some(e => e.t > T - DAY && e.t <= T) || status === 'WAIT' || status === 'PATTERN_CONFIRMED') return 'NO_1H_BREAKOUT';
  if (anchor && anchor.direction !== setup.direction) return 'OPPOSITE_SIDE';
  const row = PMR_VERDICT.find(r => r.status === status && (r.reason === null || r.reason === reason));
  if (row) return row.verdict;
  if (status === 'QUALIFIED' && gate) return gate.ok ? 'WOULD_ENTER' : `REVIEWER_${String(gate.reason).split(' ')[0]}`;
  return status;
}

export function pmrMiss(setup, bars1m, T, { cfg, equity, active, spec }) {
  const sc = new Scanner(setup.symbol, bars1m.filter(b => b.t <= T), { tickSize: spec?.tickSize, params: cfg.pmr });
  const s = sc.summary(), events = sc.events.filter(e => e.t <= T).slice(-5).map(({ t, title, text, reason }) => ({ t, title, text, reason }));
  let gate = null, verdict = pmrVerdict(s, events, setup, T);
  if (verdict === 'QUALIFIED') {
    gate = preTrade(s.plan, { cfg, equity, openNotional: 0, openCount: 0, holding: false, spec, book: null, funding: null, active: active ?? [] },
      { bypass: cfg.collect?.pmr ? ['rules', 'netrr'] : [] });
    verdict = pmrVerdict(s, events, setup, T, gate);
  }
  return { stage: s.status, reason: s.reason, at: events.at(-1)?.t ?? null, side: !s.anchor ? 'none' : s.anchor.direction === setup.direction ? 'same' : 'opposite',
    events, gate, verdict };
}

// The SMC skip text as bot/backtest.mjs smcRun counts it: numbers → #, text before ':', ≤ 60 chars.
export const skipKey = text => String(text).replace(/\b\d+(\.\d+)?(?![\dmh])/g, '#').split(':')[0].slice(0, 60);

// h = a fresh, prepped SMC core handle (never the live smcCore()); steps the last 2 h of 5m closes up to T.
export function smcMiss(setup, smcBars1m, T, { h }) {
  const s = setup.symbol, D = { [s]: framesFrom1m(smcBars1m.filter(b => b.t <= T)) };
  // the core's scan rows carry the base asset `b`, not the symbol (vendor/smc-core.js SM.lastScan; smcCycle reads it the same way)
  const row = scan => scan?.cands?.find(c => `${c.b}USDT` === s);
  let c = null, entry = null, enteredAt = null;
  for (let t = Math.ceil((T - 2 * H) / M5) * M5; t <= Math.floor(T / M5) * M5; t += M5) {
    const r = runStep(h, D, t, { coins: [s] });
    c = row(r.scan);
    // an entry at an earlier step shows later as 'already in a position', a cool-down or no row: catch it where it happens
    const done = r.closed.find(x => x.s === s);
    if (enteredAt === null && (c?.took || done || h.positions().includes(s))) { entry = c?.took ? c : done ?? null; enteredAt = c?.took ? t : done?.t0 ?? t; }
  }
  const at = entry ?? c, side = !at ? 'none' : (at.side === 'L' ? 1 : -1) === setup.direction ? 'same' : 'opposite';
  if (enteredAt !== null) return { took: true, skip: null, side, verdict: 'WOULD_ENTER', enteredAt };
  const skip = c && c.skip ? skipKey(c.skip) : null;
  return { took: false, skip, side, verdict: skip ?? 'NO_CANDIDATE', enteredAt: null };
}

// What the live traders recorded for the symbol within ±2 h of T (the record, not a replay).
export function liveCheck(state, setup, T) {
  const near = t => Math.abs(t - T) <= 2 * H;
  const say = (trades = [], decisions = []) => {
    if (trades.some(x => x.symbol === setup.symbol && near(x.entryAt))) return 'entered';
    const d = decisions.filter(x => x.symbol === setup.symbol && near(x.t)).sort((a, b) => Math.abs(a.t - T) - Math.abs(b.t - T))[0];
    return d ? `${String(d.status).toLowerCase()}: ${d.reason}` : 'none recorded';
  };
  return { pmr: say(state.trades, state.decisions), smc: say(state.smc?.trades, state.smc?.decisions) };
}
