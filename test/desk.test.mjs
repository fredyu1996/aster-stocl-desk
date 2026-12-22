import assert from 'node:assert/strict';
import test from 'node:test';
import { autoLearn } from '../core/learn.mjs';
import { DEFAULT_CFG, applyPmrPreset, choosePicks, cycle, forceDecision, freshState, normalize, overridable, persistable } from '../core/desk.mjs';
import { PMR_PRESETS } from '../core/pmr.mjs';
import { MIN, Scanner } from '../core/pmr.mjs';
import { economics, features, fibLevel, latestMss, learn, markCheck, preTrade } from '../core/reviewer.mjs';
import { chartBars, pickUniverse } from '../core/aster.mjs';
import { coach, digest, weekOf } from '../core/digest.mjs';
import { classifyTrade, filterReport, simulatePlan } from '../core/postmortem.mjs';
import { Conflict, store, update } from '../core/github.mjs';

const T0 = Date.parse('2026-11-23T15:00:00Z'); // 10:00 New York, a Monday
const spec = { symbol: 'NVDAUSDT', tickSize: 0.01, stepSize: 0.01, minQty: 0.01, minNotional: 5 };

function plan(over = {}) {
  return { id: `NVDAUSDT-${T0}`, symbol: 'NVDAUSDT', direction: 1, entry: 100, stop: 99, target: 104, grade: 'A', grossRR: 4,
    signalAt: T0, expiresAt: T0 + 60 * MIN, atr5: 0.5, fvg: { lo: 99.8, hi: 100.2 },
    pattern: { type: 'FLAG', t: T0 - 60 * MIN, boundary: 99.5, target: 104, atr: 1 },
    poi: { type: 'FVG', lo: 99.4, hi: 99.9, knownAt: T0 - 45 * MIN, confluence: false }, firstRetestAt: T0 - 30 * MIN, mssAt: T0 - 5 * MIN,
    sweep: false, ...over };
}

// Bars from T0-10m to the given path of [low, high, close] per minute after T0.
function bars(path, start = 100.5) {
  const out = [];
  for (let i = -10; i <= 0; i++) out.push({ t: T0 + i * MIN, o: start, h: start + 0.1, l: start - 0.1, c: start, v: 10, q: 1000, tb: 500 });
  let prev = start;
  path.forEach(([l, h, c], i) => { out.push({ t: T0 + (i + 1) * MIN, o: prev, h: Math.max(h, prev, c), l: Math.min(l, prev, c), c, v: 10, q: 1000, tb: 500 }); prev = c; });
  return out;
}

function fakeScanner(p) {
  return (symbol, series) => ({ symbol, proposals: p ? [p] : [], events: [], history: { 1: series, 5: [], 15: [], 60: [] },
    last: series.at(-1), summary: () => ({ symbol, status: p ? 'QUALIFIED' : 'WAIT' }) });
}

function market(series, now, extra = {}) {
  return { t: now, universe: { watch: ['NVDAUSDT'], specs: { NVDAUSDT: spec }, board: [] }, bars: { NVDAUSDT: series },
    book: { NVDAUSDT: { bid: 100.49, ask: 100.51 } }, funding: { NVDAUSDT: { rate: 0.0001, next: T0 + 8 * 60 * MIN } }, ...extra };
}

const run = (state, series, now, p = plan()) => cycle(state, market(series, now), { now, makeScanner: fakeScanner(p) });
// An account on preset v1.4 (net R:R ≥ 2, 90-min time exit): the fill / exit tests below were written for it.
const v14 = () => { const s = freshState(); applyPmrPreset(s.cfg, 'v1.4'); return s; };

test('approves a 2R+ proposal, sizes by 1% risk and only fills on bars that open after the order is live', () => {
  // Price trades through 100 in minute 1, before the desk saw the proposal at T0 + 2m: no fill on that bar.
  const path = [[99.9, 100.4, 100.3], [100.2, 100.6, 100.5], [100.3, 100.6, 100.4], [99.95, 100.4, 100.1]];
  const s1 = run(freshState(), bars(path).slice(0, 13), T0 + 2 * MIN + 5000);
  assert.equal(s1.decisions[0].status, 'Approved');
  assert.equal(s1.orders.length, 1);
  const o = s1.orders[0];
  assert.ok(Math.abs(o.riskUSDT - 10) < 0.2, `risk ${o.riskUSDT}`);
  assert.equal(o.activeAfter, T0 + 2 * MIN);
  const s2 = run(s1, bars(path), T0 + 4 * MIN + 5000);
  assert.equal(s2.positions.length, 1);
  assert.equal(s2.positions[0].entryAt, T0 + 4 * MIN);
  assert.equal(s2.positions[0].entry, 100);
});

test('stop wins when stop and target share a bar, and R includes fees and slippage', () => {
  const path = [[99.9, 100.4, 100.2], [98.5, 105, 100]];
  const s = run(freshState(), bars(path), T0 + 2 * MIN + 1, plan());
  // order went live at T0 + 2m; feed more bars in a later cycle
  const later = bars([[99.9, 100.4, 100.2], [100.3, 100.4, 100.35], [99.9, 100.2, 100.1], [98.5, 105, 100]]);
  const s2 = run(s, later, T0 + 4 * MIN + 1);
  assert.equal(s2.trades.length, 1);
  assert.equal(s2.trades[0].reason, 'Stop');
  assert.ok(Math.abs(s2.trades[0].r + 1) < 0.01, `planned risk includes costs, so a clean stop is −1R: ${s2.trades[0].r}`);
  assert.equal(s.trades.length, 0);
});

test('target and 90-minute time exits close at bar prices', () => {
  const up = bars([[100.4, 100.6, 100.5], [100.3, 100.6, 100.5], [99.9, 100.5, 100.2], [100.2, 104.2, 104]]);
  const s = run(run(v14(), up.slice(0, 13), T0 + 2 * MIN + 1), up, T0 + 4 * MIN + 1);
  assert.equal(s.trades[0].reason, 'Target');
  assert.ok(s.trades[0].r > 3, `r ${s.trades[0].r}`);
  const flat = [[100.4, 100.6, 100.5], [100.3, 100.6, 100.5], [99.9, 100.5, 100.2], ...Array.from({ length: 95 }, () => [100.1, 100.3, 100.2])];
  const t = run(run(v14(), bars(flat).slice(0, 13), T0 + 2 * MIN + 1), bars(flat), T0 + 98 * MIN + 1);
  assert.equal(t.trades[0].reason, 'Time exit');
  assert.equal(t.trades[0].exitAt, t.trades[0].entryAt + 90 * MIN);
  // loose-1.5R-hold (live default since 2026-11-26) has no time exit: the same flat path keeps the position open.
  const h = run(run(freshState(), bars(flat).slice(0, 13), T0 + 2 * MIN + 1), bars(flat), T0 + 98 * MIN + 1);
  assert.equal(h.cfg.timeExitMin, null);
  assert.equal(h.trades.length, 0);
  assert.equal(h.positions.length, 1);
});

test('cancels the limit when the window passes or the scanner invalidates the proposal', () => {
  const above = Array.from({ length: 70 }, () => [100.3, 100.6, 100.5]);
  const s = run(run(freshState(), bars(above).slice(0, 13), T0 + 2 * MIN + 1), bars(above), T0 + 70 * MIN + 1);
  assert.equal(s.orders.length, 0);
  assert.equal(s.decisions[0].status, 'No fill');
  const p = plan({ endedAt: T0 + 5 * MIN, endReason: '1H_CLOSE_BACK_INSIDE' });
  const first = run(freshState(), bars(above).slice(0, 13), T0 + 2 * MIN + 1, plan());
  const c = run(first, bars(above).slice(0, 20), T0 + 9 * MIN + 1, p);
  assert.equal(c.decisions[0].reason, '1H_CLOSE_BACK_INSIDE');
});

test('reviewer declines low net R:R, wide spreads and approved-rule matches', () => {
  const cfg = v14().cfg;
  const ctx = { cfg, equity: 1000, openNotional: 0, openCount: 0, holding: false, spec, book: null, funding: null, active: [] };
  assert.match(preTrade(plan({ target: 101.5 }), ctx).reason, /NET_RR/);
  assert.match(preTrade(plan(), { ...ctx, book: { bid: 99, ask: 101 } }).reason, /SPREAD/);
  assert.match(preTrade(plan(), { ...ctx, active: [{ rule: 'avoidPattern', value: 'FLAG' }] }).reason, /RULE/);
  assert.equal(preTrade(plan(), ctx).ok, true);
  const e = economics(plan(), cfg);
  assert.ok(e.netRR < 4 && e.netRR > 3);
});

test('rule proposals come from three matching reviews only; trade buckets are auto-learned instead', () => {
  const trades = Array.from({ length: 10 }, (_, i) => ({ id: `t${i}`, r: -0.8, exitAt: i, plan: plan({ pattern: { type: 'HNS' } }) }));
  assert.equal(learn(trades, {}).length, 0);
  const reviews = Object.fromEntries(trades.slice(0, 3).map(t => [t.id, { a: ['skip'], b: ['poi'] }]));
  assert.ok(learn(trades.slice(0, 3), reviews).some(p => p.rule === 'avoidPoi' && p.value === 'FVG'));
  assert.equal(learn(trades.slice(0, 3), reviews, { 'avoidPoi:FVG': 'rejected' }).length, 0);
});

test('scanner is causal: a prefix of the bars yields exactly the prefix of the events', () => {
  let x = 100, seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const series = [];
  for (let i = 0; i < 4000; i++) {
    const drift = Math.sin(i / 300) * 0.04 + (i % 900 > 820 ? 0.25 : 0);
    const o = x; x = Math.max(5, x + drift + (rnd() - 0.5) * 0.3);
    series.push({ t: T0 + i * MIN, o, c: x, h: Math.max(o, x) + rnd() * 0.1, l: Math.min(o, x) - rnd() * 0.1, v: 10, q: 1000, tb: 500 });
  }
  const full = new Scanner('TEST', series);
  for (const cut of [1500, 2600, 3999]) {
    const part = new Scanner('TEST', series.slice(0, cut));
    const end = series[cut - 1].t;
    assert.deepEqual(part.events, full.events.filter(e => e.t <= end));
  }
});

const T1 = Date.UTC(2026, 0, 5);
test('PMR params: defaults are v1.4, loosened variants are causal too, and targetR sets a fixed-multiple target', () => {
  // A plain random walk; seed 32 happens to give one loosened PMR proposal.
  let x = 100, seed = 32;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const series = [];
  for (let i = 0; i < 12000; i++) {
    const o = x; x = Math.max(5, x + (rnd() - 0.5) * 0.6 + Math.sin(i / 500) * 0.03);
    series.push({ t: T1 + i * MIN, o, c: x, h: Math.max(o, x) + rnd() * 0.15, l: Math.min(o, x) - rnd() * 0.15, v: 10, q: 1000, tb: 500 });
  }
  assert.deepEqual(new Scanner('T', series, { params: {} }).events, new Scanner('T', series).events);
  const P = { poiWaitMin: 60, retestMin: 240, mssMin: 90, fvgMin: 30, entryWindowMin: 120, dispAtr: 0.8, poiDistAtr: 1.0, targetR: 2.5 };
  const full = new Scanner('T', series, { params: P });
  const part = new Scanner('T', series.slice(0, 7000), { params: P });
  assert.deepEqual(part.events, full.events.filter(e => e.t <= series[6999].t));
  for (const p of full.proposals) assert.ok(Math.abs(Math.abs(p.target - p.entry) - 2.5 * Math.abs(p.entry - p.stop)) <= 0.011, `${p.target} ${p.entry} ${p.stop}`);
  assert.ok(full.proposals.length > 0, 'the synthetic series should produce at least one loosened proposal');
});

test('universe keeps stock perps above the volume floor plus held symbols', () => {
  const sym = (symbol, tags) => ({ symbol, status: 'TRADING', quoteAsset: 'USDT', contractType: 'PERPETUAL', underlyingSubType: tags, baseAsset: symbol,
    filters: [{ filterType: 'PRICE_FILTER', tickSize: '0.01' }, { filterType: 'LOT_SIZE', stepSize: '0.01', minQty: '0.01' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] });
  const info = { symbols: [sym('NVDAUSDT', ['STOCK']), sym('XAUUSDT', ['Commodities']), sym('OPENAIUSDT', ['pre-launch', 'STOCK']), sym('AAPLUSDT', ['STOCK'])] };
  const tick = (symbol, q) => ({ symbol, quoteVolume: String(q), lastPrice: '1', priceChangePercent: '0' });
  const u = pickUniverse(info, [tick('NVDAUSDT', 9e6), tick('XAUUSDT', 9e7), tick('OPENAIUSDT', 9e6), tick('AAPLUSDT', 1000)],
    { universe: 10, minVolume: 300_000, always: [], exclude: [] }, ['AAPLUSDT']);
  assert.deepEqual(u.watch, ['NVDAUSDT', 'AAPLUSDT']);
});

test('github store writes a parentless commit and refuses when the ref moved', async () => {
  const refs = { 'stocks-state': 'c0' };
  const blobs = {}, trees = {}, commits = { c0: { tree: { sha: 'tr0' } } };
  trees.tr0 = { tree: [{ path: 'stock-desk-state.json', sha: 'b0' }] };
  blobs.b0 = { content: Buffer.from('{"v":1,"n":1}').toString('base64') };
  let n = 0;
  const fetchImpl = async (url, { method, body }) => {
    const u = new URL(url).pathname.replace('/repos/o/r', '');
    const data = body && JSON.parse(body);
    const ok = x => ({ ok: true, status: 200, json: async () => x });
    if (method === 'GET' && u.startsWith('/git/ref/heads/')) return refs[u.split('/').pop()] ? ok({ object: { sha: refs[u.split('/').pop()] } }) : { ok: false, status: 404 };
    if (method === 'GET' && u.startsWith('/git/commits/')) return ok(commits[u.split('/').pop()]);
    if (method === 'GET' && u.startsWith('/git/trees/')) return ok(trees[u.split('/').pop()]);
    if (method === 'GET' && u.startsWith('/git/blobs/')) return ok(blobs[u.split('/').pop()]);
    if (method === 'POST' && u === '/git/blobs') { blobs[`b${++n}`] = { content: Buffer.from(data.content).toString('base64') }; return ok({ sha: `b${n}` }); }
    if (method === 'POST' && u === '/git/trees') { trees[`tr${++n}`] = { tree: data.tree }; return ok({ sha: `tr${n}` }); }
    if (method === 'POST' && u === '/git/commits') { assert.deepEqual(data.parents, []); commits[`c${++n}`] = { tree: { sha: data.tree } }; return ok({ sha: `c${n}` }); }
    if (method === 'PATCH') { refs[u.split('/').pop()] = data.sha; return ok({}); }
    throw new Error(`unexpected ${method} ${u}`);
  };
  const st = store({ token: 'x', repo: 'o/r', fetchImpl });
  const { state } = await update(st, s => ({ ...s, n: s.n + 1 }));
  assert.equal(state.n, 2);
  assert.equal((await st.read()).state.n, 2);
  const { ref } = await st.read();
  refs['stocks-state'] = 'moved';
  await assert.rejects(st.write({}, ref), Conflict);
});

// GitHub answers the authenticated ref GET with `Cache-Control: private, max-age=60`; a browser serves it from its HTTP
// cache unless the request says no-store. This fake emulates that cache (no-store bypasses it) and records every request.
test('github store bypasses the browser cache, so a writer whose ref moved retries on fresh data', async () => {
  let ref = null, n = 0;
  const objs = {}, cached = {}, seen = [];
  const ok = x => ({ ok: true, status: 200, json: async () => x });
  const fetchImpl = async (url, opts) => {
    seen.push(opts);
    const u = new URL(url).pathname.replace('/repos/o/r', ''), data = opts.body && JSON.parse(opts.body), id = () => `s${++n}`;
    if (opts.method === 'GET' && u.startsWith('/git/ref/')) {
      if (opts.cache !== 'no-store' && cached[u]) return ok(cached[u]);
      return ref ? ok(cached[u] = { object: { sha: ref } }) : { ok: false, status: 404 };
    }
    if (opts.method === 'GET') return ok(objs[u.split('/').pop()]);
    if (u === '/git/blobs') { const s = id(); objs[s] = { content: Buffer.from(data.content).toString('base64') }; return ok({ sha: s }); }
    if (u === '/git/trees') { const s = id(); objs[s] = { tree: data.tree }; return ok({ sha: s }); }
    if (u === '/git/commits') { const s = id(); objs[s] = { tree: { sha: data.tree } }; return ok({ sha: s }); }
    ref = data.sha; return ok({}); // POST /git/refs or PATCH /git/refs/heads/… (another URL: no cache invalidation)
  };
  const a = store({ token: 'x', repo: 'o/r', fetchImpl }), b = store({ token: 'x', repo: 'o/r', fetchImpl });
  await a.write({ marks: [] }, null);
  // b reads; before b writes, a saves a mark. b's write must see the moved ref, retry and keep a's mark.
  let calls = 0;
  const { state } = await update(b, async s => {
    if (calls++ === 0) await update(a, x => ({ marks: [...x.marks, 'a'] }));
    return { marks: [...s.marks, 'b'] };
  });
  assert.equal(calls, 2);
  assert.deepEqual(state.marks, ['a', 'b']);
  assert.deepEqual((await a.read()).state.marks, ['a', 'b']);
  assert.ok(seen.length > 10 && seen.every(o => o.cache === 'no-store'));
});

test('persistable state drops chart payloads', () => {
  const s = run(freshState(), bars([[100.4, 100.6, 100.5]]), T0 + MIN + 1);
  s.scan = [{ symbol: 'X', h1: [1], m15: [1], m5: [1] }];
  assert.deepEqual(persistable(s).scan, [{ symbol: 'X' }]);
});

test('an open position ignores bars from before its entry', () => {
  const s = freshState();
  const p = plan();
  s.positions = [{ ...p, plan: p, qty: 10, riskUSDT: 10, netRR: 3, entryAt: T0, mark: 100 }];
  const old = [{ t: T0 - 5 * MIN, o: 90, h: 91, l: 80, c: 85, v: 1 }, ...bars([[100.1, 100.4, 100.2]])];
  const out = run(s, old, T0 + MIN + 1, null);
  assert.equal(out.trades.length, 0);
  assert.equal(out.positions[0].checkedTo, T0 + MIN);
});

test('picks: held, then pins, then furthest PMR stage, then 24h volume; skips are left out', () => {
  const scan = [['AAA', 'WAIT'], ['BBB', 'WAIT_RETEST'], ['CCC', 'QUALIFIED'], ['DDD', 'WAIT'], ['EEE', 'WAIT'], ['FFF', 'POI_TOUCHED']]
    .map(([symbol, status]) => ({ symbol, status }));
  const board = ['DDD', 'AAA', 'EEE', 'BBB', 'CCC', 'FFF'].map(symbol => ({ symbol }));
  const picks = choosePicks(scan, { board, n: 3 });
  assert.deepEqual(picks.map(p => p.symbol), ['CCC', 'FFF', 'BBB']);
  assert.deepEqual(choosePicks(scan, { board, n: 3, pins: ['EEE'], skips: ['CCC'] }).map(p => [p.symbol, p.why]),
    [['EEE', 'pinned'], ['FFF', 'setup'], ['BBB', 'setup']]);
  // Held and pinned symbols stay even past n; a held symbol stays even when skipped.
  assert.deepEqual(choosePicks(scan, { board, n: 1, pins: ['DDD'], held: ['AAA'], skips: ['AAA'] }).map(p => p.symbol), ['AAA', 'DDD']);
  // SMC zones rank after pins and before PMR setups
  assert.deepEqual(choosePicks(scan, { board, n: 3, pins: ['EEE'], smc: ['AAA'] }).map(p => [p.symbol, p.why]), [['EEE', 'pinned'], ['AAA', 'smc'], ['CCC', 'setup']]);
});

// Collection mode is permanent (Fred 2026-12-02: the Reviewer evaluates, it does not block): a saved cfg.collect = off is forced on.
const noCollect = () => { const s = freshState(); s.cfg.collect = { pmr: false, smc: false }; return s; };
test('a proposal outside the picks is taken (COLLECT) even when the saved account had collection mode off', () => {
  const series = bars([[100.4, 100.6, 100.5], [100.3, 100.6, 100.5]]);
  const skipped = { ...noCollect(), skips: ['NVDAUSDT'] };
  const s = run(skipped, series, T0 + 2 * MIN + 1);
  assert.equal(s.decisions[0].status, 'Approved');
  assert.equal(s.decisions[0].reason, 'COLLECT');
  assert.deepEqual(s.picks, []);
  assert.deepEqual(s.cfg.collect, { pmr: true, smc: true });
  const picked = run(freshState(), series, T0 + 2 * MIN + 1);
  assert.deepEqual(picked.picks.map(p => [p.symbol, p.why]), [['NVDAUSDT', 'setup']]);
  assert.equal(picked.decisions[0].status, 'Approved');
});

test('the Reviewer never blocks: under-floor R:R (net reward > 0) and an active rule are taken, hard limits still decline', () => {
  const series = bars([[100.4, 100.6, 100.5], [100.3, 100.6, 100.5]]);
  const low = run(noCollect(), series, T0 + 2 * MIN + 1, plan({ target: 100.5 }));
  assert.equal(low.decisions[0].status, 'Approved');
  assert.equal(low.decisions[0].reason, 'COLLECT');
  assert.ok(low.decisions[0].netRR < low.cfg.minNetRR);
  const ruled = noCollect(); ruled.rules.active = [{ rule: 'avoidPattern', value: 'FLAG' }];
  const rd = run(ruled, series, T0 + 2 * MIN + 1).decisions[0];
  assert.equal(rd.status, 'Approved'); assert.match(rd.waived.join(), /RULE/);
  const full = noCollect(); full.cfg.maxOpen = 1; full.positions = [{ symbol: 'X', entry: 1, qty: 1, direction: 1 }];
  assert.equal(run(full, series, T0 + 2 * MIN + 1).decisions[0].reason, 'MAX_OPEN_POSITIONS');
  const held = noCollect(); held.positions = [{ symbol: 'NVDAUSDT', entry: 1, qty: 1, direction: 1 }];
  assert.equal(run(held, series, T0 + 2 * MIN + 1).decisions[0].reason, 'ALREADY_IN_SYMBOL');
  assert.deepEqual(normalize({ cfg: { collect: { pmr: false, smc: false } } }).cfg.collect, { pmr: true, smc: true });
});

test('collection mode takes what the Reviewer would decline (picks, rules, net R:R > 0) and records the waived gate', () => {
  const series = bars([[100.4, 100.6, 100.5], [100.3, 100.6, 100.5]]);
  const s = run({ ...freshState(), skips: ['NVDAUSDT'] }, series, T0 + 2 * MIN + 1);
  assert.equal(s.decisions[0].status, 'Approved');
  assert.equal(s.decisions[0].reason, 'COLLECT');
  assert.deepEqual(s.decisions[0].waived, ['NOT_IN_PICKS']);
  assert.equal(s.orders[0].plan.gate, 'NOT_IN_PICKS');
  assert.equal(features(s.orders[0].plan).gate, 'picks');
  assert.equal(s.events.find(e => e.title === 'COLLECT')?.symbol, 'NVDAUSDT');
  const ok = run(freshState(), series, T0 + 2 * MIN + 1);
  assert.equal(ok.decisions[0].reason, 'APPROVED');
  assert.equal(features(ok.orders[0].plan).gate, 'pass');
  // gates in preTrade: rules and net R:R are waived, a net R:R at or below 0 and the hard limits are not
  const cfg = v14().cfg, ctx = { cfg, equity: 1000, openNotional: 0, openCount: 0, holding: false, spec, book: null, funding: null, active: [{ rule: 'avoidPattern', value: 'FLAG' }] };
  const by = { bypass: ['rules', 'netrr'] };
  const r = preTrade(plan({ target: 101.5 }), ctx, by);
  assert.equal(r.ok, true); assert.equal(r.reason, 'COLLECT'); assert.equal(r.waived.length, 2);
  assert.match(preTrade(plan({ target: 100.1 }), { ...ctx, active: [] }, by).reason, /NET_RR/);
  assert.equal(preTrade(plan(), { ...ctx, holding: true }, by).reason, 'ALREADY_IN_SYMBOL');
  assert.match(preTrade(plan(), { ...ctx, book: { bid: 99, ask: 101 } }, by).reason, /SPREAD/);
  assert.deepEqual(normalize({ cfg: {} }).cfg.collect, { pmr: true, smc: true });
});

test('Fred can override a Reviewer decline while the entry window is open; account limits still hold', () => {
  const series = bars([[100.4, 100.6, 100.5], [100.3, 100.6, 100.5]]);
  // Fred's own bear MSS vetoes the long: a decline the Reviewer's evaluation never waives.
  const marks = { NVDAUSDT: [{ id: 'veto', type: 'mss', dir: 'bear', t1: T0 - 60 * MIN, p1: 101, tf: '15m' }] };
  const s = run({ ...freshState(), marks }, series, T0 + 2 * MIN + 1);
  const id = s.decisions[0].id, now = T0 + 3 * MIN + 5, veto = s.decisions[0].reason;
  assert.match(veto, /bear MSS/);
  assert.equal(forceDecision(structuredClone(s), id, { now: T0 + 61 * MIN }).why, 'ENTRY_WINDOW_PASSED');
  assert.equal(forceDecision({ ...structuredClone(s), cfg: { ...s.cfg, on: false } }, id, { now }).why, 'TRADING_OFF');
  const f = structuredClone(s), r = forceDecision(f, id, { now, spec });
  assert.equal(r.ok, true);
  assert.equal(f.orders.length, 1);
  assert.equal(f.orders[0].forced, true);
  assert.equal(f.orders[0].activeAfter, T0 + 3 * MIN);
  assert.equal(f.orders[0].plan.gate, veto);
  assert.deepEqual([f.decisions[0].status, f.decisions[0].reason, f.decisions[0].overrode], ['Approved', 'FRED_OVERRIDE', veto]);
  assert.equal(f.events[0].title, 'OVERRIDDEN');
  assert.equal(forceDecision(f, id, { now }).why, 'NOT_DECLINED');
  const full = structuredClone(s); full.positions = [{ symbol: 'AAPLUSDT', entry: 1, qty: 1, direction: 1 }, { symbol: 'X', entry: 1, qty: 1, direction: 1 }, { symbol: 'Y', entry: 1, qty: 1, direction: 1 }];
  full.cfg.maxOpen = 3;
  assert.equal(forceDecision(full, id, { now }).why, 'MAX_OPEN_POSITIONS');
  assert.equal(overridable({ ...s.decisions[0], reason: 'ALREADY_IN_SYMBOL' }, now), false);
});

test("Fred's marks, pins and skips survive a cycle and the save, and bad values normalize", () => {
  const marks = { NVDAUSDT: [{ id: 'm1', type: 'fvg', dir: 'bull', t1: T0, t2: T0 + 3 * MIN, p1: 100, p2: 101, tf: '15m' }] };
  const s = persistable(run({ ...freshState(), marks, pins: ['NVDAUSDT'] }, bars([[100.4, 100.6, 100.5]]), T0 + MIN + 1, null));
  assert.deepEqual(s.marks, marks);
  assert.deepEqual(s.pins, ['NVDAUSDT']);
  const n = normalize({ marks: [], pins: 'x', skips: null });
  assert.deepEqual([n.marks, n.pins, n.skips], [{}, [], []]);
});

test('chart klines use open time and flag the forming candle', async () => {
  const now = T0 + 30 * MIN;
  const rows = [[T0, '1', '2', '0.5', '1.5', '10', T0 + 15 * MIN - 1], [T0 + 15 * MIN, '1.5', '2', '1', '1.8', '4', T0 + 30 * MIN + 15 * MIN - 1]];
  let asked;
  const out = await chartBars('NVDAUSDT', '15m', { now, get: async (path, params) => { asked = params; return rows; } });
  assert.deepEqual(out.map(b => [b.t, b.c, b.closed]), [[T0, 1.5, true], [T0 + 15 * MIN, 1.8, false]]);
  assert.equal(asked.interval, '15m');
  await assert.rejects(chartBars('NVDAUSDT', '2h', { get: async () => rows }));
});

const mk = (o) => ({ id: o.id ?? Math.random().toString(36).slice(2), tf: '15m', ...o });

test("Fred's latest hand-drawn MSS against the proposal vetoes it; auto and later marks don't count", () => {
  const p = plan(); // long, entry 100, signal at T0
  const bear = mk({ type: 'mss', dir: 'bear', t1: T0 - 60 * MIN, p1: 101 });
  assert.match(markCheck(p, [bear]).veto, /bear MSS .* against this long/);
  // a newer bull MSS overrides the older bear one
  assert.equal(markCheck(p, [bear, mk({ type: 'mss', dir: 'bull', t1: T0 - 20 * MIN, p1: 99.5 })]).veto, null);
  // auto marks and marks placed after the signal bar are ignored
  assert.equal(markCheck(p, [{ ...bear, auto: true }]).veto, null);
  assert.equal(markCheck(p, [{ ...bear, t1: T0 + 5 * MIN }]).veto, null);
  assert.equal(latestMss([bear, { ...bear, id: 'x', dir: 'bull', t1: T0 - 30 * MIN }]).dir, 'bull');
});

test("an entry inside Fred's opposite-direction FVG / OB is vetoed; a same-direction zone on the POI is recorded as confluence", () => {
  const p = plan(); // POI 99.4–99.9, entry FVG 99.8–100.2, entry 100
  const against = mk({ type: 'ob', dir: 'bear', t1: T0 - 90 * MIN, t2: T0 - 75 * MIN, p1: 99.95, p2: 100.4 });
  assert.match(markCheck(p, [against]).veto, /inside your bear OB/);
  const same = mk({ id: 'z1', type: 'fvg', dir: 'bull', t1: T0 - 90 * MIN, t2: T0 - 60 * MIN, p1: 99.2, p2: 99.5 });
  const r = markCheck(p, [same]);
  assert.equal(r.veto, null);
  assert.deepEqual(r.summary.with, ['z1']);
  assert.equal(features({ ...p, marks: r.summary }).marks, 'confluence');
  assert.equal(features(p).marks, 'none');
  // a same-direction zone away from the POI and entry FVG is not confluence
  assert.equal(markCheck(p, [{ ...same, p1: 101, p2: 102 }]).summary.confluence, false);
});

test('cycle declines a proposal against Fred\'s marks and records his marks on the plan', () => {
  const series = bars([[100.4, 100.6, 100.5], [100.3, 100.6, 100.5]]);
  const marks = { NVDAUSDT: [mk({ type: 'mss', dir: 'bear', t1: T0 - 30 * MIN, p1: 100.8 })] };
  const s = run({ ...freshState(), marks }, series, T0 + 2 * MIN + 1);
  assert.equal(s.decisions[0].status, 'Declined');
  assert.match(s.decisions[0].reason, /^MARK · your bear MSS/);
  assert.equal(s.orders.length, 0);
  const ok = run({ ...freshState(), marks: { NVDAUSDT: [mk({ type: 'fvg', dir: 'bull', t1: T0 - 60 * MIN, p1: 99.3, p2: 99.6 })] } }, series, T0 + 2 * MIN + 1);
  assert.equal(ok.decisions[0].status, 'Approved');
  assert.equal(ok.orders[0].plan.marks.confluence, true);
});

test('self-learning: a bucket that loses in both halves and worse than the rest is auto-activated; removed keys stay out', () => {
  // 40 rows over time: NVDA night signals lose in both halves, everything else wins a little.
  const rows = Array.from({ length: 40 }, (_, i) => {
    const bad = i % 3 === 0;
    return { t: T0 + i * 864e5, R: bad ? -1 : 0.4, f: { symbol: bad ? 'NVDA' : 'TSLA', hour: bad ? 'night' : 'mid', side: i % 2 ? 'long' : 'short' }, src: i < 30 ? 'bt' : 'live' };
  });
  const out = autoLearn(rows, [], {}, { now: T0 });
  const keys = out.added.map(r => r.value).sort();
  assert.deepEqual(keys, ['hour=night', 'symbol=NVDA']);
  assert.ok(out.added.every(r => r.auto && r.rule === 'avoid' && /前半/.test(r.evidence)));
  // Fred removed one: it is never learned again.
  assert.deepEqual(autoLearn(rows, [], { 'avoid:symbol=NVDA': 'removed' }).added.map(r => r.value), ['hour=night']);
  // The rule gates a matching proposal through preTrade.
  const cfg = v14().cfg, ctx = { cfg, equity: 1000, openNotional: 0, openCount: 0, holding: false, spec, book: null, funding: null };
  assert.match(preTrade(plan({ signalAt: Date.parse('2026-11-24T05:00:00Z') }), { ...ctx, active: out.added }).reason, /RULE · 唔做/);
  // Too few rows, or a bucket that only loses in one half: nothing learned.
  assert.equal(autoLearn(rows.slice(0, 15), []).added.length, 0);
  const oneHalf = rows.map((r, i) => (i >= 20 && r.f.symbol === 'NVDA' ? { ...r, R: 1 } : r));
  assert.equal(autoLearn(oneHalf, []).added.length, 0);
  // A learned rule whose bucket wins in the second half is retired.
  const back = autoLearn(oneHalf, out.added);
  assert.deepEqual(back.retired.map(r => r.value).sort(), ['hour=night', 'symbol=NVDA']);
});

test('postmortem replay gives the same fill, exit and R as the desk for an approved plan', () => {
  const up = bars([[100.4, 100.6, 100.5], [100.3, 100.6, 100.5], [99.9, 100.5, 100.2], [100.2, 104.2, 104]]);
  const s = run(run(v14(), up.slice(0, 13), T0 + 2 * MIN + 1), up, T0 + 4 * MIN + 1);
  const t = s.trades[0];
  const sim = simulatePlan(t.plan, up, s.cfg, { activeAfter: T0 + 2 * MIN });
  assert.equal(sim.reason, t.reason);
  assert.equal(sim.entryAt, t.entryAt);
  assert.ok(Math.abs(sim.r - t.r) < 0.01, `sim ${sim.r} vs desk ${t.r}`);
  assert.ok(t.mfe > 3 && t.mae <= 0, `mae ${t.mae} mfe ${t.mfe}`);
  assert.equal(classifyTrade(t), 'TRUE_POSITIVE');
});

test('a declined proposal gets a counterfactual once its window is over, grouped by the filter that declined it', () => {
  const marks = { NVDAUSDT: [{ id: 'm', type: 'mss', dir: 'bear', t1: T0 - 30 * MIN, p1: 100.8, tf: '15m' }] };
  const path = [[100.4, 100.6, 100.5], [100.3, 100.6, 100.5], [99.9, 100.5, 100.2], [100.2, 104.2, 104]];
  const s1 = run({ ...freshState(), marks }, bars(path).slice(0, 13), T0 + 2 * MIN + 1);
  assert.equal(s1.decisions[0].status, 'Declined');
  assert.equal(s1.decisions[0].post, undefined); // window still open
  const s2 = run(s1, bars(path), T0 + 4 * MIN + 1);
  const post = s2.decisions[0].post;
  assert.equal(post.outcome, 'MISSED_OPPORTUNITY');
  assert.equal(post.filter, 'Your MSS mark');
  assert.ok(post.r > 3);
  const rep = filterReport(s2.decisions);
  assert.equal(rep[0].filter, 'Your MSS mark');
  assert.equal(rep[0].missed, 1);
  assert.match(rep[0].verdict, /樣本太細/);
});

const tr = (i, pnl, r, o = {}) => ({ id: `t${i}`, symbol: 'NVDAUSDT', direction: 1, pnl, r, reason: r > 0 ? 'Target' : 'Stop',
  entryAt: Date.parse('2026-11-17T15:00:00Z') + i * 864e5, exitAt: Date.parse('2026-11-17T15:40:00Z') + i * 864e5,
  plan: plan({ signalAt: Date.parse('2026-11-17T14:58:00Z') + i * 864e5 }), ...o });

test('weekly digest: win rate, expectancy, profit factor, R stats and buckets as in the skill', () => {
  const ts = [tr(0, 30, 3), tr(1, -10, -1), tr(2, -10, -1, { reason: 'Time exit', mae: 0.2, mfe: 0.6 }), tr(7, 20, 2)];
  assert.equal(weekOf(ts[0].exitAt), '2026-11-16');
  assert.equal(weekOf(ts[3].exitAt), '2026-11-23');
  const d = digest(ts, { week: '2026-11-16' });
  assert.equal(d.trades, 3);
  assert.ok(Math.abs(d.winRate - 1 / 3) < 1e-9);
  assert.ok(Math.abs(d.expectancy - 10 / 3) < 1e-9);
  assert.equal(d.profitFactor, 1.5);
  assert.equal(d.avgMaeR, 0); // MAE clamped to <= 0 on read
  assert.equal(d.by.exit['Time exit'].losses, 1);
  assert.equal(digest(ts).trades, 4);
  assert.equal(digest([tr(0, 5, 0.5)]).profitFactor, null);
});

test('coach: findings cite evidence, verdict ladder, no breach claimed where no limit exists', () => {
  const ts = [tr(0, -16, -1.6), tr(1, -10, -1, { plan: plan({ signalAt: Date.parse('2026-11-18T14:30:00Z') }), entryAt: Date.parse('2026-11-18T15:00:00Z') }),
    tr(2, -10, -1, { plan: { ...plan(), market: { rec: 'REDUCE_ONLY' } } })];
  const c = coach(ts, { reviews: {}, start: 1000 });
  assert.equal(c.verdict, 'REVIEW_REQUIRED');
  assert.ok(c.findings.some(f => f.severity === 'critical' && /1.60R/.test(f.text)));
  assert.ok(c.findings.some(f => f.axis === 'execution' && /30 min/.test(f.text)));
  assert.ok(c.findings.some(f => f.axis === 'regime' && /唔算犯規/.test(f.text)));
  assert.ok(c.findings.some(f => /連蝕 3 單.*未清楚/.test(f.text)));
  assert.deepEqual(c.rootCauses, { risk_sizing: 1, execution: 1, market_environment: 1 });
  assert.equal(coach([tr(0, 20, 2)], { reviews: { t0: { agree: true } } }).verdict, 'OK');
});

test('PMR presets: fresh and older accounts move to loose-1.5R-r720 once; Fred\'s later choice stands', () => {
  const f = freshState().cfg;
  assert.equal(f.pmrPreset, 'loose-1.5R-r720');
  assert.deepEqual(f.pmr, PMR_PRESETS['loose-1.5R-r720'].pmr);
  assert.equal(f.pmr.retestMin, 720); assert.equal(f.pmr.mssMin, 90);
  assert.equal(f.minNetRR, 1.2); assert.equal(f.timeExitMin, null); assert.equal(f.pmr.targetR, 1.5);
  // Saved before presets (rev 0), on loose-2.5R (rev 1) and on loose-1.5R-hold (rev 2): all take the new default once.
  for (const cfg of [{ ...DEFAULT_CFG, pmrPreset: 'loose-1.5R-hold', presetRev: 2, pmr: { ...PMR_PRESETS['loose-1.5R-hold'].pmr }, minNetRR: 1.2, timeExitMin: null, riskPct: 0.5 },
    { ...DEFAULT_CFG, pmrPreset: undefined, presetRev: undefined, pmr: {}, minNetRR: 2, timeExitMin: 90, riskPct: 0.5 },
    { ...DEFAULT_CFG, pmrPreset: 'loose-2.5R', presetRev: undefined, pmr: { ...PMR_PRESETS['loose-2.5R'].pmr }, minNetRR: 1.5, timeExitMin: 90, riskPct: 0.5 }]) {
    const n = normalize({ cfg }).cfg;
    assert.equal(n.pmrPreset, 'loose-1.5R-r720'); assert.equal(n.presetRev, 3); assert.equal(n.pmr.retestMin, 720);
    assert.equal(n.pmr.targetR, 1.5); assert.equal(n.minNetRR, 1.2); assert.equal(n.timeExitMin, null); assert.equal(n.riskPct, 0.5);
  }
  // After that, switching back to v1.4 sticks.
  const back = normalize(normalize({ cfg: applyPmrPreset({ ...freshState().cfg }, 'v1.4') }));
  assert.equal(back.cfg.pmrPreset, 'v1.4'); assert.deepEqual(back.cfg.pmr, {});
  assert.equal(back.cfg.minNetRR, 2); assert.equal(back.cfg.timeExitMin, 90);
  assert.equal(applyPmrPreset({ pmrPreset: 'v1.4' }, 'nope').pmrPreset, 'v1.4');
});

test('Fred\'s own entry / SL / target marks are recorded on the plan (latest before the signal), never a veto', () => {
  const marks = [{ id: 'a', type: 'sl', t1: T0 - 30 * MIN, p1: 98.5, at: 1 }, { id: 'b', type: 'sl', t1: T0 - 20 * MIN, p1: 98.8, at: 2 },
    { id: 'c', type: 'tp', t1: T0 - 20 * MIN, p1: 103, at: 3 }, { id: 'd', type: 'tp', t1: T0 + 5 * MIN, p1: 110, at: 4 }, { id: 'e', type: 'en', t1: T0 - 10 * MIN, p1: 100.2, at: 5 }];
  const mk = markCheck(plan(), marks);
  assert.equal(mk.veto, null);
  assert.equal(mk.summary.sl, 98.8);
  assert.equal(mk.summary.tp, 103);   // the target drawn after the signal does not count
  assert.equal(mk.summary.en, 100.2);
  // Fib A 98 -> B 102 drawn before the signal: entry 100 sits at the 0.5 retracement; one that ends after the signal does not count
  const fib = markCheck(plan(), [{ id: 'f', type: 'fib', t1: T0 - 60 * MIN, t2: T0 - 20 * MIN, p1: 98, p2: 102, at: 1 }, { id: 'g', type: 'fib', t1: T0 - 60 * MIN, t2: T0 + 5 * MIN, p1: 90, p2: 110, at: 2 }]);
  assert.deepEqual(fib.summary.fib, { a: 98, b: 102, ret: 0.5 });
  assert.equal(fib.veto, null);
  assert.equal(fibLevel({ p1: 98, p2: 102 }, 0.618), 102 - 4 * 0.618);
});

test('a proposal Fred rejects on the picks wall is its own postmortem filter', () => {
  const decisions = [{ id: 'x', t: T0, status: 'Declined', reason: 'FRED_REJECT', plan: plan(), post: { done: true, filled: true, r: 1.5, outcome: 'MISSED_OPPORTUNITY' } }];
  assert.equal(filterReport(decisions)[0].filter, 'Fred rejected');
});

test("markCheck's record-only copy of Fred's en / sl / tp ignores Past-mode marks", () => {
  const lv = (type, p1, at, over = {}) => mk({ type, t1: T0 - 30 * MIN, p1, at, ...over });
  const marks = [lv('en', 99, T0 - 20 * MIN), lv('sl', 98, T0 - 20 * MIN), lv('tp', 103, T0 - 20 * MIN),
    lv('en', 50, T0 - 5 * MIN, { mode: 'past' }), lv('sl', 40, T0 - 5 * MIN, { mode: 'past' }), lv('tp', 60, T0 - 5 * MIN, { mode: 'past' })];
  const r = markCheck(plan(), marks);
  assert.deepEqual([r.summary.en, r.summary.sl, r.summary.tp], [99, 98, 103]);
  assert.deepEqual([markCheck(plan(), marks.slice(3)).summary.en, markCheck(plan(), marks.slice(3)).veto], [null, null]);
});

// ---------- R74 fill evidence (record only, spec 2026-12-21 §1) ----------
const NEW_FIELDS = ['paperEvidence', 'exitEvidence', 'paperExits'];
const stripEvidence = s => JSON.parse(JSON.stringify(s, (k, v) => NEW_FIELDS.includes(k) ? undefined : v));
// The stop-wins scenario: the order goes live at T0 + 2m, fills on the T0 + 3m bar and is stopped on the T0 + 4m bar.
const evPath = [[99.9, 100.4, 100.2], [100.3, 100.4, 100.35], [99.9, 100.2, 100.1], [98.5, 105, 100]];
const traded = series => series.map(b => ({ ...b, c: b.c + 0.01, v: 7, q: 700, tb: 300 }));
const evMarket = (series, now, extra = {}) => market(series, now, { tradeBars: { NVDAUSDT: traded(series) }, pmrSource: 'mark',
  book: { NVDAUSDT: { bid: 100.49, ask: 100.51, t: now - 1000 } }, funding: { NVDAUSDT: { rate: 0.0001, next: T0 + 8 * 60 * MIN, mark: 100.5 } }, ...extra });
const evRun = (state, series, now, extra, opts = {}) => cycle(state, evMarket(series, now, extra), { now, makeScanner: fakeScanner(plan()), ...opts });

test('R74: a fill and close in the same cycle record traded volume / price, mark, book, spread and the exit leg', () => {
  const s1 = run(freshState(), bars(evPath).slice(0, 13), T0 + 2 * MIN + 1);
  assert.equal(s1.orders.length, 1);
  const now = T0 + 4 * MIN + 1, series = bars(evPath), s2 = evRun(s1, series, now);
  const t = s2.trades[0];
  assert.equal(t.reason, 'Stop');
  const at = x => series.find(b => b.t === x);
  const tb = x => ({ o: at(x).o, h: at(x).h, l: at(x).l, c: at(x).c + 0.01, v: 7, q: 700, tb: 300 }), mb = x => ({ o: at(x).o, h: at(x).h, l: at(x).l, c: at(x).c });
  assert.equal(t.entryAt, T0 + 3 * MIN);
  const e = t.paperEvidence;
  assert.deepEqual({ ...e, spreadPct: undefined }, { cycleAt: now, source: 'mark', barEnd: t.entryAt, fillPrice: t.entry, requested: t.qty,
    tradeVolume: 7, tradeQuoteVolume: 700, tradeTakerBuyQuote: 300, tradePrice: at(t.entryAt).c + 0.01, markPrice: at(t.entryAt).c,
    tradeBar: tb(t.entryAt), markBar: mb(t.entryAt), book: { bid: 100.49, ask: 100.51, t: now - 1000 }, spreadPct: undefined, markAtCycle: 100.5 });
  assert.ok(Math.abs(e.spreadPct - 0.02 / 100.5 * 100) < 1e-9, `spread ${e.spreadPct}`);
  const x = t.exitEvidence;
  assert.deepEqual({ ...x, spreadPct: undefined }, { cycleAt: now, barEnd: t.exitAt, exitPrice: t.exit, tradeVolume: 7, tradeQuoteVolume: 700, tradeTakerBuyQuote: 300,
    tradePrice: at(t.exitAt).c + 0.01, markPrice: at(t.exitAt).c, tradeBar: tb(t.exitAt), markBar: mb(t.exitAt), book: { bid: 100.49, ask: 100.51, t: now - 1000 }, spreadPct: undefined, markAtCycle: 100.5 });
  assert.deepEqual(t.paperExits, [[t.exitAt, t.exit, 'Stop', t.qty]]);
});

test('R74: missing traded bars, mark bars, book or cycle mark give null evidence fields, never 0', () => {
  const s1 = run(freshState(), bars(evPath).slice(0, 13), T0 + 2 * MIN + 1);
  const now = T0 + 4 * MIN + 1;
  const s2 = cycle(s1, market(bars(evPath), now, { book: {}, funding: {} }), { now, makeScanner: fakeScanner(plan()) });
  const e = s2.trades[0].paperEvidence, x = s2.trades[0].exitEvidence;
  for (const k of ['source', 'tradeVolume', 'tradeQuoteVolume', 'tradeTakerBuyQuote', 'tradePrice', 'markPrice', 'tradeBar', 'markBar', 'book', 'spreadPct', 'markAtCycle']) assert.equal(e[k], null, k);
  for (const k of ['tradeVolume', 'tradeQuoteVolume', 'tradeTakerBuyQuote', 'tradePrice', 'markPrice', 'tradeBar', 'markBar', 'book', 'spreadPct', 'markAtCycle']) assert.equal(x[k], null, k);
  // traded bars loaded but not covering the fill minute; PMR on traded klines = no mark price
  const s3 = evRun(s1, bars(evPath), now, { tradeBars: { NVDAUSDT: [] }, pmrSource: 'trade' });
  assert.deepEqual([s3.trades[0].paperEvidence.tradeVolume, s3.trades[0].paperEvidence.markPrice, s3.trades[0].paperEvidence.source], [null, null, 'trade']);
  // a traded bar with a null volume (NaN after a JSON round trip) gives null, never a sum that counts it as 0
  const s4 = evRun(s1, bars(evPath), now, { tradeBars: { NVDAUSDT: traded(bars(evPath)).map(b => ({ ...b, v: null })) } });
  assert.deepEqual([s4.trades[0].paperEvidence.tradeVolume, s4.trades[0].paperEvidence.tradeQuoteVolume], [null, 700]);
});

test('R74: a position or trade from the input state is never re-stamped; a later close adds only the exit evidence', () => {
  const up = [[99.9, 100.4, 100.2], [100.3, 100.4, 100.35], [99.9, 100.2, 100.1], [100.1, 100.3, 100.2]];
  const s1 = run(freshState(), bars(up).slice(0, 13), T0 + 2 * MIN + 1);
  const s2 = evRun(s1, bars(up), T0 + 4 * MIN + 1);
  assert.equal(s2.positions.length, 1);
  const ev = s2.positions[0].paperEvidence;
  assert.equal(ev.cycleAt, T0 + 4 * MIN + 1);
  const s3 = evRun(s2, bars([...up, [100.1, 100.3, 100.2]]), T0 + 5 * MIN + 1);
  assert.deepEqual(s3.positions[0].paperEvidence, ev);
  // an input position without evidence (filled before this change) stays without it
  const old = structuredClone(s2); delete old.positions[0].paperEvidence;
  assert.equal(evRun(old, bars([...up, [100.1, 100.3, 100.2]]), T0 + 5 * MIN + 1).positions[0].paperEvidence, undefined);
  // it closes later: the trade keeps the fill cycle's evidence and gets exit evidence once
  const s4 = evRun(s2, bars([...up, [98.5, 100.3, 99]]), T0 + 5 * MIN + 1);
  assert.equal(s4.trades[0].reason, 'Stop');
  assert.deepEqual(s4.trades[0].paperEvidence, ev);
  assert.equal(s4.trades[0].exitEvidence.cycleAt, T0 + 5 * MIN + 1);
  const s5 = evRun(s4, bars([...up, [98.5, 100.3, 99], [99, 99.2, 99.1]]), T0 + 6 * MIN + 1);
  assert.deepEqual(s5.trades[0].exitEvidence, s4.trades[0].exitEvidence);
  // an old trade without evidence is not stamped by a later cycle
  const plain = structuredClone(s4); for (const k of NEW_FIELDS) delete plain.trades[0][k];
  const s6 = evRun(plain, bars([...up, [98.5, 100.3, 99], [99, 99.2, 99.1]]), T0 + 6 * MIN + 1);
  for (const k of NEW_FIELDS) assert.equal(s6.trades[0][k], undefined, k);
});

test('R74: the evidence pass is record only: same decisions, orders, positions, trades, events and account with it skipped', () => {
  const up = [[99.9, 100.4, 100.2], [100.3, 100.4, 100.35], [99.9, 100.2, 100.1], [100.1, 100.3, 100.2]];
  const s0 = freshState(), now1 = T0 + 2 * MIN + 1;
  const cases = [[s0, bars(evPath), now1], [run(freshState(), bars(evPath).slice(0, 13), now1), bars(evPath), T0 + 4 * MIN + 1],
    [run(freshState(), bars(up).slice(0, 13), now1), bars(up), T0 + 4 * MIN + 1]];
  for (const [input, series, now] of cases) {
    const copy = structuredClone(input);
    const on = evRun(input, series, now), off = evRun(input, series, now, {}, { evidence: false });
    assert.deepEqual(input, copy, 'input untouched');
    assert.ok(![...off.positions, ...off.trades].some(p => NEW_FIELDS.some(k => k in p)), 'skipped pass adds nothing');
    assert.ok([...on.positions, ...on.trades].some(p => p.paperEvidence), 'each case has a fill to stamp');
    assert.deepEqual(stripEvidence(on), JSON.parse(JSON.stringify(off)));
    for (const k of ['decisions', 'orders', 'acct']) assert.deepEqual(on[k], off[k], k);
  }
});

test('R74: a throwing evidence recorder is caught: same decisions, trades, account and save, error stored', () => {
  const s1 = run(freshState(), bars(evPath).slice(0, 13), T0 + 2 * MIN + 1), now = T0 + 4 * MIN + 1;
  const boom = { NVDAUSDT: { rate: 0.0001, next: T0 + 8 * 60 * MIN, get mark() { throw new Error('recorder boom'); } } };
  const bad = evRun(s1, bars(evPath), now, { funding: boom }), good = evRun(s1, bars(evPath), now);
  assert.equal(bad.evidenceError, 'recorder boom');
  assert.equal(good.evidenceError, undefined);
  const { evidenceError, ...rest } = stripEvidence(bad);
  assert.deepEqual(rest, stripEvidence(good));
  for (const k of ['decisions', 'orders', 'positions', 'acct', 'lastCycle']) assert.deepEqual(stripEvidence(bad[k]), stripEvidence(good[k]), k);
  assert.equal(bad.trades.length, 1);
  assert.doesNotThrow(() => persistable(bad));
});
