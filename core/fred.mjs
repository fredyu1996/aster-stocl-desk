// Fred's own trade plans (2026-11-29: 「我想agents 可以學我trading 既思路」, step one = measure his plans). A symbol's latest
// hand-drawn Entry / SL / Target marks form one paper plan, walked on the PMR Trader's completed 1m bars (t = close time).
// Record only (invariant 14): it never places an order and never touches either trader's state.
import { MIN } from './pmr.mjs';
import { economics } from './reviewer.mjs';

export const FRED_MAX = 200;
export const PAST_MAX = 100;
// Near enough → market entry (Fred, 2026-11-30: 「如果差唔多到我個位,就市價入」): within this % of the entry = filled at market.
// Stored in percent like maxSpreadPct (Settings); the walk divides by 100.
export const FRED_TOL_PCT = 0.1;
// Bumped when the fill rules change: trackFred re-walks plans an edit cancelled under the old rules once (rev 1 = tolerance).
export const FRED_REV = 1;
// Fred's review-wall charts, at most FRED_CHARTS (controller ruling 2026-11-30): closed plans and Past setups together by
// event time, newest first (closed: exitAt, Past: savedAt), then open Coming plans (filled, then pending; newest first),
// then cancelled ones. ui/scene.mjs draws them, the Picks wall gives them tiles, ui/app.mjs loads their 1h bars.
export const FRED_CHARTS = 2;
// Closed = won / lost by the walk, or 'closed' = 我平咗倉 (closeManual, reason 'manual'; a win when r > 0).
export const isClosed = p => p?.status === 'won' || p?.status === 'lost' || p?.status === 'closed';
export function fredCharts(state, n = FRED_CHARTS) {
  const plans = state?.fred?.plans ?? [], newest = st => plans.filter(p => p.status === st).reverse();
  const done = [...plans.filter(isClosed).map(p => [p.exitAt, p]),
    ...(state?.fred?.past ?? []).map(p => [p.savedAt, p])].sort((a, b) => b[0] - a[0]).map(([, p]) => p);
  return [...done, ...newest('filled'), ...newest('pending'), ...newest('cancelled')].slice(0, n);
}
const fix = n => Math.round(n * 1e6) / 1e6;
// marksAt: his hand-drawn marks only (auto marks never count in a review and would bloat the committed state).
const snapshot = marks => structuredClone((marks ?? []).filter(m => !m?.auto));
// Latest mark of a type by draw time; ties keep array order (the wall draws the last one).
const latest = (list, type) => list.filter(m => m && m.type === type && Number.isFinite(m.p1)).sort((a, b) => (a.at ?? 0) - (b.at ?? 0)).at(-1);

// Coming / Past is chosen before drawing (Fred, 2026-12-01): en / sl / tp drawn in Past mode carry mode 'past'.
const isPast = m => m?.mode === 'past';
const comingMarks = marks => (Array.isArray(marks) ? marks : []).filter(m => !isPast(m));

// The current Coming plan on one symbol (Past-mode marks ignored), or null when the three marks are not all there or do
// not form a long / short.
export const planOf = (symbol, marks, cfg, now = Date.now()) => levels(symbol, comingMarks(marks), cfg, now);
function levels(symbol, list, cfg, now) {
  const [en, sl, tp] = ['en', 'sl', 'tp'].map(t => latest(list, t));
  if (!en || !sl || !tp) return null;
  const d = Math.sign(tp.p1 - en.p1);
  if (!d || !(d * (en.p1 - sl.p1) > 0)) return null;
  const e = economics({ entry: en.p1, stop: sl.p1, target: tp.p1, direction: d }, cfg);
  return { id: `${en.id}-${sl.id}-${tp.id}`, symbol, direction: d, entry: en.p1, stop: sl.p1, target: tp.p1,
    activeAfter: Math.max(...[en, sl, tp].map(m => m.at ?? now)), createdAt: now,
    rr: fix(Math.abs(tp.p1 - en.p1) / Math.abs(en.p1 - sl.p1)), netRR: fix(e.netRR), riskUnit: fix(e.riskUnit), status: 'pending', checkedTo: 0 };
}

// R with the PMR Trader's cost model (fees both sides, slippage on the exit, core/reviewer.mjs economics; no funding:
// Fred's plans have no funding schedule), so a clean stop is about −1R like invariant 3.
function close(p, b, level, reason, cfg) {
  const d = p.direction, at = d === 1 ? (reason === 'stop' ? Math.min(b.o, level) : Math.max(b.o, level)) : (reason === 'stop' ? Math.max(b.o, level) : Math.min(b.o, level));
  const exit = fix(at * (1 - d * cfg.slip));
  Object.assign(p, { status: reason === 'stop' ? 'lost' : 'won', exit, exitAt: b.t,
    r: rOf(p, exit, cfg) });
}
const rOf = (p, exit, cfg) => fix((p.direction * (exit - p.fill) - (p.fill + exit) * cfg.fee) / p.riskUnit);

// 我平咗倉 (Fred, 2026-12-01: 「平倉掣可以咁做」): a filled plan closed by hand at his price and minute. Same exit slippage
// and R as close(); at must lie between the fill and now. Counts in his record like won / lost. false = refused, unchanged.
export function closeManual(state, id, { price, at, now = Date.now() } = {}) {
  const p = (state.fred?.plans ?? []).find(x => x.id === id), cfg = state.cfg, t = Math.floor(at / MIN) * MIN;
  if (p?.status !== 'filled' || !(price > 0) || !Number.isFinite(t) || t < p.fillAt || t > now) return false;
  const exit = fix(price * (1 - p.direction * cfg.slip));
  Object.assign(p, { status: 'closed', reason: 'manual', exit, exitAt: t, r: rOf(p, exit, cfg), marksAt: snapshot(state.marks?.[p.symbol]) });
  // the walk's MAE / MFE already include bars after his close: drop them (the review reads fill → exit bars instead)
  if (p.checkedTo > t) Object.assign(p, { mae: null, mfe: null });
  return true;
}

export function walkPlan(p, bars, cfg, now) {
  for (const b of bars) {
    if (b.t <= p.checkedTo || b.t > now) continue;
    p.checkedTo = b.t;
    if (b.t - MIN < p.activeAfter) continue; // only bars that opened after he drew the plan
    const d = p.direction;
    if (p.status === 'pending') {
      const tol = Math.max(0, (cfg.fredTolPct ?? FRED_TOL_PCT) / 100 || 0), near = p.entry * (1 + d * tol);
      let fill = p.entry, fillType = 'limit';
      // A bar that reaches or gaps through the entry fills the limit at the entry; otherwise a long triggers at market once
      // the low is within tol above the entry, a short once the high is within tol below it.
      if (d === 1 ? b.l > p.entry : b.h < p.entry) {
        if (d === 1 ? b.l > near : b.h < near) continue;
        fill = fix(near * (1 + d * cfg.slip)); fillType = 'market';
      }
      Object.assign(p, { status: 'filled', fill, fillType, fillAt: b.t, mae: 0, mfe: 0 });
    }
    p.mae = fix(Math.min(p.mae, (d === 1 ? b.l - p.fill : p.fill - b.h) / p.riskUnit));
    p.mfe = fix(Math.max(p.mfe, (d === 1 ? b.h - p.fill : p.fill - b.l) / p.riskUnit));
    // Stop beats target in the same bar; target cannot fill on the fill bar (invariant 2).
    if (d === 1 ? b.l <= p.stop : b.h >= p.stop) return close(p, b, p.stop, 'stop', cfg);
    if (b.t > p.fillAt && (d === 1 ? b.h >= p.target : b.l <= p.target)) return close(p, b, p.target, 'target', cfg);
  }
}

// One pass inside the shared cycle. Mutates state.fred only; an error is stored, never thrown into the trader cycle.
export function trackFred(state, bars, { now, cfg = state.cfg } = {}) {
  try {
    const fred = state.fred;
    // A plan that closes in this pass keeps a deep copy of his marks of that symbol as they were then (record only).
    const walk = (p, b, until) => {
      walkPlan(p, b, cfg, until);
      if ((p.status === 'won' || p.status === 'lost') && !p.marksAt) p.marksAt = snapshot(state.marks?.[p.symbol]);
    };
    const current = Object.fromEntries(Object.entries(state.marks ?? {}).map(([s, m]) => [s, planOf(s, m, cfg, now)]).filter(([, p]) => p));
    // One-time re-walk (FRED_REV) of plans an edit cancelled under older fill rules, up to the cancel; a fill revives them.
    if (!((fred.rev ?? 0) >= FRED_REV)) {
      fred.plans = fred.plans.map(p => {
        if (p.status !== 'cancelled' || !['replaced', 'removed'].includes(p.reason) || p.fillAt != null || !p.cancelledAt) return p;
        const { reason, cancelledAt, ...q } = { ...p, status: 'pending', checkedTo: 0 };
        walk(q, bars[p.symbol] ?? [], cancelledAt);
        return q.status === 'pending' ? p : q;
      });
      fred.rev = FRED_REV;
    }
    // Before an edit or erase cancels a pending plan, walk it up to the edit (the new marks' latest at, or now when erased).
    for (const p of fred.plans) {
      if (p.status !== 'pending' || current[p.symbol]?.id === p.id) continue;
      walk(p, bars[p.symbol] ?? [], current[p.symbol]?.activeAfter ?? now);
      if (p.status === 'pending') Object.assign(p, { status: 'cancelled', reason: current[p.symbol] ? 'replaced' : 'removed', cancelledAt: now });
    }
    const known = new Set(fred.plans.map(p => p.id));
    for (const p of Object.values(current)) if (!known.has(p.id)) fred.plans.push(p);
    for (const p of fred.plans) if (p.status === 'pending' || p.status === 'filled') walk(p, bars[p.symbol] ?? [], now);
    fred.plans = fred.plans.slice(-FRED_MAX);
    delete fred.error;
  } catch (e) { (state.fred ??= { plans: [] }).error = String(e?.message ?? e); }
}

// Symbols with an open or newly drawn Fred plan: their bars are loaded without adding them to the traders' watch list.
export const fredSymbols = state => [...new Set([
  ...(state?.fred?.plans ?? []).filter(p => p.status === 'pending' || p.status === 'filled'
    // until the one-time re-walk has run, edit-cancelled plans need their bars too
    || (!((state.fred.rev ?? 0) >= FRED_REV) && p.status === 'cancelled' && p.reason !== 'past')).map(p => p.symbol),
  ...Object.entries(state?.marks ?? {}).filter(([s, m]) => planOf(s, m, state.cfg ?? {})).map(([s]) => s)])];

// East-wall 我 cards (交易直播): filled plans, pending plans still matching their symbol's current Coming marks (an edited or
// erased one is cancelled next cycle), then a display-only draft (`draft: true`) for complete Coming marks no plan has
// yet, so a just-drawn setup shows before the next cycle. Drafts are never written to state (only trackFred adds plans).
export function liveFredPlans(state, now = Date.now()) {
  const plans = state?.fred?.plans ?? [], known = new Set(plans.map(p => p.id));
  const current = Object.fromEntries(Object.entries(state?.marks ?? {}).map(([s, m]) => [s, planOf(s, m, state.cfg ?? {}, now)]));
  return [...plans.filter(p => p.status === 'filled' || (p.status === 'pending' && current[p.symbol]?.id === p.id)),
    ...Object.values(current).filter(p => p && !known.has(p.id)).sort((a, b) => a.activeAfter - b.activeAfter).map(p => ({ ...p, draft: true }))];
}

export function fredSummary(plans = []) {
  const closed = plans.filter(isClosed);
  const wins = closed.filter(p => p.status === 'won' || (p.status === 'closed' && p.r > 0)).length;
  return { closed: closed.length, wins, winRate: closed.length ? wins / closed.length : null, totalR: fix(closed.reduce((s, p) => s + p.r, 0)),
    open: plans.filter(p => p.status === 'filled').length, pending: plans.filter(p => p.status === 'pending').length };
}

// Past setups: a plan that already happened, from his Past-mode en / sl / tp (the wall saves them once all three are drawn).
// Snapshot it, drop its three marks, never count it in his record or walk it.
export function savePast(state, symbol, now = Date.now()) {
  const marks = state.marks?.[symbol] ?? [], past = marks.filter(isPast);
  const p = levels(symbol, past, state.cfg, now);
  if (!p) return null;
  const [en, sl, tp] = ['en', 'sl', 'tp'].map(t => latest(past, t));
  const marksAt = snapshot(marks); // before the three are removed
  const fred = state.fred ??= { plans: [], past: [] };
  for (const q of fred.plans) if (q.id === p.id && q.status !== 'cancelled') Object.assign(q, { status: 'cancelled', reason: 'past', cancelledAt: now });
  state.marks[symbol] = marks.filter(m => !(m?.id != null && [en.id, sl.id, tp.id].includes(m.id)));
  // unique per save: after Ctrl+Z on the wall the same mark ids can be saved again
  const setup = { id: `past-${en.id}-${now}`, kind: 'past', symbol, direction: p.direction, entry: p.entry, stop: p.stop, target: p.target,
    t1: en.t1, tf: en.tf, rr: p.rr, netRR: p.netRR, riskUnit: p.riskUnit, savedAt: now, marksAt };
  fred.past = [...(fred.past ?? []), setup].slice(-PAST_MAX);
  return setup;
}

export function deletePast(state, id) {
  const past = state.fred?.past ?? [];
  if (!past.some(p => p.id === id)) return false;
  state.fred.past = past.filter(p => p.id !== id);
  return true;
}

// Chart-review status of a symbol from its marks: the Coming plan of the drawn en / sl / tp ('pending' until the next cycle
// adds it, 'filled', 'closed' once won / lost, 'cancelled', 'invalid' = SL on the target side). While they are not all
// drawn: 'filled' if a filled plan of the symbol still runs (invariant 14, controller ruling 2026-11-30), else 'partial' /
// 'none' by marks (a pending plan whose marks he erased is cancelled next cycle). Plus the Past count.
export function fredStatus(state, symbol) {
  const marks = comingMarks(state.marks?.[symbol]), drawn = ['en', 'sl', 'tp'].filter(t => latest(marks, t)).length;
  const running = (state.fred?.plans ?? []).some(p => p.symbol === symbol && p.status === 'filled');
  let coming = running ? 'filled' : drawn ? 'partial' : 'none';
  if (drawn === 3) {
    const p = planOf(symbol, marks, state.cfg ?? {}), q = p && (state.fred?.plans ?? []).find(x => x.id === p.id);
    coming = !p ? 'invalid' : !q ? 'pending' : isClosed(q) ? 'closed' : q.status;
  }
  return { coming, past: (state.fred?.past ?? []).filter(p => p.symbol === symbol).length };
}
