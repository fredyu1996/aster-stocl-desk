// Ruby research channel (spec 2026-12-21 §2): a read-only export of the paper desk for an outside analyst, on its own branch
// of the private data repo with normal history (one parented commit per export, never forced). Record only: reads the
// state, never writes it, never touches the live `stocks-state` ref. Node only (node:crypto, Buffer).
import { createHash } from 'node:crypto';
import { equityOf } from './desk.mjs';
import { pmrId } from './setups.mjs';

export const DATA_FILES = ['pmr_trades.json', 'smc_trades.json', 'decisions.json', 'signals.json', 'missed.json', 'accounts.json'];
export const dayOf = t => new Date(t).toISOString().slice(0, 10);
export const gitBlobSha = s => createHash('sha1').update(`blob ${Buffer.byteLength(s)}\0${s}`).digest('hex');
const sha256 = s => createHash('sha256').update(s).digest('hex');
const pretty = x => JSON.stringify(x, null, 1) + '\n';
const side = d => (d === 1 ? 'L' : d === -1 ? 'S' : null);
const planSetup = (symbol, plan) => (plan?.pattern?.t != null && plan?.poi?.knownAt != null ? pmrId(symbol, plan.pattern.t, plan.poi.knownAt) : null);

// Per file: the row key (upsert) and the time that files the row under a UTC day.
const SPEC = {
  'pmr_trades.json': { key: r => r.id, at: r => r.exitAt },
  'smc_trades.json': { key: r => r.id, at: r => r.exitAt },
  'decisions.json': { key: r => (r.model === 'smc' ? `smc|${r.symbol}|${r.side}|${r.t}|${r.status}` : `pmr|${r.id}|${r.t}|${r.status}`), at: r => r.t },
  'signals.json': { key: r => r.id, at: r => r.seenAt },
  'missed.json': { key: r => r.key, at: r => r.t },
  'accounts.json': { key: r => r.stateBlobSha ?? String(r.at), at: r => r.at },
};

// Missed (README): declined / no-fill decisions, and setups not traded as of this export. `drop` = keys the live state now
// shows as not missed (a setup traded later, a decline Fred overrode to Approved); their old rows are removed.
function missed(state) {
  const rows = [], drop = new Set(), D = state.decisions ?? [];
  for (const d of D) {
    const key = `pmr|${d.id}|${d.t}`;
    if (d.status === 'Declined' || d.status === 'No fill')
      rows.push({ key, kind: 'decision', class: 'missed', model: 'pmr', id: d.id, symbol: d.symbol, side: side(d.plan?.direction), t: d.t, status: d.status, reason: d.reason ?? null, setupId: planSetup(d.symbol, d.plan) });
    else drop.add(key);
  }
  for (const d of state.smc?.decisions ?? []) if (d.status === 'Declined')
    rows.push({ key: `smc|${d.symbol}|${d.side}|${d.t}`, kind: 'decision', class: 'missed', model: 'smc', id: null, symbol: d.symbol, side: d.side ?? null, t: d.t, status: d.status, reason: d.reason ?? null, setupId: null });
  // PMR setup → trade link by pmrId of the plan's pattern / POI (as core/instant.mjs); D is newest first, so the first is the latest.
  const traded = new Set([...(state.trades ?? []), ...(state.positions ?? []), ...(state.orders ?? [])].map(x => planSetup(x.symbol, x.plan)));
  const lastDecision = new Map();
  for (const d of D) { const k = planSetup(d.symbol, d.plan); if (k && !lastDecision.has(k)) lastDecision.set(k, d); }
  const plans = new Map((state.fred?.plans ?? []).map(p => [p.id, p]));
  for (const s of state.setups ?? []) {
    let why = null;
    if (s.source === 'pmr') {
      const d = lastDecision.get(s.id);
      if (!traded.has(s.id) && d?.status !== 'Approved') why = d ? `${d.status} ${d.reason ?? ''}`.trim() : s.proposal ? 'NO_DECISION' : 'NO_PROPOSAL';
    } else if (s.source === 'smc') {
      if (s.ref?.kind !== 'trade' && !s.entered) why = s.skip ?? 'NOT_ENTERED';
    } else if (s.source === 'fred') {
      const p = plans.get(s.ref?.id);
      if (s.ref?.kind === 'past') why = 'PAST_SETUP';
      else if (p?.status === 'cancelled' && p.fillAt == null) why = `CANCELLED ${p.reason ?? ''}`.trim();
    }
    const key = `setup|${s.id}`;
    if (!why) { drop.add(key); continue; }
    // Not graded yet, partial or failed: too early to call it missed (what it would have done is unknown).
    const e = s.eval, pending = !e || !!e.partial || !!e.error;
    rows.push({ key, kind: 'setup', class: pending ? 'pending' : 'missed', model: s.source, id: s.id, symbol: s.symbol, side: side(s.direction), t: s.seenAt, why,
      entry: s.entry ?? null, stop: s.stop ?? null, target: s.target ?? null, outcome: pending ? null : e.outcome ?? null, r: pending ? null : e.r ?? null,
      ref: s.ref ?? null, proposal: s.proposal ?? null, entered: s.entered ?? null, decisionId: s.source === 'pmr' ? lastDecision.get(s.id)?.id ?? null : null });
  }
  return { rows, drop };
}

const stateAtOf = state => state.lastCycle?.t ?? state.cloud?.t ?? Date.now(); // shortcut: a state with neither gets the export time (not idempotent)

// Rows the live state gives per file (unmerged), plus the account snapshot and the keys to drop from missed.json.
export function stateRows(state) {
  const at = stateAtOf(state), smc = state.smc ?? {}, sha = gitBlobSha(JSON.stringify(state));
  const m = missed(state);
  return {
    at, sha, drop: m.drop,
    rows: {
      'pmr_trades.json': state.trades ?? [],
      'smc_trades.json': smc.trades ?? [],
      'decisions.json': [...(state.decisions ?? []).map(d => ({ model: 'pmr', ...d })), ...(smc.decisions ?? []).map(d => ({ model: 'smc', ...d }))],
      'signals.json': state.setups ?? [],
      'missed.json': m.rows,
      'accounts.json': [{ at, stateBlobSha: sha, run: state.cloud?.run ?? null,
        pmr: state.acct ? { equity: equityOf({ positions: [], ...state }), cash: state.acct.balance ?? null, open: (state.positions ?? []).length, pending: (state.orders ?? []).length } : null,
        smc: smc.acct ? { equity: smc.equity ?? null, cash: smc.acct.cash ?? null, open: Object.keys(smc.acct.pos ?? {}).length, pending: 0 } : null }],
    },
  };
}

const CFG_KEYS = ['pmrPreset', 'pmrSource', 'smcSource', 'collect', 'riskPct', 'maxOpen', 'minNetRR', 'fee', 'slip', 'smcScope'];
const span = (list = [], f) => { const ts = list.map(f).filter(Number.isFinite);
  return { n: list.length, oldest: ts.length ? Math.min(...ts) : null, newest: ts.length ? Math.max(...ts) : null }; };
// What the live (capped) state still holds per table: a reader compares `oldest` with the previous export's time to see
// whether a cap cut into a window no export saw.
export function coverage(state) {
  const S = state.setups ?? [], smc = state.smc ?? {}, src = k => S.filter(s => s.source === k);
  return { pmr_trades: span(state.trades, r => r.exitAt), smc_trades: span(smc.trades, r => r.exitAt),
    pmr_decisions: span(state.decisions, r => r.t), smc_decisions: span(smc.decisions, r => r.t),
    setups_pmr: span(src('pmr'), r => r.seenAt), setups_smc: span(src('smc'), r => r.seenAt), setups_fred: span(src('fred'), r => r.seenAt),
    events: span(state.events, r => r.t) };
}

// → Map path → content of every file this state touches: each touched day's six data files (existing rows read through
// `read(path)` → string | null, upserted by key, rows the live state capped away kept), its manifest when a data file
// changed or this run is recorded there, `latest.json` (this run's record), the day's state snapshot and README.md.
// A state already exported (same blob sha as latest.json) adds no run record. Writers skip files whose content is unchanged.
// A state older than the last export (`stale`: a concurrent run exported a newer one first) regresses nothing: it only adds
// rows the branch lacks, and writes no run record, no latest.json and no snapshot over a newer one.
export async function buildExport(state, read, { sourceRef = null, now = Date.now() } = {}) {
  const { at, sha: blobSha, drop, rows } = stateRows(state), files = new Map(), days = new Map();
  const prev = JSON.parse(await read('latest.json') ?? 'null'), stale = prev?.source?.stateAt > at;
  const run = stale || prev?.source?.stateBlobSha === blobSha ? null : {
    exportedAt: now, prevExportedAt: prev?.exportedAt ?? null, prevStateAt: prev?.source?.stateAt ?? null,
    source: { stateBlobSha: blobSha, sourceRef, cloudRun: state.cloud?.run ?? null, cloudT: state.cloud?.t ?? null, stateAt: at },
    cfg: Object.fromEntries(CFG_KEYS.map(k => [k, state.cfg?.[k] ?? null])), coverage: coverage(state) };
  const touch = d => days.get(d) ?? days.set(d, Object.fromEntries(DATA_FILES.map(x => [x, []]))).get(d);
  for (const [f, list] of Object.entries(rows))
    for (const r of list) {
      const t = SPEC[f].at(r);
      if (Number.isFinite(t)) touch(dayOf(t))[f].push(r);
    }
  // An SMC entry (new since the last export) whose own candidate the capped log evicted: drop the candidate's missed row in
  // its day file. shortcut: looks back 7 days from the entry only, widen if candidates outlive that in the log.
  const ids = new Set((state.setups ?? []).map(s => s.id)), since = prev?.source?.stateAt ?? -Infinity;
  for (const s of state.setups ?? []) if (s.source === 'smc' && s.ref?.kind === 'trade' && s.key && !ids.has(s.key) && s.seenAt > since)
    for (let k = 0; k < 7; k++) {
      const d = dayOf(s.seenAt - k * 86_400_000);
      if (JSON.parse(await read(`days/${d}/missed.json`) ?? '[]').some(r => r.key === `setup|${s.key}`)) { drop.add(`setup|${s.key}`); touch(d); break; }
    }
  for (const [d, byFile] of [...days].sort()) {
    const dir = `days/${d}`, counts = {}, sums = {}, here = run && d === dayOf(at);
    let changed = here;
    for (const f of DATA_FILES) {
      const { key, at: t } = SPEC[f], old = await read(`${dir}/${f}`);
      const m = new Map((old ? JSON.parse(old) : []).map(r => [key(r), r]));
      if (f === 'missed.json' && !stale) for (const k of drop) m.delete(k);
      for (const r of byFile[f]) if (!stale || !m.has(key(r))) m.set(key(r), r);
      const out = [...m.entries()].sort(([ka, a], [kb, b]) => t(a) - t(b) || (ka < kb ? -1 : ka > kb ? 1 : 0)).map(([, r]) => r);
      const content = pretty(out);
      files.set(`${dir}/${f}`, content);
      changed ||= content !== old;
      counts[f] = out.length; sums[f] = sha256(content);
    }
    if (!changed) continue;
    const runs = JSON.parse(await read(`${dir}/manifest.json`) ?? '{}').runs ?? [];
    if (here) runs.push(run);
    files.set(`${dir}/manifest.json`, pretty({ day: d, updatedBy: blobSha, counts, sha256: sums, runs }));
  }
  if (run) files.set('latest.json', pretty(run));
  // source_sha (added last, nothing else altered) = blob sha of the live state, reported by R74 bridge.py as evidence.
  const snap = `snapshots/${dayOf(at)}/stock-desk-state.json`, old = stale && JSON.parse(await read(snap) ?? 'null');
  if (!(old && stateAtOf(old) > at)) files.set(snap, JSON.stringify({ ...state, source_sha: blobSha }));
  files.set('README.md', README);
  return files;
}

// Git Data API writer for the research branch: blobs (changed files only) → tree on base_tree → commit with the previous head
// as parent → PATCH ref with force: false (created when the ref 404s). A rejected update (422: another export moved the ref)
// re-reads the head and the live state (`reload` → { state, ref }) and rebuilds, ≤ `tries` times. Never writes `stocks-state`
// or `liveBranch`.
export async function exportResearch(state, { token, repo, branch = 'ruby-research', liveBranch = 'stocks-state', sourceRef = null, tries = 3, now = Date.now(),
  message = 'research export', fetchImpl = globalThis.fetch, reload = null } = {}) {
  if (!branch || branch === 'stocks-state' || branch === liveBranch) throw new Error('research branch must not be the live state branch');
  const api = async (method, url, body) => {
    const res = await fetchImpl(`https://api.github.com/repos/${repo}${url}`, {
      method, body: body && JSON.stringify(body), signal: AbortSignal.timeout(30_000), cache: 'no-store',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28',
        ...(body ? { 'Content-Type': 'application/json' } : {}) },
    });
    if (res.status === 404 && method === 'GET') return null;
    if (!res.ok) throw Object.assign(new Error(`GitHub ${method} ${url.split('?')[0]} → HTTP ${res.status}`), { status: res.status });
    return res.status === 204 ? {} : res.json();
  };
  for (let i = 1; ; i++) {
    if (i > 1 && reload) { ({ state, ref: sourceRef } = await reload()); if (!state) throw new Error('no state on the data branch'); }
    const head = (await api('GET', `/git/ref/heads/${branch}`))?.object.sha ?? null;
    const baseTree = head ? (await api('GET', `/git/commits/${head}`)).tree.sha : null;
    const tree = new Map(baseTree ? (await api('GET', `/git/trees/${baseTree}?recursive=1`)).tree.filter(e => e.type !== 'tree').map(e => [e.path, e.sha]) : []);
    const read = async p => (tree.has(p) ? Buffer.from((await api('GET', `/git/blobs/${tree.get(p)}`)).content, 'base64').toString('utf8') : null);
    const changed = [...await buildExport(state, read, { sourceRef, now })].filter(([p, c]) => tree.get(p) !== gitBlobSha(c));
    if (!changed.length) return { sha: head, files: 0 };
    const entries = [];
    for (const [path, content] of changed)
      entries.push({ path, mode: '100644', type: 'blob', sha: (await api('POST', '/git/blobs', { content, encoding: 'utf-8' })).sha });
    const t = await api('POST', '/git/trees', { ...(baseTree ? { base_tree: baseTree } : {}), tree: entries });
    const c = await api('POST', '/git/commits', { message, tree: t.sha, parents: head ? [head] : [] });
    try {
      if (head) await api('PATCH', `/git/refs/heads/${branch}`, { sha: c.sha, force: false });
      else await api('POST', '/git/refs', { ref: `refs/heads/${branch}`, sha: c.sha });
      return { sha: c.sha, files: changed.length };
    } catch (e) { if (e.status !== 422 || i >= tries) throw e; }
  }
}

export const README = `# Aster Stock Desk — research export (read only)

Paper trading only. Written by \`bot/research.mjs\` (workflow \`research-export.yml\`, every 6 h) from the desk's live state
(branch \`stocks-state\`, read only). One commit per export on this branch; history is never rewritten.
All times are UTC epoch milliseconds; days are UTC.

## Layout

- \`days/YYYY-MM-DD/<file>.json\` — JSON arrays, sorted by their time field, then key. Each export reads the day's file,
  upserts rows by key (the latest copy of a row wins) and keeps every row the live state has since capped away.
- \`snapshots/YYYY-MM-DD/stock-desk-state.json\` — the last desk state exported that day: the full state as stored, plus one
  added top-level field \`source_sha\` (git blob sha of the live state on \`stocks-state\`; R74 \`bridge.py\` reports it).
  Earlier versions of the day are in git history.
- \`latest.json\` — the last export's run record (see \`manifest.json\` \`runs\`).
- An export whose state is older than \`latest.json\`'s (a concurrent run exported a newer one first) only adds rows missing
  here; it replaces no row, snapshot or \`latest.json\` and records no run.

## Caps of the live state (rows past a cap are dropped there, but stay here once exported)

- PMR decisions 200 (newest kept), SMC decisions 100, SMC closed trades 300, events 300 (events are not exported).
- Setups per source: pmr 150, smc 150, fred 100 (that source's oldest \`seenAt\` goes first).
- Fred's plans 200, Past setups 100. PMR closed trades are not capped.
- A gap is possible when a run's \`coverage.<table>.oldest\` is later than its \`prevExportedAt\`: rows between the two were
  capped away before any export saw them.

## Files

| File | Day by | Key | Rows |
| --- | --- | --- | --- |
| \`pmr_trades.json\` | \`exitAt\` | \`id\` | PMR Trader closed trades, as in the state (\`id, symbol, direction, entry, stop, target, qty, riskUSDT, netRR, plan, entryAt, exit, exitAt, reason, pnl, fees, r, ...\`, plus \`paperEvidence\`, \`exitEvidence\`, \`paperExits\` when recorded). \`id\` = the proposal / decision id. |
| \`smc_trades.json\` | \`exitAt\` | \`id\` | SMC Trader closed trades, as in the state (\`id = smc|SYMBOL|entryAt\` = its entry setup's id; \`paperExits = [[t, price, why, qty], ...]\` = every exit leg, incl. partial take-profits, when recorded). |
| \`decisions.json\` | \`t\` | PMR \`pmr|id|t|status\`, SMC \`smc|symbol|side|t|status\` | Both traders' decisions as in the state, plus \`model\` = \`pmr\` / \`smc\`. PMR \`status\`: \`Approved\`, \`Declined\`, \`No fill\` (approved limit cancelled unfilled); a decline Fred overrode turns \`Approved\` (\`reason: FRED_OVERRIDE\`), so both rows can appear. SMC \`status\`: \`Entered\`, \`Declined\`. |
| \`signals.json\` | \`seenAt\` | \`id\` | The setup log (\`state.setups\`) as in the state: \`source\` pmr / smc / fred, symbol, direction, zone, entry, stop, target, seenAt, \`ref\`, \`proposal\`, \`entered\`, \`skip\`, \`eval\` (graded later; the latest copy wins), levels. |
| \`missed.json\` | \`t\` | \`key\` | Derived, see below. |
| \`accounts.json\` | \`at\` | \`stateBlobSha\` | One snapshot per exported state: \`{ at, stateBlobSha, run, pmr: { equity, cash, open, pending }, smc: { equity, cash, open, pending } }\`. \`at\` = the state's last cycle time; PMR equity = cash + open P&L at the last mark − funding; the SMC Trader enters at market, so its \`pending\` is always 0. |
| \`manifest.json\` | — | — | Rewritten when a data file of the day changed: \`{ day, updatedBy (stateBlobSha of the export that wrote it), counts, sha256 }\` per data file, and \`runs\` = the run records of the exports whose state time falls on this day. Run record: \`{ exportedAt, prevExportedAt, prevStateAt, source: { stateBlobSha, sourceRef (stocks-state commit; null in local runs), cloudRun, cloudT, stateAt }, cfg: { pmrPreset, pmrSource, smcSource, collect, riskPct, maxOpen, minNetRR, fee, slip, smcScope }, coverage: { pmr_trades, smc_trades, pmr_decisions, smc_decisions, setups_pmr, setups_smc, setups_fred, events: { n, oldest, newest } } }\` (coverage = what the live state still held). A state already exported adds no run. |

## Joins

setup (\`signals.json\` \`id\`) → PMR: \`pmr|SYMBOL|pattern.t|poi.knownAt\`, matched by a decision's / trade's \`plan.pattern.t\` and
\`plan.poi.knownAt\`; decision \`id\` = trade \`id\`. SMC: entry setup \`id\` = trade \`id\` (\`ref.id\`); a candidate's \`entered\` = that
trade id. Fred: \`ref\` = \`{ kind: plan | past, id }\`.

## missed.json

One row per missed opportunity, \`{ key, kind, class, model, id, symbol, side (L / S), t, ... }\`. \`class\` = \`missed\`, or
\`pending\` for a setup whose evaluation is missing, partial or failed (not judged yet; it can turn \`missed\` later).

- \`kind: 'decision'\` (always \`missed\`) — a PMR decision with status \`Declined\` (\`reason\` = the gate, e.g. NET_RR, a marks
  veto, FRED_REJECT) or \`No fill\` (\`reason\` = ENTRY_WINDOW_PASSED or the scanner's cancel reason), or an SMC decision
  \`Declined\` (TRADING_OFF / MARK...). Key PMR \`pmr|id|t\`, SMC \`smc|symbol|side|t\`; \`status\`, \`reason\`, \`setupId\` (PMR setup
  id of its plan). A PMR decline later overridden to Approved is removed.
- \`kind: 'setup'\` — a setup never traded as of the export, key \`setup|<setup id>\`, \`t = seenAt\`, \`why\`, entry, stop, target,
  \`outcome\` / \`r\` from its final evaluation (what it would have done; null while pending), and the join ids as in the
  setup log: \`ref\`, \`proposal\`, \`entered\`, \`decisionId\` (PMR: the latest decision on its plan):
  - PMR: no trade, position or order has a plan with this setup's pattern / POI, and its latest decision is not Approved.
    \`why\` = that decision (\`Declined <reason>\`, \`No fill <reason>\`), \`NO_DECISION\` (a proposal never decided), or
    \`NO_PROPOSAL\` (the POI never produced an entry signal).
  - SMC: an in-zone candidate never entered (\`why\` = its skip reason, else NOT_ENTERED). Most SMC skips live here:
    \`smc.decisions\` (so the SMC decision rows) hold only entries and TRADING_OFF / MARK vetoes.
  - Fred: a Past setup (\`PAST_SETUP\`, saved in hindsight) or a Coming plan cancelled without a fill (\`CANCELLED <reason>\`).
  A setup traded after an export has its row removed by the next export (an SMC candidate the live log capped away is
  found through its entry setup's \`key\`, up to 7 days before the entry).
`;
