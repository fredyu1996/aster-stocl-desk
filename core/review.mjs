// Fred's trade review (2026-11-30: 「點簡OB, FVG, 點放target 同SL」): features of his zone, SL and target on one closed plan
// or resolved Past setup, plus a few fixed Cantonese verdicts; drawStats aggregates them for the Digest. Pure, record only.
// No look-ahead: "what he saw" (zone pick, freshness, ATR, swings, fib, liquidity) uses marks with `at` <= fill time and
// 1m bars closed <= fill time; MAE / MFE / penetration / brokeClose use bars fill → exit; `hunted` / `pastStopAtr` use
// exit → exit + 24 h.
import { fetchBars } from './aster.mjs';
import { tfMs } from './miss.mjs';
import { MIN } from './pmr.mjs';

const H = 60 * MIN;
const HUNT_MS = 24 * H; // stop-hunt window after the exit
const REVERSED_PCT = 80; // stopped after reaching this % of the target distance
const LIQ_ATR = 0.2; // target within this × ATR of a swing / liq mark = at liquidity
const HUNT_TIGHT_ATR = 1; // hunted with price at most this × ATR past the stop = 「SL 可能太緊」 (controller ruling 2026-11-30)
const tightHunt = sl => !!sl?.hunted && sl.pastStopAtr != null && sl.pastStopAtr <= HUNT_TIGHT_ATR;
const round = (x, d) => x == null || !Number.isFinite(x) ? null : Math.round(x * 10 ** d) / 10 ** d;

// 1h bars (t = close time) from 1m bars closed <= at.
export function hours(bars1m, at) {
  const m = new Map();
  for (const b of bars1m) {
    if (b.t > at) continue;
    const open = Math.floor((b.t - MIN) / H) * H, h = m.get(open);
    if (!h) m.set(open, { t: open + H, o: b.o, h: b.h, l: b.l, c: b.c, last: b.t });
    else { h.h = Math.max(h.h, b.h); h.l = Math.min(h.l, b.l); if (b.t > h.last) { h.c = b.c; h.last = b.t; } }
  }
  return [...m.values()].filter(h => h.t <= at).sort((a, b) => a.t - b.t);
}

// Mean true range of the last n 1h bars closed <= at (plain mean, not Wilder); null without bars.
export function atr1h(bars1m, at, n = 14) {
  const hs = hours(bars1m, at);
  const tr = hs.map((h, i) => i ? Math.max(h.h - h.l, Math.abs(h.h - hs[i - 1].c), Math.abs(h.l - hs[i - 1].c)) : h.h - h.l).slice(-n);
  return tr.length ? tr.reduce((s, x) => s + x, 0) / tr.length : null;
}

// 3-bar fractals on 1h bars closed <= at: a bar's high (low) beats both neighbours; the right neighbour closed <= at too.
export function swings(bars1m, at) {
  const hs = hours(bars1m, at), highs = [], lows = [];
  for (let i = 1; i < hs.length - 1; i++) {
    if (hs[i].h > hs[i - 1].h && hs[i].h > hs[i + 1].h) highs.push(hs[i].h);
    if (hs[i].l < hs[i - 1].l && hs[i].l < hs[i + 1].l) lows.push(hs[i].l);
  }
  return { highs, lows };
}

// Fill / exit time of a closed plan, or of a Past setup from its hindsight walk (fill unknown → the entry minute T).
const times = item => ({ fillT: item.fillAt ?? item.miss?.hind?.fillAt ?? item.miss?.T, exitT: item.exitAt ?? item.miss?.hind?.exitAt });
// A manual close (status 'closed', 我平咗倉) is won / lost by the sign of its R.
const outcome = item => item.status === 'won' || item.status === 'lost' ? item.status
  : item.status === 'closed' ? (item.r > 0 ? 'won' : 'lost')
  : ({ target: 'won', stop: 'lost' })[item.miss?.hind?.result] ?? null;
// Fred's hand-drawn marks he could have seen at `at` (auto marks never count, invariant 7), oldest drawn first. A Coming
// plan's marks count when drawn (`at`) by then; a Past setup's are drawn in hindsight, so they count by chart time
// (min(t1, t2) <= at). No `at` / `t1` = before.
const seen = (item, at) => (item.marksAt ?? []).filter(m => m && !m.auto
  && (item.kind === 'past' ? Math.min(m.t1 ?? -Infinity, m.t2 ?? m.t1 ?? -Infinity) : m.at ?? -Infinity) <= at)
  .sort((a, b) => (a.at ?? -Infinity) - (b.at ?? -Infinity));
// Lowest low / highest high of bars (a loop: spread would overflow on very long holds).
const lowest = bars => bars.reduce((x, b) => Math.min(x, b.l), Infinity), highest = bars => bars.reduce((x, b) => Math.max(x, b.h), -Infinity);

export function reviewTrade(item, { bars1m = [] } = {}) {
  const result = outcome(item), { fillT, exitT } = times(item);
  // stop-exit features (hunted, reversed, stop placement verdicts) only after a stop; a manual close gets its own line
  const manual = item.status === 'closed', stopped = result === 'lost' && !manual;
  if (!result || fillT == null || exitT == null) throw new Error('not a closed trade');
  const d = item.direction, entry = item.entry, fill = item.fill ?? entry;
  const risk = item.riskUnit ?? Math.abs(entry - item.stop), tpDist = Math.abs(item.target - entry);
  const atr = atr1h(bars1m, fillT), perAtr = x => atr ? x / atr : null;
  const marks = seen(item, fillT), sw = swings(bars1m, fillT);
  const during = bars1m.filter(b => b.t >= fillT && b.t <= exitT); // includes the fill bar, like walkPlan's MAE / MFE
  const worst = during.length ? (d === 1 ? lowest(during) : highest(during)) : fill;
  const best = during.length ? (d === 1 ? highest(during) : lowest(during)) : fill;

  // Zone: same-direction OB / FVG holding the entry, latest drawn; else the latest one holding it.
  const holding = marks.filter(m => (m.type === 'ob' || m.type === 'fvg') && Number.isFinite(m.p2) && Math.min(m.p1, m.p2) <= entry && entry <= Math.max(m.p1, m.p2));
  const zm = holding.filter(m => m.dir === (d === 1 ? 'bull' : 'bear')).at(-1) ?? holding.at(-1);
  // No snapshot (plans closed before marksAt existed): zone unknown, not "outside his zones".
  let zone = item.marksAt == null ? 'unknown' : null;
  if (zm) {
    const lo = Math.min(zm.p1, zm.p2), hi = Math.max(zm.p1, zm.p2), w = hi - lo;
    const near = d === 1 ? hi : lo, far = d === 1 ? lo : hi;
    // An earlier retest = a visit that touched the zone AND left it again on the return side (above for a long, below for
    // a short) before the fill, after price first left it: the approach that reaches the entry is not one. From the first
    // 1m bar after the origin candle (min(t1, t2) + tf; the box's right edge is ignored, Fred drags boxes forward) up to
    // the fill bar (excluded).
    const origin = Math.min(zm.t1, zm.t2 ?? zm.t1) + tfMs(zm.tf);
    let left = false, inside = false, visits = 0;
    for (const b of bars1m) {
      if (b.t - MIN < origin || b.t >= fillT) continue;
      const away = d === 1 ? b.l > hi : b.h < lo;
      if (away) { if (inside) visits++; left = true; inside = false; } else if (left && b.l <= hi && b.h >= lo) inside = true;
    }
    const fib = marks.filter(m => m.type === 'fib' && Number.isFinite(m.p2) && m.p2 !== m.p1).at(-1);
    zone = {
      type: zm.type, tf: zm.tf, widthAtr: round(perAtr(w), 2),
      depthPct: round(w ? Math.abs(near - entry) / w * 100 : 0, 1),
      firstRetest: visits === 0,
      fib: fib ? round((fib.p2 - entry) / (fib.p2 - fib.p1), 3) : null,
      maxPenPct: round(w ? Math.max(0, d * (near - worst)) / w * 100 : 0, 1),
      brokeClose: hours(bars1m, exitT).some(h => h.t > fillT && d * (far - h.c) > 0),
    };
  }

  // SL: nearest confirmed swing on the stop side; hunted = stopped, then the target touched within 24 h; pastStopAtr = how
  // far price went beyond the stop from the stop bar to that touch, in ATR (≤ HUNT_TIGHT_ATR = a tight SL, else a deep run).
  const stopSide = d === 1 ? sw.lows.filter(p => p < entry) : sw.highs.filter(p => p > entry);
  const swing = stopSide.length ? stopSide.reduce((x, p) => d === 1 ? Math.max(x, p) : Math.min(x, p)) : null;
  const hunt = stopped ? bars1m.find(b => b.t > exitT && b.t <= exitT + HUNT_MS && (d === 1 ? b.h >= item.target : b.l <= item.target)) : null;
  const between = hunt ? bars1m.filter(b => b.t >= exitT && b.t <= hunt.t) : [];
  const sl = {
    atr: round(perAtr(Math.abs(entry - item.stop)), 2), pct: round(Math.abs(entry - item.stop) / entry * 100, 2),
    beyondSwing: swing == null ? null : d * (swing - item.stop) > 0 ? 'swing' : 'inside',
    maeR: (manual ? null : item.mae) ?? round(d * (worst - fill) / risk, 2), hunted: !!hunt, huntedAfterH: hunt ? round((hunt.t - exitT) / H, 1) : null,
    pastStopAtr: hunt ? round(perAtr(Math.max(0, d * (item.stop - (d === 1 ? lowest(between) : highest(between))))), 2) : null,
  };

  // Target: at an opposing confirmed swing or one of his liq marks (± LIQ_ATR × ATR); MFE as % of the target distance.
  const tol = LIQ_ATR * (atr ?? 0), pools = [...(d === 1 ? sw.highs : sw.lows), ...marks.filter(m => m.type === 'liq').map(m => m.p1)];
  // The walk's own MFE (R × riskUnit) when the plan has one; else from the bars fill → exit (Past setups, manual closes:
  // the walk may have run past his close).
  const mfeDist = !manual && typeof item.mfe === 'number' && Number.isFinite(item.riskUnit) ? item.mfe * item.riskUnit : d * (best - fill);
  const mfePct = round(Math.abs(item.target - fill) ? mfeDist / Math.abs(item.target - fill) * 100 : null, 1);
  const tp = {
    r: round(tpDist / Math.abs(entry - item.stop), 2), atr: round(perAtr(tpDist), 2),
    atLiquidity: pools.some(p => Math.abs(p - item.target) <= tol), mfePct,
    reachedThenReversed: stopped && mfePct >= REVERSED_PCT,
  };

  // Verdicts: fixed rules, first to last; each one line.
  const verdicts = [], z = zone === 'unknown' ? null : zone;
  if (zone === 'unknown') verdicts.push('冇記錄你嘅標記');
  else if (!zone) verdicts.push('入場位唔喺你畫嘅 OB / FVG 入面');
  if (manual) verdicts.push(`你手動平倉：R ${round(item.r, 2)}，MFE 去到 Target 嘅 ${mfePct == null ? '?' : Math.round(mfePct)}%`);
  if (tightHunt(sl)) verdicts.push(`SL ${sl.atr ?? '?'} ATR，打咗之後 ${sl.huntedAfterH} 粒鐘去到 Target → 俾人掃 stop，SL 可能太緊`);
  else if (sl.hunted) verdicts.push(`打咗 SL 之後 ${sl.huntedAfterH} 粒鐘去到 Target，但中間行過 SL ${sl.pastStopAtr ?? '?'} ATR → 唔係 SL 太緊，係方向 / timing`);
  if (tp.reachedThenReversed) verdicts.push(`去到 Target 嘅 ${Math.round(mfePct)}% 先折返 → Target 可能太遠`);
  if (z?.brokeClose && stopped) verdicts.push('1h 收穿你個 zone → zone 失效，stop 合理');
  if (stopped && sl.beyondSwing === 'inside' && !z?.brokeClose) verdicts.push('SL 冇放過最近嘅 1h swing → 可以考慮放喺 swing 外面');
  if (z && !z.firstRetest) verdicts.push(result === 'won' ? '唔係第一次回踩都贏' : '唔係第一次回踩，zone 已經俾人試過 → 揀新鮮啲嘅 zone');
  return { zone, sl, tp, verdicts };
}

// Aggregates over items with a good review (no review / review.error ignored), Coming plans and Past setups apart (Past
// setups are picked in hindsight: their win rates run high). Rates are fractions of the losers (only a stopped trade can be
// hunted or reverse; huntedRate counts only a tight SL); winRate per zone type / tf over items with a zone ('unknown' = no
// snapshot, left out of zone / tf stats but kept in SL / target stats).
export function drawStats(items = []) {
  // a partial review (before exit + 24 h) is not final yet: left out
  const ok = items.filter(i => i?.review && !i.review.error && !i.review.partial && outcome(i)), coming = ok.filter(i => i.kind !== 'past');
  return { n: ok.length, coming: kindStats(coming), past: kindStats(ok.filter(i => i.kind === 'past')) };
}
function kindStats(items) {
  const rows = items.map(i => ({ won: outcome(i) === 'won', stop: i.status !== 'closed', r: i.review }));
  const avg = xs => { const v = xs.filter(Number.isFinite); return v.length ? round(v.reduce((s, x) => s + x, 0) / v.length, 3) : null; };
  const side = list => ({ n: list.length, slAtr: avg(list.map(x => x.r.sl?.atr)), tpR: avg(list.map(x => x.r.tp?.r)),
    zoneWidthAtr: avg(list.map(x => x.r.zone?.widthAtr)), depthPct: avg(list.map(x => x.r.zone?.depthPct)) });
  // hunted / reversed only happen after a stop: their rates are over stop exits, manual losses left out
  const lost = rows.filter(x => !x.won), stops = lost.filter(x => x.stop), rate = k => stops.length ? round(k / stops.length, 3) : null;
  const group = key => {
    const out = {};
    for (const x of rows.filter(x => x.r.zone && typeof x.r.zone === 'object')) (out[key(x.r.zone)] ??= []).push(x);
    return Object.fromEntries(Object.entries(out).map(([k, l]) => [k, { n: l.length, winRate: round(l.filter(x => x.won).length / l.length, 3) }]));
  };
  return {
    n: rows.length, byOutcome: { won: side(rows.filter(x => x.won)), lost: side(lost) },
    huntedRate: rate(stops.filter(x => tightHunt(x.r.sl)).length), reversedRate: rate(stops.filter(x => x.r.tp?.reachedThenReversed).length),
    byZone: { OB: { n: 0, winRate: null }, FVG: { n: 0, winRate: null }, ...group(z => z.type.toUpperCase()) }, byTf: group(z => z.tf),
  };
}

const RETRY = 30 * MIN, FETCH_CHUNK = 7 * 24 * H; // one fetchBars call reads at most 8 × 1500 min: 7 d fits
// The next item to review (the nightly evaluator loops until none), from closed plans (won / lost / manual 'closed') and resolved Past setups (事後 target / stop), oldest exit
// first: one with no review (no wait: Fred 2026-12-02), then a partial one (reviewed before exit + 24 h, the stop-hunt
// window) from an earlier run, then a failed one (review.error) 30 min after its last run. A final review is never re-run.
export function pickReview(state, now) {
  const items = [...(state.fred?.plans ?? []), ...(state.fred?.past ?? [])]
    .filter(i => outcome(i) && times(i).exitT != null).sort((a, b) => times(a).exitT - times(b).exitT);
  const done = items.filter(i => times(i).exitT <= now), last = r => Math.max(r.at, r.refreshFailedAt ?? -Infinity);
  return done.find(i => !i.review) ?? done.find(i => i.review.partial && !i.review.error && last(i.review) < now)
    ?? done.find(i => i.review?.error && now - i.review.at >= RETRY) ?? null;
}

// 1m bars (t = close time) closing in (from, to], fetched in 7-day chunks one after another (Aster answers 429 to bursts).
export async function fetchRange(symbol, from, to, { source = 'trade', get } = {}) {
  const raw = [];
  for (let s = from; s < to; s += FETCH_CHUNK)
    raw.push(...await fetchBars(symbol, { since: s - 1, minutes: FETCH_CHUNK / MIN, now: Math.min(s + FETCH_CHUNK, to), source, get }));
  const seen = new Set();
  return raw.sort((a, b) => a.t - b.t).filter(b => !seen.has(b.t) && seen.add(b.t));
}

// Fetches its own 1m bars of cfg.pmrSource for [fill − 4 d, min(exit + 24 h, now)] (the 4 d before the fill feed ATR,
// swings and firstRetest), then reviews. Never rejects. Run by the nightly evaluator (bot/evaluate.mjs).
export async function analyzeTrade(state, item, { now, get } = {}) {
  try {
    const { fillT, exitT } = times(item);
    if (fillT == null || exitT == null) throw new Error('not a closed trade');
    const source = state.cfg?.pmrSource === 'mark' ? 'mark' : 'trade';
    const bars1m = await fetchRange(item.symbol, fillT - 4 * 24 * H, Math.min(exitT + HUNT_MS, now), { source, get });
    // an empty (pre-listing / outage) window would give a believable wrong review: an error, retried in 30 min
    if (!bars1m.length) throw new Error('no bars');
    return { at: now, ...reviewTrade(item, { bars1m, cfg: state.cfg }), partial: now < exitT + HUNT_MS };
  } catch (e) { return { at: now, error: String(e?.message ?? e) }; }
}

// A failed run (e.g. a browser 429 after the cloud succeeded) never replaces a good review; it only stamps refreshFailedAt.
export function applyReview(state, id, review) {
  const it = state.fred?.plans?.find(x => x.id === id) ?? state.fred?.past?.find(x => x.id === id);
  if (it && review?.error && it.review && !it.review.error) it.review.refreshFailedAt = review.at;
  else if (it) it.review = review;
  return !!it;
}
