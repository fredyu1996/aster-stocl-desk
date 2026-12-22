// Desk state and one trading cycle. The same code runs in the browser and in the cloud bot (bot/run.mjs).
// Paper only: fills, stops and targets are simulated on completed Aster 1m bars.
import { MIN, PMR_PRESETS, PMR_PRESET_DEFAULT, PMR_PRESET_REV, Scanner, fiveMinute, intel } from './pmr.mjs';
import { postmortem } from './postmortem.mjs';
import { autoLearn, learnSummary, learningRows } from './learn.mjs';
import { newsTag } from './news.mjs';
import { timeMachine } from './timemachine.mjs';
import { FRED_TOL_PCT, trackFred } from './fred.mjs';
import { normalizeReviewMarks } from './reviewmarks.mjs';
import { recordSetups } from './setups.mjs';
import { grade, learn, markCheck, preTrade, ruleKey, sizeFor, timeExitMs } from './reviewer.mjs';

export const START = 1000;
export const DEFAULT_CFG = {
  on: true, universe: 10, minVolume: 300_000, always: [], exclude: [],
  riskPct: 1, maxNotional: 1000, levCap: 10, maxOpen: 3,
  fee: 0.0004, slip: 0.0005, minNetRR: PMR_PRESETS[PMR_PRESET_DEFAULT].minNetRR, maxSpreadPct: 0.15, timeExitMin: PMR_PRESETS[PMR_PRESET_DEFAULT].timeExitMin,
  // Bar sources (Fred, 2026-11-26: 改用 mark price). The SMC Trader stays on traded klines by default: on 499 days of mark
  // klines it took 0 trades (2026-11-26 backtest); Settings switches either.
  pmrSource: 'mark', smcSource: 'trade',
  // Fred's own plans fill at market once price comes within this % of his entry (core/fred.mjs walkPlan, invariant 14).
  fredTolPct: FRED_TOL_PCT,
  // Data-collection mode (Fred, 2026-11-29: 「traders 既思路唔洗比 reviewer 限制住先，因為我地而家係要收集多啲 trade」):
  // pmr = take proposals the Reviewer would decline for net R:R (net reward still > 0), approved / learned rules or not being a
  // pick; smc = run the SMC Trader without the crypto Reviewer's rules (SMC_ADJ, the raw settings). Risk sizing, one position
  // per symbol, max open, spread, exchange size and Fred's own mark veto still apply. Always on: `normalize` forces it.
  collect: { pmr: true, smc: true },
  picks: 6, picksOnly: true, smcScope: 'watch', pmrPreset: PMR_PRESET_DEFAULT, presetRev: PMR_PRESET_REV, pmr: { ...PMR_PRESETS[PMR_PRESET_DEFAULT].pmr },
};
// Switch the PMR Trader to a preset: its Scanner params and its net R:R floor move together.
export function applyPmrPreset(cfg, name) {
  const p = PMR_PRESETS[name];
  if (!p) return cfg;
  return Object.assign(cfg, { pmrPreset: name, pmr: { ...p.pmr }, minNetRR: p.minNetRR, timeExitMin: p.timeExitMin ?? null });
}

// Screener picks: the shortlist posted on the north wall. The Trader only takes PMR proposals on these.
// Order: symbols either account holds, Fred's pins, symbols the SMC Trader is in a zone on, then furthest PMR stage, then
// 24h volume. Fred's skips are left out.
export const STAGE = { QUALIFIED: 6, LTF_CONFIRMED: 5, POI_TOUCHED: 4, WAIT_RETEST: 3, WAIT_POI: 2, PATTERN_CONFIRMED: 1 };
export function choosePicks(scan, { board = [], pins = [], skips = [], held = [], smc = [], n = 6 } = {}) {
  const vol = new Map(board.map((r, i) => [r.symbol, i]));
  const why = s => held.includes(s.symbol) ? 'held' : pins.includes(s.symbol) ? 'pinned' : smc.includes(s.symbol) ? 'smc' : STAGE[s.status] ? 'setup' : 'volume';
  const rank = { held: 4, pinned: 3, smc: 2, setup: 1, volume: 0 };
  const rows = scan.filter(s => s?.symbol && (held.includes(s.symbol) || !skips.includes(s.symbol))).map(s => ({ s, why: why(s) }));
  rows.sort((a, b) => rank[b.why] - rank[a.why] || (STAGE[b.s.status] ?? 0) - (STAGE[a.s.status] ?? 0) ||
    (vol.get(a.s.symbol) ?? 1e9) - (vol.get(b.s.symbol) ?? 1e9));
  return rows.filter((r, i) => i < n || r.why === 'held' || r.why === 'pinned')
    .map(({ s, why }) => ({ symbol: s.symbol, why, status: s.status, reason: s.reason ?? null, price: s.price ?? s.last?.c ?? null }));
}
const heldSymbols = s => [...s.orders, ...s.positions].map(x => x.symbol).concat(Object.keys(s.smc?.acct?.pos ?? {}));
const smcZones = s => (s.smc?.scan?.cands ?? []).map(c => `${c.b}USDT`);
export const pickInput = s => ({ board: s.board, pins: s.pins, skips: s.skips, held: heldSymbols(s), smc: smcZones(s), n: s.cfg.picks });

export function freshState() {
  return { v: 1, cfg: { ...DEFAULT_CFG, collect: { ...DEFAULT_CFG.collect } }, acct: { start: START, balance: START, equity: START, peak: START, maxDD: 0 },
    seen: {}, orders: [], positions: [], trades: [], decisions: [], events: [], intel: [], reviews: {},
    rules: { active: [], decided: {}, proposals: [], log: [] }, learn: null, scan: [], board: [], cloud: null, lastCycle: null,
    picks: [], pins: [], skips: [], marks: {}, market: null, fred: { plans: [], past: [] }, setups: [], reviewMarks: {} };
}

export function normalize(state) {
  const base = freshState();
  const s = Object.assign(base, state ?? {});
  s.cfg = Object.assign({ ...DEFAULT_CFG }, state?.cfg ?? {});
  // Permanent (Fred, 2026-12-02: the Reviewer evaluates, it does not block): whatever an account saved, collection mode is on.
  s.cfg.collect = { ...DEFAULT_CFG.collect };
  // Accounts saved before presets existed ran v1.4 (pmr {}); Fred switched them to the default preset on 2026-11-26.
  // Fred moved live paper to a new default (rev 1 = loose-2.5R, 2026-11-26; rev 2 = loose-1.5R-hold, 2026-11-26; rev 3 = loose-1.5R-r720, 2026-12-03): an account
  // saved under an older rev takes the new default once; his own choice after that stands.
  if (state?.cfg && !((state.cfg.presetRev ?? (state.cfg.pmrPreset ? 1 : 0)) >= PMR_PRESET_REV)) {
    applyPmrPreset(s.cfg, PMR_PRESET_DEFAULT); s.cfg.presetRev = PMR_PRESET_REV;
  }
  s.acct = Object.assign(base.acct, state?.acct ?? {});
  s.rules = Object.assign({ active: [], decided: {}, proposals: [], log: [] }, state?.rules ?? {});
  for (const k of ['picks', 'pins', 'skips']) if (!Array.isArray(s[k])) s[k] = [];
  if (!s.marks || typeof s.marks !== 'object' || Array.isArray(s.marks)) s.marks = {};
  if (!s.fred || typeof s.fred !== 'object' || !Array.isArray(s.fred.plans)) s.fred = { plans: [], past: [] };
  if (!Array.isArray(s.fred.past)) s.fred.past = [];
  if (!Array.isArray(s.setups)) s.setups = [];
  s.reviewMarks = normalizeReviewMarks(s.reviewMarks); // history-viewer labels per item, never state.marks (core/reviewmarks.mjs)
  if (s.smc && typeof s.smc === 'object') for (const k of ['trades', 'decisions']) if (!Array.isArray(s.smc[k])) s.smc[k] = [];
  return s;
}

const fix = n => Math.round(n * 1e6) / 1e6;

function event(state, t, agent, title, text, symbol) {
  state.events.unshift({ t, agent, title, text, symbol });
}

function closePosition(state, p, bar, price, reason, cfg) {
  const d = p.direction;
  const gross = d * (price - p.entry) * p.qty;
  const fees = (p.entry + price) * p.qty * cfg.fee;
  const pnl = fix(gross - fees - (p.fundingPaid ?? 0));
  state.acct.balance = fix(state.acct.balance + pnl);
  const trade = { ...p, exit: price, exitAt: bar.t, reason, pnl, fees: fix(fees), r: fix(pnl / p.riskUSDT), marketAtExit: state.market?.exposure?.recommendation ?? null };
  trade.grade = grade(trade);
  state.trades.unshift(trade);
  state.positions = state.positions.filter(x => x.id !== p.id);
  event(state, bar.t, 'trader', 'CLOSED', `${p.symbol} ${reason} · ${pnl >= 0 ? '+' : '−'}$${Math.abs(pnl).toFixed(2)} (${trade.r.toFixed(2)}R)`, p.symbol);
  event(state, bar.t, 'reviewer', `GRADE ${trade.grade.letter}`, `${p.symbol} ${trade.grade.items.filter(i => i.ok).length}/${trade.grade.items.length} ✓ · ${trade.r.toFixed(2)}R`, p.symbol);
}

// Walk completed 1m bars after `checkedTo` for one open position. Stop wins when stop and target share a bar.
function manage(state, p, bars, cfg, funding) {
  const d = p.direction;
  for (const b of bars) {
    if (b.t <= p.checkedTo || b.t < p.entryAt) continue;
    p.checkedTo = b.t;
    p.mark = b.c;
    // MAE / MFE in R of planned risk per unit (for the weekly digest).
    const unit = p.riskUSDT / p.qty;
    if (unit > 0) {
      p.mae = fix(Math.min(p.mae ?? 0, (d === 1 ? b.l - p.entry : p.entry - b.h) / unit));
      p.mfe = fix(Math.max(p.mfe ?? 0, (d === 1 ? b.h - p.entry : p.entry - b.l) / unit));
    }
    if (p.fundNext && b.t >= p.fundNext) {
      p.fundingPaid = fix((p.fundingPaid ?? 0) + d * (p.fundRate ?? 0) * p.entry * p.qty);
      p.fundNext = p.fundNext + 8 * 60 * MIN;
    }
    const stopHit = d === 1 ? b.l <= p.stop : b.h >= p.stop;
    const targetHit = b.t > p.entryAt && (d === 1 ? b.h >= p.target : b.l <= p.target);
    if (stopHit) {
      const at = d === 1 ? Math.min(b.o, p.stop) : Math.max(b.o, p.stop);
      return closePosition(state, p, b, fix(at * (1 - d * cfg.slip)), 'Stop', cfg);
    }
    if (targetHit) {
      const at = d === 1 ? Math.max(b.o, p.target) : Math.min(b.o, p.target);
      return closePosition(state, p, b, fix(at * (1 - d * cfg.slip)), 'Target', cfg);
    }
    if (b.t >= p.entryAt + timeExitMs(cfg)) return closePosition(state, p, b, fix(b.c * (1 - d * cfg.slip)), 'Time exit', cfg);
  }
  if (funding && !p.fundNext) Object.assign(p, { fundNext: funding.next, fundRate: funding.rate });
}

// Pending limit at the FVG midpoint: fills on the first bar that opened after the order went live and trades through it.
function work(state, o, bars, scanner, cfg, funding) {
  const live = scanner?.proposals.find(p => p.id === o.id);
  const endedAt = live?.endedAt ?? Infinity;
  for (const b of bars) {
    if (b.t <= o.checkedTo) continue;
    if (b.t - MIN < o.activeAfter) { o.checkedTo = b.t; continue; }
    if (b.t > o.plan.expiresAt || b.t > endedAt) {
      state.orders = state.orders.filter(x => x.id !== o.id);
      const reason = b.t > endedAt ? live.endReason : 'ENTRY_WINDOW_PASSED';
      state.decisions.unshift({ id: o.id, t: b.t, symbol: o.symbol, status: 'No fill', reason, plan: o.plan });
      event(state, b.t, 'trader', 'NO FILL', `${o.symbol} limit cancelled · ${reason.toLowerCase().replaceAll('_', ' ')}.`, o.symbol);
      return;
    }
    o.checkedTo = b.t;
    const d = o.direction;
    if (d === 1 ? b.l > o.entry : b.h < o.entry) continue;
    const price = d === 1 ? Math.min(b.o, o.entry) : Math.max(b.o, o.entry);
    state.orders = state.orders.filter(x => x.id !== o.id);
    const p = { ...o, entry: price, entryAt: b.t, checkedTo: b.t - MIN, mark: b.c };
    delete p.activeAfter;
    state.positions.push(p);
    event(state, b.t, 'trader', 'FILLED', `${o.symbol} ${d === 1 ? 'long' : 'short'} ${o.qty} @ ${price} · stop ${o.stop} · target ${o.target}`, o.symbol);
    manage(state, p, bars, cfg, funding);
    return;
  }
}

export function equityOf(state) {
  const open = state.positions.reduce((s, p) => s + p.direction * ((p.mark ?? p.entry) - p.entry) * p.qty - (p.fundingPaid ?? 0), 0);
  return fix(state.acct.balance + open);
}

// One cycle: scan → manage orders/positions → review new proposals → grade → learn. `market` comes from loadMarket().
export function cycle(input, market, { now = market.t, by = 'cloud', makeScanner = (symbol, series, opts) => new Scanner(symbol, series, opts), evidence = true } = {}) {
  const state = normalize(structuredClone(input));
  const cfg = state.cfg;
  const { universe, bars, book, funding } = market;
  // Market posture (core/regime.mjs) is loaded at most hourly by the runner; record only, never a gate.
  if (market.posture && !(state.market?.at > market.posture.at)) state.market = market.posture;
  const scanners = {};
  const intelItems = [];
  for (const symbol of universe.watch) {
    const series = bars[symbol] ?? [];
    if (!series.length) continue;
    const sc = makeScanner(symbol, series, { tickSize: universe.specs[symbol]?.tickSize, params: cfg.pmr });
    scanners[symbol] = sc;
    // Mark-price bars have no volume: taker-flow / volume intel comes from traded klines when they are loaded.
    const traded = market.tradeBars && market.tradeBars !== bars ? market.tradeBars[symbol] : null;
    intelItems.push(...intel(traded ? { symbol, history: { 5: fiveMinute(traded) } } : sc));
  }

  for (const o of [...state.orders]) work(state, o, bars[o.symbol] ?? [], scanners[o.symbol], cfg, funding[o.symbol]);
  for (const p of [...state.positions]) manage(state, p, bars[p.symbol] ?? [], cfg, funding[p.symbol]);

  state.board = universe.board.slice(0, 40);
  state.picks = choosePicks(Object.values(scanners).map(sc => ({ ...sc.summary(), price: sc.last?.c })), pickInput(state));
  const picked = new Set(state.picks.map(p => p.symbol));

  const lastClosed = Math.floor(now / MIN) * MIN;
  const proposals = Object.values(scanners).flatMap(sc => sc.proposals)
    .filter(p => !state.seen[p.id] && p.expiresAt > lastClosed && !(p.endedAt <= lastClosed)).sort((a, b) => a.signalAt - b.signalAt);
  for (const plan of proposals) {
    state.seen[plan.id] = now;
    event(state, plan.signalAt, 'trader', 'PROPOSAL', `${plan.symbol} ${plan.direction === 1 ? 'long' : 'short'} @ ${plan.entry} · ${plan.pattern.type.replaceAll('_', ' ')} · ${plan.grade}`, plan.symbol);
    const openNotional = state.positions.reduce((s, p) => s + p.entry * p.qty, 0) + state.orders.reduce((s, o) => s + o.entry * o.qty, 0);
    const mk = markCheck(plan, state.marks[plan.symbol]);
    plan.marks = mk.summary;
    // Time Machine and news: record-only inputs, also features the Reviewer learns from (core/learn.mjs).
    plan.tm = market.bars5?.[plan.symbol] ? timeMachine(plan, market.bars5[plan.symbol], { n: 5000 }) : null;
    plan.news = market.news?.[plan.symbol] ? newsTag(market.news[plan.symbol], plan.signalAt) : null;
    const ex = state.market?.exposure;
    plan.market = ex ? { rec: ex.recommendation, ceiling: ex.ceiling, breadth: state.market.breadth?.zone ?? null, uptrend: state.market.uptrend?.zone ?? null, at: state.market.at } : null;
    const collect = !!cfg.collect?.pmr, outside = cfg.picksOnly && !picked.has(plan.symbol);
    const decision = !cfg.on ? { ok: false, reason: 'TRADING_OFF' } : outside && !collect ? { ok: false, reason: 'NOT_IN_PICKS' }
      : mk.veto ? { ok: false, reason: mk.veto } : preTrade(plan, {
      cfg, equity: equityOf(state), openNotional, openCount: state.positions.length + state.orders.length,
      holding: [...state.positions, ...state.orders].some(x => x.symbol === plan.symbol),
      spec: universe.specs[plan.symbol], book: book[plan.symbol], funding: funding[plan.symbol], active: state.rules.active,
    }, { bypass: collect ? ['rules', 'netrr'] : [] });
    if (decision.ok && outside) { decision.waived = ['NOT_IN_PICKS', ...(decision.waived ?? [])]; decision.reason = 'COLLECT'; }
    // What the Reviewer would have said: 'pass', or the gates waived in collection mode (a learning feature, core/learn.mjs).
    if (decision.ok) plan.gate = decision.waived?.length ? decision.waived.join(' + ') : 'pass';
    state.decisions.unshift({ id: plan.id, t: now, symbol: plan.symbol, status: decision.ok ? 'Approved' : 'Declined', reason: decision.reason, plan,
      netRR: decision.size?.netRR ?? decision.netRR ?? null, ...(decision.waived?.length ? { waived: decision.waived } : {}) });
    if (!decision.ok) {
      event(state, now, 'reviewer', 'DECLINED', `${plan.symbol} · ${decision.reason}`, plan.symbol);
      continue;
    }
    const { qty, riskUSDT, netRR } = decision.size;
    event(state, now, 'reviewer', decision.waived?.length ? 'COLLECT' : 'APPROVED', `${plan.symbol} qty ${qty} · risk $${riskUSDT.toFixed(2)} · net R:R ${netRR.toFixed(2)}${decision.waived?.length ? ` · waived: ${decision.waived.join(' + ')}` : ''}`, plan.symbol);
    const order = { id: plan.id, symbol: plan.symbol, direction: plan.direction, entry: plan.entry, stop: plan.stop, target: plan.target,
      qty, riskUSDT: fix(riskUSDT), netRR: fix(netRR), plan, by, activeAfter: lastClosed, checkedTo: lastClosed };
    state.orders.push(order);
    work(state, order, bars[plan.symbol] ?? [], scanners[plan.symbol], cfg, funding[plan.symbol]);
  }

  postmortem(state, { bars, scanners, cfg, now });
  // Fred's own Entry / SL / Target plans (core/fred.mjs, invariant 14): record only, after the traders, never throws.
  trackFred(state, bars, { now, cfg });
  // Setup log (core/setups.mjs): PMR POIs, linked proposals, Fred's plans / Past setups. Record only.
  // A recording bug must never abort the cycle after orders / positions changed.
  try { recordSetups(state, { scanners, now, bars }); delete state.setupsError; }
  catch (e) { state.setupsError = String(e?.message ?? e).slice(0, 300); }

  const equity = equityOf(state);
  Object.assign(state.acct, { equity, peak: Math.max(state.acct.peak, equity) });
  state.acct.maxDD = Math.max(state.acct.maxDD, (state.acct.peak - equity) / state.acct.peak);
  state.rules.proposals = learn(state.trades, state.reviews, { ...state.rules.decided,
    ...Object.fromEntries(state.rules.active.map(r => [ruleKey(r), 'active'])) });
  // Self-learning (Fred, 2026-11-27): learn from the backtest sample, live trades and replayed declines; auto rules go live at once.
  if (market.learn && !(state.learn?.t > market.learn.t)) state.learn = market.learn;
  const rows = learningRows(state);
  const res = autoLearn(rows, state.rules.active, state.rules.decided, { now });
  state.rules.active = res.active;
  for (const r of res.added) { state.rules.log.unshift({ t: now, kind: 'learned', key: ruleKey(r), evidence: r.evidence }); event(state, now, 'reviewer', 'LEARNED', `${r.value} · ${r.evidence}`); }
  for (const r of res.retired) { state.rules.log.unshift({ t: now, kind: 'retired', key: ruleKey(r), evidence: r.why }); event(state, now, 'reviewer', 'RETIRED', `${r.value} · ${r.why}`); }
  state.rules.log = state.rules.log.slice(0, 50);
  state.rules.learnInfo = { at: now, ...learnSummary(rows), split: res.split ?? null };

  const scanEvents = Object.values(scanners).flatMap(sc => sc.events.filter(e => e.t > now - 6 * 60 * MIN));
  const merged = [...state.events.filter(e => e.agent === 'trader' || e.agent === 'reviewer' && e.title !== 'SKIPPED'), ...scanEvents];
  const keys = new Set();
  state.events = merged.filter(e => { const k = `${e.t}|${e.title}|${e.symbol}|${e.text}`; return !keys.has(k) && keys.add(k); })
    .sort((a, b) => b.t - a.t).slice(0, 300);
  state.intel = intelItems.sort((a, b) => b.t - a.t).slice(0, 80);
  state.scan = Object.values(scanners).map(sc => ({ ...sc.summary(), price: sc.last?.c,
    h1: sc.history[60].slice(-48), m15: sc.history[15].slice(-64), m5: sc.history[5].slice(-72) }));
  for (const [id, t] of Object.entries(state.seen)) if (t < now - 7 * 24 * 60 * MIN) delete state.seen[id];
  state.decisions = state.decisions.slice(0, 200);
  state.lastCycle = { t: now, by, watch: universe.watch.length };
  // R74 fill evidence (Ruby's research bridge): record only, after every decision / fill / exit of the cycle; nothing reads it.
  // A recorder failure never aborts the cycle or the save.
  if (evidence) {
    try { recordEvidence(state, input, market, now); delete state.evidenceError; }
    catch (e) { state.evidenceError = String(e?.message ?? e).slice(0, 300); }
  }
  return state;
}

const num = v => Number.isFinite(v) ? v : null;
const pick = (b, keys) => b ? Object.fromEntries(keys.map(k => [k, num(b[k])])) : null;
// What the traded / mark 1m bars and the book said around a paper fill. Volumes sum the `span` traded 1m bars closing in
// (end − span min, end] and are null unless all of them are loaded; the bars are whole minutes, so their volume can include
// trades after the limit was touched. `tb` (core/aster.mjs k[10]) is taker-buy QUOTE volume. Missing data = null, never 0.
// Shared with the SMC Trader (core/smc.mjs).
export function fillEvidence(market, symbol, end, { span = 1, mark = null, now = market.t } = {}) {
  const win = B => (B?.[symbol] ?? []).filter(b => b.t > end - span * MIN && b.t <= end);
  const tr = win(market.tradeBars), sum = k => tr.length === span && tr.every(b => Number.isFinite(b[k])) ? num(tr.reduce((a, b) => a + b[k], 0)) : null;
  const tradeBar = pick(tr.find(b => b.t === end), ['o', 'h', 'l', 'c', 'v', 'q', 'tb']), markBar = pick(win(mark).find(b => b.t === end), ['o', 'h', 'l', 'c']);
  // shortcut: the cycle-time book stands in for the fill minute's (Aster has no historical book); upgrade if a per-minute book recorder is added.
  const bk = market.book?.[symbol], bid = num(bk?.bid), ask = num(bk?.ask);
  return { cycleAt: now, barEnd: end, tradeVolume: sum('v'), tradeQuoteVolume: sum('q'), tradeTakerBuyQuote: sum('tb'),
    tradePrice: tradeBar?.c ?? null, markPrice: markBar?.c ?? null, tradeBar, markBar,
    book: bk ? { bid, ask, t: num(bk.t) } : null, spreadPct: bid > 0 && ask > 0 ? (ask - bid) / ((ask + bid) / 2) * 100 : null,
    markAtCycle: num(market.funding?.[symbol]?.mark) };
}

// New fills (id not in the input) get `paperEvidence`; trades closed this cycle get `exitEvidence` and `paperExits` (one leg).
function recordEvidence(state, input, market, now) {
  const had = new Set([...(input?.positions ?? []), ...(input?.trades ?? [])].map(p => p.id)), closed = new Set((input?.trades ?? []).map(t => t.id));
  const mark = market.pmrSource === 'mark' ? market.bars : null;
  for (const p of [...state.positions, ...state.trades]) if (!had.has(p.id) && !p.paperEvidence)
    p.paperEvidence = { ...fillEvidence(market, p.symbol, p.entryAt, { mark, now }), source: market.pmrSource ?? null, fillPrice: p.entry, requested: p.qty };
  for (const t of state.trades) if (!closed.has(t.id) && !t.exitEvidence) {
    t.exitEvidence = { ...fillEvidence(market, t.symbol, t.exitAt, { mark, now }), exitPrice: t.exit };
    t.paperExits = [[t.exitAt, t.exit, t.reason, t.qty]];
  }
}

// Fred overrides a Reviewer decline from the Picks wall (2026-11-29: 「拒絕 reviewer 拒絕既單」): the declined proposal is sized at
// today's equity and its limit placed; it fills only on bars that open after the click (invariant 2) and is cancelled like any other
// limit if the scanner cancels the setup. Judgement gates (net R:R, rules, picks, his marks, spread) are his to overrule; the
// account limits are not: trading off, one position per symbol, max open, the leverage room and the exchange minimum still apply.
const NO_OVERRIDE = new Set(['TRADING_OFF', 'ALREADY_IN_SYMBOL', 'MAX_OPEN_POSITIONS', 'SIZE_BELOW_EXCHANGE_MINIMUM']);
export function overridable(d, now = Date.now()) {
  return !!(d && d.status === 'Declined' && d.plan && !NO_OVERRIDE.has(d.reason) && d.plan.expiresAt > now && !(d.plan.endedAt <= now));
}
export function forceDecision(state, id, { now = Date.now(), by = 'browser', spec = null } = {}) {
  const d = state.decisions.find(x => x.id === id);
  if (!d || d.status !== 'Declined' || !d.plan) return { ok: false, why: 'NOT_DECLINED' };
  if (!state.cfg.on) return { ok: false, why: 'TRADING_OFF' };
  if (!overridable(d, now)) return { ok: false, why: d.plan.expiresAt > now ? d.reason : 'ENTRY_WINDOW_PASSED' };
  if ([...state.positions, ...state.orders].some(x => x.symbol === d.symbol)) return { ok: false, why: 'ALREADY_IN_SYMBOL' };
  if (state.positions.length + state.orders.length >= state.cfg.maxOpen) return { ok: false, why: 'MAX_OPEN_POSITIONS' };
  const openNotional = state.positions.reduce((s, p) => s + p.entry * p.qty, 0) + state.orders.reduce((s, o) => s + o.entry * o.qty, 0);
  const size = sizeFor(d.plan, { cfg: state.cfg, equity: equityOf(state), openNotional, spec });
  if (!size) return { ok: false, why: 'SIZE_BELOW_EXCHANGE_MINIMUM' };
  const plan = d.plan, lastClosed = Math.floor(now / MIN) * MIN;
  plan.gate = d.reason;
  state.orders.push({ id: plan.id, symbol: plan.symbol, direction: plan.direction, entry: plan.entry, stop: plan.stop, target: plan.target,
    qty: size.qty, riskUSDT: fix(size.riskUSDT), netRR: fix(size.netRR), plan, by, forced: true, activeAfter: lastClosed, checkedTo: lastClosed });
  Object.assign(d, { status: 'Approved', reason: 'FRED_OVERRIDE', overrode: d.reason, overrodeAt: now, netRR: size.netRR, post: undefined });
  event(state, now, 'reviewer', 'OVERRIDDEN', `${plan.symbol} · ${d.overrode} · qty ${size.qty} · risk $${size.riskUSDT.toFixed(2)} · net R:R ${size.netRR.toFixed(2)}`, plan.symbol);
  return { ok: true, size };
}

// Strip chart payloads before saving to the shared data repo.
// Symbols close to a PMR proposal: they get 60 days of 5m bars (Time Machine) and news before the next cycle.
const NEAR = new Set(['WAIT_RETEST', 'POI_TOUCHED', 'LTF_CONFIRMED', 'QUALIFIED']);
export const nearProposal = state => (state.scan ?? []).filter(s => NEAR.has(s.status)).map(s => s.symbol);

export function persistable(state) {
  const { scan, ...rest } = state;
  return { ...rest, scan: scan.map(({ h1, m15, m5, ...s }) => s) };
}
