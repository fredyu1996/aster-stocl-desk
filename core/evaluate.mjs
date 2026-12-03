// Nightly setup evaluator (Fred, 2026-12-02: 「要reviewer 去睇番點會做唔到, 邊到做錯 … 夜晚run 一次, 然後記低重點, 比trading
// agents 去學」). Pure: grades one logged setup (core/setups.mjs) on 1m bars the caller fetched, and aggregates the grades into
// per-source lessons. Record only: never gates, sizes or changes a trader. The fill / stop / target walk is walkPlan's (stop
// beats target in the same bar, no target on the fill bar). No look-ahead in the diagnosis inputs: ATR, swings and Fred's
// marks use bars / marks known at the fill (no fill: at the setup's start); later bars only decide outcome and diagnosis.
import { isClosed, walkPlan } from './fred.mjs';
import { MIN } from './pmr.mjs';
import { htfLevels, levelsVs } from './levels.mjs';
import { atr1h, fetchRange, hours, swings } from './review.mjs';
import { economics } from './reviewer.mjs';

const H = 60 * MIN, DAY = 24 * H;
export const EVAL_WINDOW = 7 * DAY; // a setup is walked at most this long after its start
export const ROLLING = 30 * DAY;
export const LOOKBACK = 4 * DAY; // swings / ATR / zone history: only bars from 4 d before the start (same as the trade review)
const LIQ_ATR = 0.5; // stop at most this × ATR beyond a swing / liq mark = in the liquidity
const HUNT_ATR = 1; // stopped, at most this × ATR past the stop, then TP within 24 h = too tight
const BACK_R = 1; // after the stop, price back this many R toward TP within 24 h
const FAR = 0.8; // reached this share of the TP distance, then stopped / back below the entry
export const CODES = ['EDGE_TAP_NO_FILL', 'NEVER_RETURNED', 'ZONE_BROKEN', 'STOP_IN_LIQUIDITY', 'STOP_TOO_TIGHT_HUNT', 'TARGET_TOO_FAR', 'CLEAN_WIN', 'CLEAN_LOSS'];
// Cantonese label + one-line hint per code (lessons' key points; UI labels live in ui/zh.mjs).
export const CODE_ZH = {
  EDGE_TAP_NO_FILL: ['掂到 zone 邊冇入到就去咗 TP', 'zone 邊入一部分可以捉到'],
  NEVER_RETURNED: ['冇返到 zone / 入場位', 'zone 太深 / 太遠'],
  ZONE_BROKEN: ['1h 收穿 zone', 'zone 失效，stop 合理'],
  STOP_IN_LIQUIDITY: ['SL 放喺 swing / liq 外面少少，俾人掃完先反彈', 'SL 放遠啲或者等掃完先入'],
  STOP_TOO_TIGHT_HUNT: ['SL 太緊，掃完 stop 去咗 TP', 'SL 要畀多啲位'],
  TARGET_TOO_FAR: ['去到 TP 八成先折返', 'Target 可能太遠'],
  CLEAN_WIN: ['乾淨贏', ''],
  CLEAN_LOSS: ['乾淨輸', '方向錯，SL 合理'],
};

const round = (x, d) => x == null || !Number.isFinite(x) ? null : Math.round(x * 10 ** d) / 10 ** d;
const px = x => x == null ? '?' : Math.abs(x) >= 1 ? x.toFixed(2) : x.toPrecision(4);
const lowest = bars => bars.reduce((x, b) => Math.min(x, b.l), Infinity), highest = bars => bars.reduce((x, b) => Math.max(x, b.h), -Infinity);
const hh = (a, b) => round((b - a) / H, 1);

// Start of a setup: PMR from its POI (poiAt, else seenAt), SMC from seenAt, Fred's Coming plan from activeAfter, a Past setup
// from its miss report's entry minute T (else its chart bar t1).
export function startOf(setup, plan = null) {
  if (setup.source === 'fred') return setup.ref?.kind === 'past' ? plan?.miss?.T ?? plan?.t1 ?? setup.seenAt : plan?.activeAfter ?? setup.seenAt;
  return setup.source === 'pmr' ? setup.poiAt ?? setup.seenAt : setup.seenAt;
}

// Fred's hand-drawn marks known at `at` (auto marks never count): a Coming plan's by draw time, a Past setup's (drawn in
// hindsight) by chart time min(t1, t2), like core/review.mjs.
const known = (marks, at, past) => (Array.isArray(marks) ? marks : []).filter(m => m && !m.auto
  && (past ? Math.min(m.t1 ?? -Infinity, m.t2 ?? m.t1 ?? -Infinity) : m.at ?? -Infinity) <= at);
// His zone: the latest same-direction OB / FVG holding the entry, else the latest one holding it.
function fredZone(marks, d, entry) {
  const holding = marks.filter(m => (m.type === 'ob' || m.type === 'fvg') && Number.isFinite(m.p2) && Math.min(m.p1, m.p2) <= entry && entry <= Math.max(m.p1, m.p2))
    .sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
  const z = holding.filter(m => m.dir === (d === 1 ? 'bull' : 'bear')).at(-1) ?? holding.at(-1);
  return z ? { type: z.type, lo: Math.min(z.p1, z.p2), hi: Math.max(z.p1, z.p2), tf: z.tf ?? null } : null;
}

// One setup → { at, start, filled, fillAt, fillType, fill, outcome: tp / sl / open / nofill / closed (Fred's manual close), exitAt, r, mae, mfe (R), atr,
// partial, codes, notes }. partial = not final yet, re-graded next night: a stop younger than 24 h (the hunt / reversal window),
// a no-fill without a TP touch inside the 7-day window, an open trade inside it. Throws without a start or bars after it. `plan` = Fred's plan / Past setup behind a fred setup (ref), `marks` = his marks of the symbol.
export function evaluateSetup(setup, all = [], { cfg, marks = [], now = Date.now(), plan = null } = {}) {
  const d = setup.direction, { entry, stop, target } = setup, fred = setup.source === 'fred', past = setup.ref?.kind === 'past';
  const start = startOf(setup, plan);
  if (!Number.isFinite(start)) throw new Error('no start time');
  const bars1m = all.filter(b => b.t > start - LOOKBACK && b.t <= now); // same result whatever the caller fetched
  // Fred's plan with a real exit: walked bars end at his exit, whenever it came (not at the 7-day window).
  const real = !past && isClosed(plan) ? plan : null;
  const end = Math.min(real ? real.exitAt : start + EVAL_WINDOW, now), risk = Math.abs(entry - stop);
  const zone = setup.zone ?? (fred ? fredZone(known(marks, start, past), d, entry) : null);
  const near = zone && (d === 1 ? zone.hi : zone.lo), far = zone && (d === 1 ? zone.lo : zone.hi);
  const riskUnit = plan?.riskUnit ?? economics({ entry, stop, target, direction: d }, cfg).riskUnit;
  // PMR / SMC: limit at the entry only; Fred: his near-entry market rule (cfg.fredTolPct).
  const wcfg = { ...cfg, fredTolPct: fred ? cfg.fredTolPct : 0 };
  const win = bars1m.filter(b => b.t - MIN >= start && b.t <= end);
  if (!win.length) throw new Error('no bars'); // an empty window would read as a believable no-fill
  const hitsTp = b => d === 1 ? b.h >= target : b.l <= target;
  const p = { direction: d, entry, stop, target, riskUnit, activeAfter: start, status: 'pending', checkedTo: 0 };
  let tpFirst = null; // a TP touch before any fill ends the wait: the move happened without the setup
  if (real) {
    // Fred's plan has a real exit (won / lost / his manual close): his own fill / exit / R are the outcome, never re-walked;
    // only MAE / MFE (when his plan has none) and the diagnosis codes come from the bars.
    const held = win.filter(b => b.t >= real.fillAt && b.t <= real.exitAt), u = real.riskUnit ?? riskUnit;
    const adv = b => d * ((d === 1 ? b.l : b.h) - real.fill) / u, fav = b => d * ((d === 1 ? b.h : b.l) - real.fill) / u;
    Object.assign(p, { status: real.status, fill: real.fill, fillType: real.fillType ?? 'limit', fillAt: real.fillAt, exit: real.exit, exitAt: real.exitAt, r: real.r,
      mae: real.mae ?? round(held.reduce((x, b) => Math.min(x, adv(b)), 0), 4), mfe: real.mfe ?? round(held.reduce((x, b) => Math.max(x, fav(b)), 0), 4) });
  } else if (plan?.fillAt != null && !past) Object.assign(p, { status: 'filled', fill: plan.fill ?? entry, fillType: plan.fillType ?? 'limit', fillAt: plan.fillAt, mae: 0, mfe: 0, checkedTo: plan.fillAt - 1 });
  else {
    tpFirst = win.find(hitsTp) ?? null;
    walkPlan(p, win, wcfg, tpFirst ? tpFirst.t - 1 : end);
    if (p.status === 'pending') p.fillAt = null; else tpFirst = null;
  }
  if (p.status === 'filled') walkPlan(p, win, wcfg, end);
  const filled = p.fillAt != null;
  const outcome = p.status === 'won' ? 'tp' : p.status === 'lost' ? 'sl' : p.status === 'closed' ? 'closed' : filled ? 'open' : 'nofill';
  const partial = outcome === 'sl' ? now < p.exitAt + DAY : outcome === 'nofill' ? !tpFirst && now < start + EVAL_WINDOW
    : outcome === 'open' && now < start + EVAL_WINDOW; // shortcut: an open trade after 7 d is final 'open' (no endless re-picks)
  const ref = filled ? p.fillAt : start, atr = atr1h(bars1m, ref), inAtr = x => atr ? round(x / atr, 2) : null;
  const codes = [], notes = [], add = (c, n) => { codes.push(c); notes.push(n); };
  // Bars that stop short of his exit (+ 24 h after a stop) give no diagnosis: never a CLEAN_LOSS without them.
  const need = real && Math.min(real.exitAt + (outcome === 'sl' ? DAY : 0), now), lastT = bars1m.at(-1)?.t ?? -Infinity;
  const gap = real && lastT < need - 5 * MIN;
  let deepHunt = null;

  // No fill: did price come back to the zone's near edge (no zone: the entry) before TP / the window's end?
  // One 1m bar touching both the entry and TP: the order inside it is unknown.
  const both_ = tpFirst && (d === 1 ? tpFirst.l <= entry : tpFirst.h >= entry);
  if (both_) notes.push('同一支 1m bar 掂晒 entry 同 TP，分唔到先後');
  else if (!filled && !partial) {
    const before = win.filter(b => b.t < (tpFirst?.t ?? Infinity));
    const deepest = before.length ? (d === 1 ? lowest(before) : highest(before)) : null, level = near ?? entry;
    const gap = deepest == null ? null : round(Math.abs(deepest - entry) / entry * 100, 2);
    if (deepest == null || d * (deepest - level) > 0)
      add('NEVER_RETURNED', `冇返到${zone ? ` zone 邊 ${px(near)}` : `入場位 ${px(entry)}`}，最近 ${px(deepest)}（差入場 ${gap ?? '?'}%）${tpFirst ? '，之後去咗 TP' : ''}`);
    else if (zone && tpFirst) add('EDGE_TAP_NO_FILL', `掂到 zone 邊 ${px(deepest)}，差入場 ${gap.toFixed(2)}%，冇入到就去咗 TP`);
  }
  // Stopped with a 1h close through the far edge after the start, up to the stop's hour: a real break, not a wick.
  if (zone && outcome === 'sl') {
    const broke = hours(bars1m, p.exitAt + H).find(h => h.t > start && d * (far - h.c) > 0);
    if (broke) add('ZONE_BROKEN', `1h 收穿 zone 邊 ${px(far)}（收 ${px(broke.c)}）→ zone 失效`);
  }
  if (outcome === 'sl') {
    // In the liquidity: the stop sits at most LIQ_ATR × ATR beyond a confirmed 1h swing or one of Fred's liq marks (known at
    // the fill), and price came back BACK_R toward TP within 24 h of the stop.
    const sw = swings(bars1m, ref), liq = known(marks, ref, past).filter(m => m.type === 'liq' && Number.isFinite(m.p1));
    const pools = [...(d === 1 ? sw.lows : sw.highs).map(x => ['swing', x]), ...liq.map(m => ['liq', m.p1])]
      .filter(([, x]) => d * (x - stop) >= 0 && d * (entry - x) > 0 && atr && d * (x - stop) <= LIQ_ATR * atr)
      .sort((a, b) => d * (a[1] - b[1]));
    const after = bars1m.filter(b => b.t > p.exitAt && b.t <= p.exitAt + DAY);
    const backBar = after.reduce((x, b) => !x || d * ((d === 1 ? b.h : b.l) - (d === 1 ? x.h : x.l)) > 0 ? b : x, null);
    const back = backBar ? d * ((d === 1 ? backBar.h : backBar.l) - stop) / risk : 0;
    if (pools.length && back >= BACK_R) {
      const [kind, x] = pools[0];
      add('STOP_IN_LIQUIDITY', `SL ${px(stop)} 喺 ${kind} ${px(x)} 外 ${inAtr(Math.abs(x - stop))} ATR，打咗之後 ${hh(p.exitAt, backBar.t)} 粒鐘反彈 ${round(back, 1)}R`);
    }
    // Hunted: TP touched within 24 h of the stop with price at most HUNT_ATR × ATR past the stop on the way.
    const hunt = after.find(hitsTp), between = hunt ? bars1m.filter(b => b.t >= p.exitAt && b.t <= hunt.t) : [];
    const past_ = hunt && atr ? d * (stop - (d === 1 ? lowest(between) : highest(between))) / atr : null;
    if (past_ != null && past_ <= HUNT_ATR)
      add('STOP_TOO_TIGHT_HUNT', `打咗 SL 之後 ${hh(p.exitAt, hunt.t)} 粒鐘去到 TP，中間只行過 SL ${round(Math.max(0, past_), 2)} ATR → SL 太緊`);
    else if (past_ != null) deepHunt = `打 SL 之後行過 SL ${round(past_, 2)} ATR 先去 TP → 唔係 SL 太緊，係方向 / timing`;
  }
  // Reached FAR of the TP distance, then stopped or back below (above) the entry.
  if (filled && outcome !== 'tp') {
    // after the fill bar: inside it the high / low may come before the fill
    const held = win.filter(b => b.t > p.fillAt && b.t <= (p.exitAt ?? end)), dist = Math.abs(target - p.fill);
    const i = !held.length ? -1 : held.findIndex(b => d * ((d === 1 ? b.h : b.l) - p.fill) >= FAR * dist);
    if (i >= 0 && (outcome === 'sl' || held.slice(i + 1).some(b => d === 1 ? b.l < entry : b.h > entry))) {
      const mfe = d === 1 ? highest(held) : lowest(held), pct = Math.round(d * (mfe - p.fill) / dist * 100);
      add('TARGET_TOO_FAR', `去到 TP 距離嘅 ${pct}% 先${outcome === 'sl' ? '打返 SL' : '返轉頭過咗入場位'}`);
    }
  }
  if (outcome === 'tp') add('CLEAN_WIN', `乾淨贏 ${round(p.r, 2)}R，最多逆向 ${round(p.mae, 2)}R`);
  if (outcome === 'sl' && !partial && !codes.some(c => ['STOP_IN_LIQUIDITY', 'STOP_TOO_TIGHT_HUNT', 'TARGET_TOO_FAR'].includes(c)))
    add('CLEAN_LOSS', deepHunt ?? `乾淨輸 ${round(p.r, 2)}R：打 SL 之後 24 粒鐘冇掃完反彈去 TP`);
  if (gap) { codes.length = 0; notes.length = 0; notes.push('K 線未去到你平倉（後 24 粒鐘），冇診斷'); }
  // 15m / 1h / 4h previous-candle High / Low known at the start (record only, core/levels.mjs): where the SL / TP sit.
  // a level the setup recorded wins per timeframe; one it could not (null: bars short at record time) is recomputed
  const calc = htfLevels(bars1m, start), levels = Object.fromEntries(Object.entries(calc).map(([k, v]) => [k, setup.levels?.[k] ?? v]));
  const vs = levelsVs(setup, levels, atr);
  if (vs.note) notes.push(vs.note);
  return { at: now, start, filled, fillAt: p.fillAt ?? null, fillType: p.fillType ?? null, fill: p.fill ?? null, outcome,
    exitAt: p.exitAt ?? null, r: p.r ?? null, mae: p.mae ?? null, mfe: p.mfe ?? null, atr, partial, codes, notes,
    levels, slVsLevels: vs.slVsLevels, tpVsLevels: vs.tpVsLevels };
}

// Lessons per source: night = evaluations made in the last 24 h (tonight's run), rolling = setups seen in the last 30 d.
// A partial evaluation counts only as outcomes.waiting, never in n, codes, top or points.
export function lessons(setups = [], { now = Date.now() } = {}) {
  // an SMC candidate linked as entered is left out: its entry row already counts
  const ok = setups.filter(s => s?.eval && !s.eval.error && Array.isArray(s.eval.codes) && !s.entered);
  const by = list => Object.fromEntries(['pmr', 'smc', 'fred'].map(src => [src, stats(list.filter(s => s.source === src))]));
  return { at: now, night: by(ok.filter(s => s.eval.at >= now - DAY)), rolling: by(ok.filter(s => s.seenAt >= now - ROLLING)) };
}
function stats(all) {
  const list = all.filter(s => !s.eval.partial), n = list.length, outcomes = { tp: 0, sl: 0, open: 0, nofill: 0, closed: 0, waiting: all.length - n }, codes = {};
  for (const s of list) {
    outcomes[s.eval.outcome] = (outcomes[s.eval.outcome] ?? 0) + 1;
    for (const c of s.eval.codes) codes[c] = (codes[c] ?? 0) + 1;
  }
  const top = Object.entries(codes).sort((a, b) => b[1] - a[1] || CODES.indexOf(a[0]) - CODES.indexOf(b[0])).slice(0, 3)
    .map(([code, k]) => ({ code, n: k, rate: round(k / n, 3) }));
  const small = n < 10;
  const points = top.map(t => { const [label, hint] = CODE_ZH[t.code] ?? [t.code, ''];
    return `${label}：${n} 個入面 ${t.n} 個（${Math.round(t.n / n * 100)}%）${hint ? ` → ${hint}` : ''}${small ? '（樣本太細）' : ''}`; });
  return { n, outcomes, codes, top, small, points };
}

// Setups to (re)evaluate: never evaluated; partial (whatever its age: it turns final once its window has passed); failed
// while seen < 7 d ago.
// A Fred setup whose plan has closed since its evaluation (another exit, or graded open / nofill) is re-picked for his real exit.
export function pickEval(state, now) {
  const plans = new Map((state?.fred?.plans ?? []).map(p => [p.id, p]));
  const moved = s => { const p = s.source === 'fred' && s.ref?.kind === 'plan' ? plans.get(s.ref.id) : null;
    return isClosed(p) && !s.eval.error && (s.eval.exitAt !== p.exitAt || ['open', 'nofill'].includes(s.eval.outcome)); };
  return (state?.setups ?? []).filter(s => !s.eval || s.eval.partial || (s.eval.error && now - s.seenAt < EVAL_WINDOW) || moved(s));
}

// One evaluation onto its setup: an error never replaces a good one (it stamps refreshFailedAt).
export function mergeEval(s, e) {
  if (e.error && s.eval && !s.eval.error) s.eval.refreshFailedAt = e.at;
  else s.eval = e;
}

// On the fresh copy: evaluations by id (an error never replaces a good one; setups gone meanwhile are skipped), then lessons.
export function mergeEvals(state, evals, now) {
  for (const s of state.setups ?? []) if (evals.has(s.id)) mergeEval(s, evals.get(s.id));
  state.lessons = lessons(state.setups ?? [], { now });
  return state;
}

const AFTER = 8 * DAY; // the 7-day walk plus the 24 h after a stop
// Fred's plan / Past setup behind a fred setup.
export const setupPlan = (state, s) => s.ref?.kind === 'past' ? state.fred?.past?.find(p => p.id === s.ref.id)
  : s.source === 'fred' ? state.fred?.plans?.find(p => p.id === s.ref?.id) : null;
// The bar source a setup is graded on: its trader's (SMC: cfg.smcSource, else cfg.pmrSource).
export const setupSource = (s, cfg) => (s.source === 'smc' ? cfg.smcSource : cfg.pmrSource) === 'mark' ? 'mark' : 'trade';

// Grades the setups of one symbol / bar source on one sequential fetch (the nightly evaluator per group, the instant pass at
// close per setup, core/instant.mjs): from the earliest start − LOOKBACK up to start + 8 d (or Fred's real exit + 24 h), capped
// at now. → Map id → evaluation; a failure is recorded per setup as { at, error }, never thrown.
export async function evaluateGroup(state, cfg, symbol, source, items, { now = Date.now(), get } = {}) {
  const out = new Map();
  let bars = null, err = null;
  try {
    const starts = items.map(({ s, plan }) => startOf(s, plan)).filter(Number.isFinite);
    const ends = items.map(({ s, plan }) => Math.max(startOf(s, plan) + AFTER, s.ref?.kind === 'plan' && isClosed(plan) ? plan.exitAt + DAY : -Infinity)).filter(Number.isFinite);
    if (!starts.length) throw new Error('no start time');
    bars = await fetchRange(symbol, Math.min(...starts) - LOOKBACK, Math.min(Math.max(...ends), now), { source, get });
    if (!bars.length) throw new Error('no bars');
  } catch (e) { err = String(e?.message ?? e); }
  for (const { s, plan } of items) {
    try {
      if (err) throw new Error(err);
      const marks = s.source === 'fred' ? plan?.marksAt ?? state.marks?.[symbol] : state.marks?.[symbol];
      out.set(s.id, evaluateSetup(s, bars, { cfg, marks, now, plan }));
    } catch (e) { out.set(s.id, { at: now, error: String(e?.message ?? e) }); }
  }
  return out;
}
