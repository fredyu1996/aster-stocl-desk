import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { exportLocal } from '../bot/research.mjs';
import { DATA_FILES, buildExport, exportResearch, gitBlobSha } from '../core/research.mjs';

const H = 3600_000, D1 = Date.UTC(2026, 11, 18, 15), D2 = Date.UTC(2026, 11, 19, 15);
const day1 = 'days/2026-12-18', day2 = 'days/2026-12-19';
const pmrPlan = (t, k) => ({ pattern: { t }, poi: { knownAt: k } });

// Synthetic state: one closed PMR trade (with fill evidence), a declined and a no-fill PMR decision, one closed SMC trade
// with partial exits, an SMC entry and a declined candidate, PMR / SMC / Fred setups traded and not.
function fixture() {
  return {
    acct: { start: 1000, balance: 1005 }, positions: [], orders: [],
    trades: [{ id: 'AAPLUSDT-1', symbol: 'AAPLUSDT', direction: 1, entry: 10, exit: 11, entryAt: D1 - H, exitAt: D1, pnl: 5, plan: pmrPlan(100, 200),
      paperEvidence: { tradeVolume: 12, markPrice: null }, exitEvidence: { tradeVolume: 3 }, paperExits: [[D1, 11, 'Target', 2]] }],
    decisions: [
      { id: 'TSLAUSDT-3', t: D2 + 1, symbol: 'TSLAUSDT', status: 'No fill', reason: 'ENTRY_WINDOW_PASSED', plan: pmrPlan(5, 6) },
      { id: 'MSFTUSDT-2', t: D2, symbol: 'MSFTUSDT', status: 'Declined', reason: 'NET_RR', plan: pmrPlan(1, 2) },
      { id: 'AAPLUSDT-1', t: D1 - 2 * H, symbol: 'AAPLUSDT', status: 'Approved', reason: 'OK', plan: pmrPlan(100, 200) },
    ],
    setups: [
      { id: 'pmr|AAPLUSDT|100|200', source: 'pmr', symbol: 'AAPLUSDT', direction: 1, entry: 10, stop: 9, target: 12, seenAt: D1 - 3 * H, proposal: {} },
      { id: 'pmr|MSFTUSDT|1|2', source: 'pmr', symbol: 'MSFTUSDT', direction: -1, entry: 5, stop: 6, target: 3, seenAt: D2 - H, proposal: {} },
      { id: 'pmr|AMDUSDT|7|8', source: 'pmr', symbol: 'AMDUSDT', direction: 1, entry: 5, stop: 4, target: 7, seenAt: D2 - H, eval: { outcome: 'tp', r: 2 } },
      { id: 'smc|NVDAUSDT|L|1|2', key: 'smc|NVDAUSDT|L|1|2', source: 'smc', symbol: 'NVDAUSDT', direction: 1, entry: 2, stop: 1, target: 4, seenAt: D2 - 2 * H, entered: 'smc|NVDAUSDT|5' },
      { id: 'smc|NVDAUSDT|5', key: 'smc|NVDAUSDT|L|1|2', source: 'smc', symbol: 'NVDAUSDT', direction: 1, entry: 2, stop: 1, target: 4, seenAt: D2 - H, ref: { kind: 'trade', id: 'smc|NVDAUSDT|5' } },
      { id: 'smc|AMDUSDT|S|9|10', key: 'smc|AMDUSDT|S|9|10', source: 'smc', symbol: 'AMDUSDT', direction: -1, entry: 9, stop: 10, target: 7, seenAt: D2 - H, skip: 'NO_ROOM' },
      { id: 'past-1', source: 'fred', symbol: 'COINUSDT', direction: 1, entry: 1, stop: 0.5, target: 2, seenAt: D1, ref: { kind: 'past', id: 'past-1' } },
      { id: 'plan-1', source: 'fred', symbol: 'COINUSDT', direction: 1, entry: 1, stop: 0.5, target: 2, seenAt: D1, ref: { kind: 'plan', id: 'plan-1' } },
    ],
    fred: { plans: [{ id: 'plan-1', status: 'won', fillAt: D1 }], past: [{ id: 'past-1' }] },
    smc: {
      acct: { cash: 500, pos: {} }, equity: 505,
      trades: [{ id: 'smc|NVDAUSDT|5', symbol: 'NVDAUSDT', entryAt: D2 - H, exitAt: D2, pnl: 5, paperExits: [[D2 - 1, 3, 'tp1', 1], [D2, 4, 'tp2', 1]] }],
      decisions: [
        { t: D2 - H, symbol: 'NVDAUSDT', side: 'L', status: 'Entered', reason: '15m ob q 3' },
        { t: D2 - H, symbol: 'AMDUSDT', side: 'S', status: 'Declined', reason: 'TRADING_OFF' },
      ],
    },
    lastCycle: { t: D2 + 5000 }, cloud: { run: '42', t: D2 + 5000 },
  };
}

const mapRead = m => async p => m.get(p) ?? null;
const json = (files, p) => JSON.parse(files.get(p));

test('research export: layout, rows by day, evidence passed through untouched', async () => {
  const st = fixture(), files = await buildExport(st, mapRead(new Map()), { sourceRef: 'c0', now: 7 });
  for (const d of [day1, day2]) for (const f of [...DATA_FILES, 'manifest.json']) assert.ok(files.has(`${d}/${f}`), `${d}/${f}`);
  assert.ok(files.has('snapshots/2026-12-19/stock-desk-state.json') && files.has('README.md'));
  const sha = gitBlobSha(JSON.stringify(st));
  assert.equal(files.get('snapshots/2026-12-19/stock-desk-state.json'), JSON.stringify({ ...st, source_sha: sha }));
  assert.deepEqual(json(files, `${day1}/pmr_trades.json`), [st.trades[0]]);
  assert.deepEqual(json(files, `${day2}/smc_trades.json`), [st.smc.trades[0]]);
  assert.deepEqual(json(files, `${day2}/decisions.json`).map(d => `${d.model} ${d.symbol} ${d.status}`).sort(),
    ['pmr MSFTUSDT Declined', 'pmr TSLAUSDT No fill', 'smc AMDUSDT Declined', 'smc NVDAUSDT Entered']);
  assert.deepEqual(json(files, `${day1}/decisions.json`).map(d => d.id), ['AAPLUSDT-1']);
  assert.equal(json(files, `${day1}/signals.json`).length, 3);
  const acc = json(files, `${day2}/accounts.json`);
  assert.deepEqual(acc, [{ at: D2 + 5000, stateBlobSha: sha, run: '42', pmr: { equity: 1005, cash: 1005, open: 0, pending: 0 }, smc: { equity: 505, cash: 500, open: 0, pending: 0 } }]);
  assert.deepEqual(json(files, `${day1}/accounts.json`), []);
  const man = json(files, `${day2}/manifest.json`), run = man.runs[0];
  assert.equal(man.runs.length, 1);
  assert.deepEqual(run.source, { stateBlobSha: sha, sourceRef: 'c0', cloudRun: '42', cloudT: D2 + 5000, stateAt: D2 + 5000 });
  assert.equal(run.exportedAt, 7);
  assert.equal(run.prevExportedAt, null);
  assert.deepEqual(run.coverage.pmr_decisions, { n: 3, oldest: D1 - 2 * H, newest: D2 + 1 });
  assert.deepEqual(run.coverage.setups_smc, { n: 3, oldest: D2 - 2 * H, newest: D2 - H });
  assert.ok('pmrPreset' in run.cfg && 'smcScope' in run.cfg);
  assert.deepEqual(json(files, 'latest.json'), run);
  assert.deepEqual(json(files, `${day1}/manifest.json`).runs, []);
  assert.equal(man.counts['decisions.json'], 4);
  assert.equal(man.sha256['decisions.json'], createHash('sha256').update(files.get(`${day2}/decisions.json`)).digest('hex'));
});

test('research export: missed = declined / no-fill decisions + setups never traded', async () => {
  const files = await buildExport(fixture(), mapRead(new Map()));
  const keys = d => json(files, `${d}/missed.json`).map(m => m.key);
  assert.deepEqual(keys(day1), ['setup|past-1']); // AAPL traded, Fred's plan filled
  assert.deepEqual(keys(day2).sort(), [`pmr|MSFTUSDT-2|${D2}`, `pmr|TSLAUSDT-3|${D2 + 1}`, `smc|AMDUSDT|S|${D2 - H}`,
    'setup|pmr|AMDUSDT|7|8', 'setup|pmr|MSFTUSDT|1|2', 'setup|smc|AMDUSDT|S|9|10'].sort());
  const m = json(files, `${day2}/missed.json`), by = k => m.find(x => x.key === k);
  assert.equal(by('setup|pmr|MSFTUSDT|1|2').why, 'Declined NET_RR');
  assert.equal(by('setup|pmr|MSFTUSDT|1|2').decisionId, 'MSFTUSDT-2');
  // graded final → missed; not graded yet → pending; decisions are final
  assert.deepEqual(m.filter(x => x.class === 'missed').map(x => x.key).sort(),
    [`pmr|MSFTUSDT-2|${D2}`, `pmr|TSLAUSDT-3|${D2 + 1}`, `smc|AMDUSDT|S|${D2 - H}`, 'setup|pmr|AMDUSDT|7|8'].sort());
  assert.equal(json(files, `${day1}/missed.json`)[0].class, 'pending');
  assert.deepEqual(json(files, `${day1}/missed.json`)[0].ref, { kind: 'past', id: 'past-1' });
  assert.equal(by('setup|pmr|AMDUSDT|7|8').why, 'NO_PROPOSAL');
  assert.equal(by('setup|pmr|AMDUSDT|7|8').outcome, 'tp');
  assert.equal(by('setup|smc|AMDUSDT|S|9|10').why, 'NO_ROOM');
});

test('research export (local): idempotent, keeps rows the live state capped away, drops a missed row once traded', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'research-'));
  try {
    const st = fixture();
    const a = await exportLocal(st, dir, { now: 1 });
    assert.ok(a.files > 10);
    assert.equal((await exportLocal(st, dir, { now: 2 })).files, 0); // same state: nothing changes
    // Trades / decisions capped away, the MSFT setup traded later, an evaluation updated, a newer cycle.
    const st2 = fixture();
    st2.trades = []; st2.smc.trades = []; st2.decisions = [];
    st2.positions = [{ id: 'MSFTUSDT-9', symbol: 'MSFTUSDT', plan: pmrPlan(1, 2), entry: 5, qty: 1, direction: -1 }];
    st2.setups.find(s => s.id === 'pmr|AMDUSDT|7|8').eval = { outcome: 'sl', r: -1 };
    st2.lastCycle.t = D2 + 9000;
    await exportLocal(st2, dir, { now: 3 });
    const rd = async p => JSON.parse(await readFile(join(dir, p), 'utf8'));
    assert.equal((await rd(`${day1}/pmr_trades.json`)).length, 1);
    assert.equal((await rd(`${day2}/smc_trades.json`)).length, 1);
    assert.equal((await rd(`${day2}/decisions.json`)).length, 4);
    assert.equal((await rd(`${day2}/accounts.json`)).length, 2);
    assert.equal((await rd(`${day2}/signals.json`)).find(s => s.id === 'pmr|AMDUSDT|7|8').eval.outcome, 'sl');
    const missed = (await rd(`${day2}/missed.json`)).map(m => m.key);
    assert.ok(!missed.includes('setup|pmr|MSFTUSDT|1|2') && missed.includes(`pmr|MSFTUSDT-2|${D2}`));
    assert.deepEqual(await readdir(join(dir, 'days')), ['2026-12-18', '2026-12-19']);
    const runs = (await rd(`${day2}/manifest.json`)).runs;
    assert.deepEqual(runs.map(r => [r.exportedAt, r.prevExportedAt, r.prevStateAt]), [[1, null, null], [3, 1, D2 + 5000]]);
    assert.equal(runs[1].coverage.pmr_trades.n, 0);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

// Fake GitHub Git Data API: real blob shas, base_tree overlay, a ref that can reject one PATCH with 422.
function fakeGithub() {
  const objs = {}, refs = {}, writes = [], g = { objs, refs, writes, reject: 0 };
  const sha = s => createHash('sha1').update(`blob ${Buffer.byteLength(s)}\0${s}`).digest('hex');
  let n = 0;
  g.fetchImpl = async (url, opts) => {
    const u = new URL(url), p = u.pathname.replace('/repos/o/data', ''), data = opts.body && JSON.parse(opts.body);
    const ok = x => ({ ok: true, status: 200, json: async () => x });
    if (opts.method !== 'GET') writes.push({ method: opts.method, path: p, data });
    if (opts.method === 'GET' && p.startsWith('/git/ref/heads/')) { const r = refs[p.slice('/git/ref/heads/'.length)]; return r ? ok({ object: { sha: r } }) : { ok: false, status: 404 }; }
    if (opts.method === 'GET') return ok(objs[p.split('/').pop()]);
    if (p === '/git/blobs') { const s = sha(data.content); objs[s] = { content: Buffer.from(data.content).toString('base64') }; return ok({ sha: s }); }
    if (p === '/git/trees') {
      const m = new Map((data.base_tree ? objs[data.base_tree].tree : []).map(e => [e.path, e]));
      for (const e of data.tree) m.set(e.path, e);
      const s = `t${++n}`; objs[s] = { tree: [...m.values()] }; return ok({ sha: s });
    }
    if (p === '/git/commits') { const s = `c${++n}`; objs[s] = { tree: { sha: data.tree }, parents: data.parents }; return ok({ sha: s }); }
    if (opts.method === 'PATCH') {
      if (g.reject) { g.reject--; return { ok: false, status: 422 }; }
      refs[p.slice('/git/refs/heads/'.length)] = data.sha; return ok({});
    }
    if (p === '/git/refs') { refs[data.ref.slice('refs/heads/'.length)] = data.sha; return ok({}); }
    throw new Error(`unexpected ${opts.method} ${p}`);
  };
  return g;
}

test('research writer: creates the branch, then parented commits without force; unchanged → no commit; 422 → retry', async () => {
  const g = fakeGithub(), opts = { token: 'x', repo: 'o/data', branch: 'ruby-research', fetchImpl: g.fetchImpl };
  g.refs['stocks-state'] = 'live';
  const st = fixture();
  const a = await exportResearch(st, opts);
  assert.ok(a.sha && a.files > 10);
  assert.equal(g.refs['ruby-research'], a.sha);
  assert.deepEqual(g.objs[a.sha].parents, []);
  assert.ok(g.writes.some(w => w.method === 'POST' && w.path === '/git/refs' && w.data.ref === 'refs/heads/ruby-research'));

  const before = g.writes.length;
  const same = await exportResearch(st, opts);
  assert.equal(same.files, 0);
  assert.equal(same.sha, a.sha);
  assert.equal(g.writes.length, before); // nothing uploaded, no commit

  const st2 = fixture(); st2.lastCycle.t = D2 + 9000; st2.trades = [];
  g.reject = 1; // another exporter moved the ref first: the PATCH is rejected once, then rebuilt and retried
  const b = await exportResearch(st2, opts);
  assert.equal(g.refs['ruby-research'], b.sha);
  assert.deepEqual(g.objs[b.sha].parents, [a.sha]);
  const patches = g.writes.filter(w => w.method === 'PATCH');
  assert.equal(patches.length, 2);
  assert.ok(patches.every(w => w.data.force === false && w.path === '/git/refs/heads/ruby-research'));
  const blobs = g.writes.slice(before).filter(w => w.path === '/git/blobs').map(w => w.data.content);
  assert.ok(!blobs.includes(JSON.stringify([st.trades[0]], null, 1) + '\n')); // unchanged files are never re-uploaded
  // the earlier day's trade survives in the tree although the new state no longer has it
  const tree = g.objs[g.objs[b.sha].tree.sha].tree, entry = tree.find(e => e.path === `${day1}/pmr_trades.json`);
  assert.equal(JSON.parse(Buffer.from(g.objs[entry.sha].content, 'base64').toString()).length, 1);

  assert.equal(g.refs['stocks-state'], 'live');
  assert.ok(g.writes.every(w => !w.path.includes('stocks-state') && !String(w.data?.ref ?? '').includes('stocks-state')));
  g.reject = 5;
  await assert.rejects(exportResearch({ ...st2, lastCycle: { t: D2 + 99_000 } }, opts), /422/);
  await assert.rejects(exportResearch(st, { ...opts, branch: 'stocks-state' }), /live state branch/);
});

test('research writer: refuses stocks-state and the configured live branch before any request (F1)', async () => {
  let calls = 0;
  const fetchImpl = async () => { calls++; throw new Error('no request expected'); };
  await assert.rejects(exportResearch(fixture(), { token: 'x', repo: 'o/data', branch: 'stocks-state', liveBranch: 'custom', fetchImpl }), /live state branch/);
  await assert.rejects(exportResearch(fixture(), { token: 'x', repo: 'o/data', branch: 'custom', liveBranch: 'custom', fetchImpl }), /live state branch/);
  assert.equal(calls, 0);
});

test('research CLI: a failure prints a fixed line, never error text quoting the state (F2)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'research-cli-'));
  try {
    await writeFile(join(dir, 'state.json'), '{"acct": SECRET_BAL_1234}');
    const r = spawnSync(process.execPath, [fileURLToPath(new URL('../bot/research.mjs', import.meta.url))],
      { env: { ...process.env, STATE_IN: join(dir, 'state.json'), RESEARCH_OUT: join(dir, 'out') }, encoding: 'utf8' });
    assert.equal(r.status, 1);
    assert.ok(!(r.stdout + r.stderr).includes('SECRET_BAL'), 'private text leaked');
    assert.equal(r.stderr.trim(), 'research: failed (SyntaxError)');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('research export: an older state never regresses a newer export (F3)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'research-'));
  try {
    const old = fixture(), st2 = fixture();
    st2.setups.find(s => s.id === 'pmr|AMDUSDT|7|8').eval = { outcome: 'sl', r: -1 };
    st2.lastCycle.t = D2 + 9000;
    await exportLocal(st2, dir, { now: 2 });
    await exportLocal(old, dir, { now: 3 }); // read before st2 was exported, written after it
    const rd = async p => JSON.parse(await readFile(join(dir, p), 'utf8'));
    assert.equal((await rd('snapshots/2026-12-19/stock-desk-state.json')).lastCycle.t, D2 + 9000);
    assert.equal((await rd('latest.json')).source.stateAt, D2 + 9000);
    assert.equal((await rd(`${day2}/signals.json`)).find(s => s.id === 'pmr|AMDUSDT|7|8').eval.outcome, 'sl');
    assert.equal((await rd(`${day2}/missed.json`)).find(m => m.key === 'setup|pmr|AMDUSDT|7|8').outcome, 'sl');
    assert.equal((await rd(`${day2}/manifest.json`)).runs.length, 1);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('research writer: a 422 retry re-reads the live state (F3)', async () => {
  const g = fakeGithub(), opts = { token: 'x', repo: 'o/data', branch: 'ruby-research', fetchImpl: g.fetchImpl };
  const st3 = fixture(); st3.lastCycle.t = D2 + 20_000;
  let reloads = 0;
  await exportResearch(fixture(), opts);
  const st2 = fixture(); st2.lastCycle.t = D2 + 9000;
  g.reject = 1; // a concurrent run moved the ref: the retry must export the state as it is now, not st2
  await exportResearch(st2, { ...opts, reload: async () => (reloads++, { state: st3, ref: 'c3' }) });
  assert.equal(reloads, 1);
  const tree = g.objs[g.objs[g.refs['ruby-research']].tree.sha].tree, blob = p => JSON.parse(Buffer.from(g.objs[tree.find(e => e.path === p).sha].content, 'base64').toString());
  assert.equal(blob('snapshots/2026-12-19/stock-desk-state.json').lastCycle.t, D2 + 20_000);
  assert.equal(blob('latest.json').source.sourceRef, 'c3');
});

test('research export: an SMC entry that evicted its own candidate resolves the earlier missed row (F4)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'research-'));
  try {
    const cand = { id: 'smc|AMDUSDT|S|9|10', key: 'smc|AMDUSDT|S|9|10', source: 'smc', symbol: 'AMDUSDT', direction: -1, entry: 9, stop: 10, target: 7, seenAt: D1, skip: 'NO_ROOM', eval: { outcome: 'tp', r: 2 } };
    await exportLocal({ setups: [cand], lastCycle: { t: D1 + 1 } }, dir, { now: 1 });
    const rd = async p => JSON.parse(await readFile(join(dir, p), 'utf8'));
    assert.deepEqual((await rd(`${day1}/missed.json`)).map(m => m.key), ['setup|smc|AMDUSDT|S|9|10']);
    const entry = { id: 'smc|AMDUSDT|7', key: cand.key, source: 'smc', symbol: 'AMDUSDT', direction: -1, entry: 9, stop: 10, target: 7, seenAt: D2, ref: { kind: 'trade', id: 'smc|AMDUSDT|7' } };
    await exportLocal({ setups: [entry], lastCycle: { t: D2 + 1 } }, dir, { now: 2 }); // candidate capped away, day1 has no current rows
    assert.deepEqual(await rd(`${day1}/missed.json`), []);
    assert.equal((await rd(`${day1}/signals.json`)).length, 1);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('research export: account snapshots keyed by state, not cycle time (F5)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'research-'));
  try {
    const a = fixture(), b = fixture();
    b.acct.balance = 999; // same lastCycle.t, different state
    await exportLocal(a, dir, { now: 1 });
    await exportLocal(b, dir, { now: 2 });
    assert.equal((await exportLocal(b, dir, { now: 3 })).files, 0); // same state again: nothing changes
    const acc = JSON.parse(await readFile(join(dir, `${day2}/accounts.json`), 'utf8'));
    assert.deepEqual(acc.map(r => [r.at, r.pmr.cash, r.stateBlobSha]).sort((x, y) => x[1] - y[1]),
      [[D2 + 5000, 999, gitBlobSha(JSON.stringify(b))], [D2 + 5000, 1005, gitBlobSha(JSON.stringify(a))]]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
