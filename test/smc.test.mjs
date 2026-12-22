import assert from 'node:assert/strict';
import test from 'node:test';
import { stats } from '../bot/backtest.mjs';
import { freshState } from '../core/desk.mjs';
import { framesFrom1m, H, M15, M5, makeCore, nClosed, smcCycle, smcSource, smcTrade, tickerAt, viewAt, withSmc, withTradeVolume, SMC_ADJ, SMC_CFG } from '../core/smc.mjs';

const MIN = 60_000, T0 = Date.UTC(2026, 10, 20, 0, 0);
// 1m desk bars, t = close time, a slow up-drift with a wiggle
const ones = (n, start = T0) => Array.from({ length: n }, (_, i) => { const c = 100 + i * 0.01 + Math.sin(i / 7); return { t: start + (i + 1) * MIN, o: c - 0.05, h: c + 0.2, l: c - 0.2, c, q: 1000, tb: 600 }; });

test('1m bars aggregate to 5m / 15m / 1h rows by open time, and the view only sees what closed by T', () => {
  const F = framesFrom1m(ones(3 * 60));
  assert.equal(F.h1.length, 3); assert.equal(F.m15.length, 12); assert.equal(F.m5.length, 36);
  assert.deepEqual(F.m5[0].slice(0, 1), [T0]);
  assert.equal(F.m5[0][5], 5000); // quote volume summed
  const T = T0 + 70 * MIN, v = viewAt(F, T);
  assert.equal(nClosed(F.h1, H, T), 1);
  assert.equal(v.h.length, 2); // one closed 1h bar + the forming one built from 5m bars closed by T
  assert.equal(v.h[1][0], T0 + H);
  assert.equal(v.k.at(-1)[0], T0 + 60 * MIN); // forming 15m bar = 5m bars 60–70 min
  assert.equal(v.k.length, 5);
  assert.ok(v.k.every(b => b[0] + (b === v.k.at(-1) ? 0 : M15) <= T));
  assert.equal(v.last, F.m5[nClosed(F.m5, M5, T) - 1][4]);
});

test('mark bars take quote / taker-buy volume from traded bars at the same close time (Aster mark klines carry 0)', () => {
  const mark = ones(24 * 60).map(b => ({ ...b, o: b.o + 1, q: 0, tb: 0 })), trade = ones(24 * 60).filter((_, i) => i % 3);
  const m = withTradeVolume(mark, trade);
  assert.equal(m.length, mark.length);
  assert.deepEqual([m[1].t, m[1].o, m[1].c], [mark[1].t, mark[1].o, mark[1].c]); // prices stay mark
  assert.deepEqual([m[1].q, m[1].tb, m[0].q], [1000, 600, 0]); // no traded bar that minute = no volume
  assert.equal(mark[1].q, 0); // input untouched
  const F = framesFrom1m(m);
  assert.ok(tickerAt(F, T0 + 24 * H, 100).qv > 0);
  assert.equal(tickerAt(framesFrom1m(mark), T0 + 24 * H, 100).qv, 0);
});

test("the crypto desk's SMC code loads offline in the sandbox with Fred's rules in force", async () => {
  const { h } = await makeCore(await smcSource(), { symbols: [{ symbol: 'NVDAUSDT', status: 'TRADING', contractType: 'PERPETUAL', quoteAsset: 'USDT', baseAsset: 'NVDA', underlyingSubType: ['STOCK'] }] });
  h.prep(SMC_CFG, SMC_ADJ, null);
  const r = h.rules();
  assert.equal(r.needHTF, true); assert.equal(r.needDepth, true); assert.equal(r.minQ, 65); assert.equal(r.tp1R, 1.2);
  const D = { NVDAUSDT: framesFrom1m(ones(4 * 24 * 60)) }, T = T0 + 4 * 24 * H;
  const v = viewAt(D.NVDAUSDT, T);
  const out = h.step(T, { NVDAUSDT: { k: v.k, h: v.h, tk: { last: v.last, pct: 1, qv: 5e6 } } }, { NVDAUSDT: { side: 'G', t0: T, px0: v.last, pct0: 1, lastTop: T, rank: 1 } }, {});
  assert.deepEqual(out.closed, []);
  assert.equal(h.account().cash, 1000);
});

function fakeCore(seen) {
  const h = {
    prep(cfg, adj, acct) { seen.prep = acct; }, positions: () => [], walk() {}, equity: () => 1000, account: () => ({ start: 1000, cash: 1000, pos: {} }),
    step(T, F, trk) {
      seen.steps.push({ T, coins: Object.keys(trk) });
      const c = { s: 'NVDAUSDT', side: 'L', tk: { last: 100 }, r: { zone: { lo: 99, hi: 99.5 } } };
      const v = h.veto(c);
      return { closed: [], scan: { cands: [{ b: 'NVDA', side: 'L', tf: '15m', zone: 'FVG', q: 'B', type: 'rev', took: !v, skip: v || '' }] } };
    },
  };
  return { h };
}
const market = now => ({ t: now, universe: { watch: ['NVDAUSDT', 'AMDUSDT'] }, bars: { NVDAUSDT: ones(3 * 24 * 60), AMDUSDT: ones(3 * 24 * 60) }, funding: {} });

test('SMC cycle: scans every watched stock minus skips (or the picks), ticks at most the last 12 steps, and Fred\'s marks veto an entry against them', () => {
  const now = T0 + 3 * 24 * H, seen = { steps: [] };
  const s = { ...freshState(), picks: [{ symbol: 'NVDAUSDT', why: 'setup', status: 'WAIT' }],
    marks: { NVDAUSDT: [{ id: 'm', type: 'mss', dir: 'bear', t1: now - 60 * MIN, p1: 101, tf: '15m' }] }, smc: { acct: null, lastStep: now - 30 * M5, trades: [], decisions: [] } };
  smcCycle(s, market(now), fakeCore(seen), { now });
  assert.equal(seen.steps.length, 12);
  assert.ok(seen.steps.every(x => x.coins.join() === 'NVDAUSDT,AMDUSDT'));
  const skipped = { ...freshState(), skips: ['AMDUSDT'], picks: [], smc: { lastStep: now - M5, trades: [], decisions: [] } }, seen2 = { steps: [] };
  smcCycle(skipped, market(now), fakeCore(seen2), { now });
  assert.equal(seen2.steps.at(-1).coins.join(), 'NVDAUSDT');
  const onlyPicks = { ...freshState(), cfg: { ...freshState().cfg, smcScope: 'picks' }, picks: [{ symbol: 'AMDUSDT' }], smc: { lastStep: now - M5, trades: [], decisions: [] } }, seen3 = { steps: [] };
  smcCycle(onlyPicks, market(now), fakeCore(seen3), { now });
  assert.equal(seen3.steps.at(-1).coins.join(), 'AMDUSDT');
  assert.equal(s.smc.lastStep, now);
  assert.equal(s.smc.decisions[0].status, 'Declined');
  assert.match(s.smc.decisions[0].reason, /^MARK · your bear MSS/);
  // nothing new to do inside the same 5m step
  smcCycle(s, market(now + 2 * MIN), fakeCore(seen), { now: now + 2 * MIN });
  assert.equal(seen.steps.length, 12);
  // trading off: vetoed as TRADING_OFF, no mark needed
  const off = { ...freshState(), cfg: { ...freshState().cfg, on: false }, picks: [{ symbol: 'NVDAUSDT' }], smc: { lastStep: now - M5, trades: [], decisions: [] } };
  smcCycle(off, market(now), fakeCore({ steps: [] }), { now });
  assert.equal(off.smc.decisions[0].reason, 'TRADING_OFF');
});

test('an SMC failure is recorded and never blocks the desk', () => {
  const s = freshState(), boom = { h: { prep() { throw new Error('boom'); } } };
  assert.equal(withSmc(s, market(T0 + 3 * 24 * H), boom).smc.error, 'boom');
  assert.equal(withSmc(s, market(T0), null), s);
});

test('backtest stats: win rate, average and total R, drawdown on cumulative R, profit factor', () => {
  const s = stats([1, -1, -1, 2, -0.5].map(R => ({ R, pnl: R * 10 })));
  assert.deepEqual([s.n, s.win, s.avgR, s.totR, s.maxDD, s.pf, s.pnl], [5, 40, 0.1, 0.5, -2, 1.2, 5]);
  assert.equal(stats([]).avgR, null);
});

// ---------- R74 fill evidence (record only, spec 2026-12-21 §1) ----------
const NEW_FIELDS = ['paperEvidence', 'exitEvidence', 'paperExits'];
const stripEvidence = s => JSON.parse(JSON.stringify(s, (k, v) => NEW_FIELDS.includes(k) ? undefined : v));
const EXINFO = { symbols: [{ symbol: 'NVDAUSDT', status: 'TRADING', contractType: 'PERPETUAL', quoteAsset: 'USDT', baseAsset: 'NVDA', underlyingSubType: ['STOCK'] }] };
const flat = (t, v = 2) => ({ t, o: 100, h: 100.1, l: 99.9, c: 100, v, q: 200, tb: 120 });
// The last 5m candle before `end` rallies 100 → 103.5 (1m closes 100.7 … 103.5).
const rally = (t, end) => { const c = 100 + (t - (end - M5)) / MIN * 0.7; return { t, o: c - 0.7, h: c + 0.1, l: c - 0.7, c, v: 3, q: 200, tb: 120 }; };
const markOf = B => B.map(b => ({ ...b, c: b.c + 0.02, v: 0, q: 0, tb: 0 }));
// A held long restored from the saved account (entry 100, stop 99, partial at +1.2R = 101.2, target 103): the last 5m candle
// rallies through the partial and the target, so the real core banks half at +1.2R and closes the rest at the target in one walk.
function partialCase(posExtra = {}) {
  const end = T0 + 3 * 24 * H;
  const trade = Array.from({ length: 3 * 24 * 60 }, (_, i) => { const t = T0 + (i + 1) * MIN; return t > end - M5 ? rally(t, end) : flat(t); });
  const mark = markOf(trade);
  const pos = { side: 'L', b: 'NVDA', qty: 10, qty0: 10, entry: 100, stop: 99, stop0: 99, target: 103, rr: 3, t: end - 3 * M5, risk: 10, realized: 0, fees: 0,
    funding: 0, why: 'test', be: false, tp1: false, maxR: 0, exits: [], tf: '15m', holdH: 12, tp1R: 1.2, zone: null, zoneKind: 'OB', ...posExtra };
  const state = { ...freshState(), smc: { acct: { on: true, start: 1000, cash: 1000, pos: { NVDAUSDT: pos }, cool: {}, day: null, paused: null, eqs: [] },
    lastStep: end - 2 * M5, trades: [], decisions: [], on: true } };
  const market = { t: end + 1000, universe: { watch: [] }, bars: { NVDAUSDT: mark }, smcBars: { NVDAUSDT: trade }, tradeBars: { NVDAUSDT: trade },
    pmrSource: 'mark', smcSource: 'trade', book: { NVDAUSDT: { bid: 102.9, ask: 103.1, t: end } }, funding: { NVDAUSDT: { rate: 0, next: end + 8 * H, mark: 103.05 } } };
  return { end, trade, mark, state, market };
}
const realCore = async () => makeCore(await smcSource(), EXINFO);

test('R74: an SMC partial take-profit then final exit carries every leg with its quantity; the saved entry evidence and exit evidence ride along', async () => {
  const core = await realCore(), saved = { cycleAt: 1, eventAt: 2, marker: 'from acct.pos' };
  const { end, trade, mark, state, market } = partialCase({ paperEvidence: saved });
  smcCycle(state, market, core, { now: end + 1000 });
  assert.equal(state.smc.error, undefined);
  assert.equal(state.smc.evidenceError, undefined);
  const t = state.smc.trades[0];
  assert.equal(t.paperExits.length, 2);
  assert.match(t.paperExits[0][2], /took half/);
  assert.match(t.paperExits[1][2], /target/);
  const qsum = t.paperExits.reduce((a, l) => a + l[3], 0);
  assert.ok(Math.abs(qsum - t.qty) <= t.qty * 1e-6, `legs ${qsum} vs qty ${t.qty}`);
  assert.equal(t.paperExits.at(-1)[1], t.exit);
  assert.deepEqual(t.paperEvidence, saved);
  const x = t.exitEvidence, at = (B, s) => B.find(b => b.t === s);
  // a walk exit stamps T − 1; the candle it came from ends at T
  assert.deepEqual([x.eventAt, x.barEnd, x.exitPrice, x.tradeVolume5m, x.tradeQuoteVolume5m, x.tradeTakerBuyQuote5m, x.tradePrice, x.markPrice, x.markAtCycle, x.cycleAt],
    [end - 1, end, t.exit, 15, 1000, 600, at(trade, end).c, at(mark, end).c, 103.05, end + 1000]);
  const b = at(trade, end), m = at(mark, end);
  assert.deepEqual([x.tradeBar, x.markBar], [{ o: b.o, h: b.h, l: b.l, c: b.c, v: b.v, q: b.q, tb: b.tb }, { o: m.o, h: m.h, l: m.l, c: m.c }]);
  assert.deepEqual(x.book, { bid: 102.9, ask: 103.1, t: end });
  assert.ok(Math.abs(x.spreadPct - 0.2 / 103 * 100) < 1e-9);
  // a position saved before this change has no entry evidence (never reconstructed), but its legs are read from the saved exits
  const old = partialCase();
  smcCycle(old.state, old.market, core, { now: old.end + 1000 });
  assert.equal(old.state.smc.trades[0].paperEvidence, null);
  assert.equal(old.state.smc.trades[0].paperExits.length, 2);
});

// A stand-in core: opens a long at `openAt`, closes it at 103 in the walk of the first candle that trades there.
function evCore(openAt) {
  let pos = null; const log = [];
  const h = { veto: null, prep(cfg, adj, acct) { h.seenAcct = structuredClone(acct); pos = acct?.pos?.NVDAUSDT ? structuredClone(acct.pos.NVDAUSDT) : null; },
    positions: () => pos ? ['NVDAUSDT'] : [],
    walk(s, o, hi, l, c, tEnd) { if (pos && hi >= 103) { pos.exits.push({ t: tEnd, px: 103, q: pos.qty, why: 'target' }); log.push({ s, t0: pos.t, t1: tEnd, side: 'L', entry: pos.entry, exit: 103, qty: pos.qty0 }); pos = null; } },
    step(T) { if (!pos && T === openAt) pos = { t: T, entry: 100.1, qty0: 10, qty: 10, exits: [] }; return { closed: log.splice(0), scan: null }; },
    open: () => pos ? [{ s: 'NVDAUSDT', t: pos.t, entry: pos.entry, qty0: pos.qty0, exits: pos.exits }] : [],
    account: () => ({ start: 1000, cash: 1000, pos: pos ? { NVDAUSDT: structuredClone(pos) } : {} }), equity: () => 1000 };
  return { h };
}

test('R74: SMC entry evidence is captured when the position opens (latest closed 5m candle, across a gap), kept on acct.pos, hidden from the core, carried to the trade', () => {
  const openAt = T0 + 3 * 24 * H, gapEnd = openAt - 10 * MIN, end2 = openAt + 2 * M5;
  const all = [];
  for (let t = T0 + MIN; t <= end2; t += MIN) if (!(t > gapEnd && t <= openAt)) all.push(t > end2 - M5 ? rally(t, end2) : flat(t));
  const mk = now => { const tr = all.filter(b => b.t <= now - 1000); return { t: now, universe: { watch: ['NVDAUSDT'] }, bars: { NVDAUSDT: markOf(tr) }, smcBars: { NVDAUSDT: tr },
    tradeBars: { NVDAUSDT: tr }, pmrSource: 'mark', smcSource: 'trade', book: { NVDAUSDT: { bid: 100, ask: 100.2, t: now } }, funding: { NVDAUSDT: { rate: 0, next: 0, mark: 100.1 } } }; };
  const core = evCore(openAt), state = { ...freshState(), smc: { acct: null, lastStep: openAt - M5, trades: [], decisions: [], on: true } };
  smcCycle(state, mk(openAt + 1000), core, { now: openAt + 1000 });
  const e = state.smc.acct.pos.NVDAUSDT.paperEvidence;
  assert.deepEqual([e.cycleAt, e.eventAt, e.barEnd, e.source, e.fillPrice, e.requested, e.tradeVolume5m, e.tradePrice, e.markPrice, e.markAtCycle],
    [openAt + 1000, openAt, gapEnd, 'trade', 100.1, 10, 10, 100, 100.02, 100.1]);
  assert.equal(e.tradeVolume, e.tradeVolume5m, 'R74 bridge.py reads paperEvidence.tradeVolume');
  smcCycle(state, mk(end2 + 1000), core, { now: end2 + 1000 });
  assert.equal(core.h.seenAcct.pos.NVDAUSDT.paperEvidence, undefined, 'the core never sees the evidence');
  const t = state.smc.trades[0];
  assert.deepEqual(t.paperEvidence, e);
  assert.deepEqual(t.paperExits, [[end2 - 1, 103, 'target', 10]]);
  assert.deepEqual([t.exitEvidence.eventAt, t.exitEvidence.barEnd, t.exitEvidence.tradeVolume5m], [end2 - 1, end2, 15]);
  // a 5m window missing one traded 1m bar gives null volume, never a partial sum
  const holey = { ...freshState(), smc: { acct: null, lastStep: openAt - M5, trades: [], decisions: [], on: true } }, m = mk(openAt + 1000);
  m.tradeBars = { NVDAUSDT: m.tradeBars.NVDAUSDT.filter(b => b.t !== gapEnd - MIN) };
  smcCycle(holey, m, evCore(openAt), { now: openAt + 1000 });
  assert.deepEqual([holey.smc.acct.pos.NVDAUSDT.paperEvidence.tradeVolume5m, holey.smc.acct.pos.NVDAUSDT.paperEvidence.tradePrice], [null, 100]);
  assert.equal(holey.smc.acct.pos.NVDAUSDT.paperEvidence.tradeVolume, null);
});

test('R74: SMC evidence is record only (skipped, or saved evidence on acct.pos, changes nothing else); null when legs or bars are unknown', async () => {
  const core = await realCore();
  const a = partialCase(), b = partialCase(), c = partialCase({ paperEvidence: { marker: 1 } });
  for (const [x, opts] of [[a, {}], [b, { evidence: false }], [c, {}]]) smcCycle(x.state, x.market, core, { now: x.end + 1000, ...opts });
  assert.ok(a.state.smc.trades[0].paperExits && b.state.smc.trades[0].paperExits === null && !('paperEvidence' in b.state.smc.trades[0]));
  assert.deepEqual(stripEvidence(a.state), stripEvidence(b.state));
  assert.deepEqual(stripEvidence(c.state), stripEvidence(b.state));
  for (const k of ['acct', 'equity', 'decisions', 'lastStep']) assert.deepEqual(a.state.smc[k], b.state.smc[k], k);
  assert.equal(smcTrade({ s: 'NVDAUSDT', t0: 1, t1: 2, side: 'L', qty: 1, ex: [[2, 100, 'stop']] }).paperExits, null);
  const d = partialCase();
  smcCycle(d.state, { ...d.market, tradeBars: {}, pmrSource: 'trade', book: {}, funding: {} }, core, { now: d.end + 1000 });
  const x = d.state.smc.trades[0].exitEvidence;
  for (const k of ['tradeVolume5m', 'tradeQuoteVolume5m', 'tradeTakerBuyQuote5m', 'tradePrice', 'markPrice', 'tradeBar', 'markBar', 'book', 'spreadPct', 'markAtCycle']) assert.equal(x[k], null, k);
});

test('R74: a throwing SMC evidence recorder is caught: same trades, account and lastStep, error stored', async () => {
  const core = await realCore(), good = partialCase(), bad = partialCase();
  bad.market.funding = { NVDAUSDT: { rate: 0, next: bad.end + 8 * H, get mark() { throw new Error('recorder boom'); } } };
  smcCycle(good.state, good.market, core, { now: good.end + 1000 });
  smcCycle(bad.state, bad.market, core, { now: bad.end + 1000 });
  assert.equal(bad.state.smc.evidenceError, 'recorder boom');
  assert.equal(bad.state.smc.error, undefined);
  assert.equal(bad.state.smc.trades.length, 1);
  const { evidenceError, ...smc } = stripEvidence(bad.state.smc);
  assert.deepEqual(smc, stripEvidence(good.state.smc));
  assert.equal(bad.state.smc.lastStep, good.end);
});
