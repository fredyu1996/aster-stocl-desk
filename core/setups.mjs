// Setup log (Fred, 2026-12-02: 「只要有setup 就得」): every OB / FVG entry zone with entry, SL and TP that the traders or Fred
// found, traded or not, appended to state.setups inside the shared cycle. Record only: never gates, sizes or changes a trader.
// The nightly evaluator grades them later; nothing here looks past the cycle that sees the setup.
import { startOf } from './evaluate.mjs';
import { htfLevels } from './levels.mjs';
import { markCheck } from './reviewer.mjs';

// Each source has its own cap (400 in all), so one busy source never evicts another's setups.
export const SETUP_CAPS = { pmr: 150, smc: 150, fred: 100 };
export const SETUPS_MAX = Object.values(SETUP_CAPS).reduce((a, b) => a + b, 0);
const fx = n => Math.round(n * 1e8) / 1e8;

// Append unless the id is known. When its source is full, an item older than that source's oldest is not added (Fred's plans
// and Past setups are re-offered every cycle with their own time); otherwise the source's oldest by seenAt is dropped.
function add(state, s) {
  const list = state.setups ??= [];
  if (list.some(x => x.id === s.id)) return false;
  const mine = list.filter(x => x.source === s.source), cap = SETUP_CAPS[s.source] ?? 0;
  const oldest = mine.reduce((o, x) => (o && o.seenAt <= x.seenAt ? o : x), null);
  if (mine.length >= cap && !(s.seenAt >= oldest?.seenAt)) return false;
  list.push(s);
  if (mine.length >= cap) list.splice(list.indexOf(oldest), 1);
  return true;
}

// PMR: the Scanner's fresh causal 15m POI after a confirmed 1H breakout. Entry = POI midpoint, stop one tick beyond the far
// edge, target = the 1H pattern target. Fred's latest hand-drawn fib wholly before the POI is attached (markCheck's rule).
export const pmrId = (symbol, anchorT, poiAt) => `pmr|${symbol}|${anchorT}|${poiAt}`;
function pmrSetup(symbol, a, poi, tick, marks, now, bars) {
  const d = a.direction, entry = fx((poi.lo + poi.hi) / 2);
  const fib = markCheck({ direction: d, entry, signalAt: poi.knownAt, poi }, marks).summary.fib;
  return { id: pmrId(symbol, a.t, poi.knownAt), source: 'pmr', symbol, direction: d, zone: { type: poi.type, lo: poi.lo, hi: poi.hi, tf: '15m' },
    entry, stop: fx(d === 1 ? poi.lo - tick : poi.hi + tick), target: a.target, ...(fib ? { fibRet: fib.ret, fib } : {}), poiAt: poi.knownAt, seenAt: now, levels: lv(bars, poi.knownAt) };
}

// 15m / 1h / 4h previous-candle High / Low known at the setup's start (core/levels.mjs); null without bars covering it
// (the evaluator then computes them from its own fetch).
const lv = (bars, at) => { const x = bars?.length && Number.isFinite(at) ? htfLevels(bars, at) : null; return x && Object.values(x).some(Boolean) ? x : null; };

// One pass in cycle() after trackFred: PMR setups from this cycle's scanners, a proposal linked to its setup, Fred mirrored.
// shortcut: PMR POIs come from each scanner's current summary (one per symbol per cycle) plus its proposals; a POI that is
// found and replaced by a newer 1H breakout between two cycles is missed. Fine at the 5-min cadence; scan events would need levels.
export function recordSetups(state, { scanners = {}, now, bars = {} } = {}) {
  state.setups ??= [];
  for (const [symbol, sc] of Object.entries(scanners)) {
    const tick = sc.tickSize ?? 0.01, marks = state.marks?.[symbol], s = sc.summary?.();
    if (s?.anchor && s.poi) add(state, pmrSetup(symbol, s.anchor, s.poi, tick, marks, now, bars[symbol]));
    for (const p of sc.proposals ?? []) {
      if (!p.pattern || !p.poi) continue;
      add(state, pmrSetup(symbol, { direction: p.direction, t: p.pattern.t, target: p.pattern.target }, p.poi, tick, marks, now, bars[symbol]));
      const x = state.setups.find(x => x.id === pmrId(symbol, p.pattern.t, p.poi.knownAt));
      if (x && !x.proposal) x.proposal = { entry: p.entry, stop: p.stop, target: p.target, signalAt: p.signalAt };
    }
  }
  // Fred: every Coming plan and Past setup. His zone is read from his marks by the evaluator (core/review.mjs), not here.
  // A plan cancelled before any fill (marks edited / erased: a replaced draft) is not a setup; one logged earlier is dropped.
  const fred = (p, kind, at) => { const s = { id: p.id, source: 'fred', symbol: p.symbol, direction: p.direction, zone: null,
    entry: p.entry, stop: p.stop, target: p.target, seenAt: at ?? now, ref: { kind, id: p.id } };
    return { ...s, levels: lv(bars[p.symbol], startOf(s, p)) }; };
  const drafts = new Set((state.fred?.plans ?? []).filter(p => p.status === 'cancelled' && p.fillAt == null).map(p => p.id));
  if (drafts.size) state.setups = state.setups.filter(x => !(x.source === 'fred' && x.ref?.kind === 'plan' && drafts.has(x.ref.id)));
  const known = new Set(state.setups.map(x => x.id)); // re-offered every cycle: levels computed for new ones only
  for (const p of state.fred?.plans ?? []) if (!drafts.has(p.id) && !known.has(p.id)) add(state, fred(p, 'plan', p.createdAt));
  for (const p of state.fred?.past ?? []) if (!known.has(p.id)) add(state, fred(p, 'past', p.savedAt));
  return state;
}

// SMC, per 5m step of smcCycle. `out` = h.step's result: `opened` = positions the core opened at T (entries), `zones` = the
// core's in-zone reads with their levels (core/smc.mjs makeCore reads them from the sandbox's S.smC; vendor unchanged).
// One candidate per zone (key side|lo|hi); entry = the 5m close it was first seen in the zone at (the core enters at market).
// Candidates without a liquidity target are not setups. A later entry of a recorded zone is linked as `entered`.
export const smcKey = (symbol, side, lo, hi) => `smc|${symbol}|${side}|${lo}|${hi}`;
// `bars` = the SMC source's 1m bars by symbol (levels at T).
export function recordSmc(state, out, T, bars = {}) {
  state.setups ??= [];
  const zone = z => ({ type: z.kind, lo: z.lo, hi: z.hi, tf: z.tf });
  const base = z => ({ source: 'smc', symbol: z.s, direction: z.side === 'L' ? 1 : -1, zone: zone(z), entry: z.entry, stop: z.stop, target: z.target, seenAt: T,
    levels: lv(bars[z.s], T) });
  for (const z of out?.opened ?? []) {
    const id = `smc|${z.s}|${z.t}`, key = smcKey(z.s, z.side, z.lo, z.hi);
    if (!add(state, { id, key, ...base(z), ref: { kind: 'trade', id } })) continue;
    for (const x of state.setups) if (x.id === key && !x.entered) x.entered = id;
  }
  for (const z of out?.zones ?? []) {
    const key = smcKey(z.s, z.side, z.lo, z.hi);
    if (![z.entry, z.stop, z.target].every(Number.isFinite) || state.setups.some(x => x.key === key)) continue;
    const c = (out.scan?.cands ?? []).find(c => `${c.b}USDT` === z.s && c.side === z.side);
    add(state, { id: key, key, ...base(z), ...(c?.skip ? { skip: c.skip } : {}) });
  }
  return state;
}
