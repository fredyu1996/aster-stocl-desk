# Fred's Past setups + miss report (phase 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fred can save a hand-drawn Entry / SL / Target as a Past setup (never counted in his record), and the desk replays the PMR and SMC Traders at that entry minute and stores why each did not enter.

**Architecture:** Pure state functions in `core/fred.mjs` (save / delete / walk); a new `core/miss.mjs` with pure replay functions plus one async fetch-and-compute helper whose result is applied synchronously on the fresh state copy by the two cycle drivers (`bot/run.mjs`, `ui/app.mjs`). UI: a button on the Picks wall, Past charts + reasons on the review wall, a table + tally in Digest (5).

**Tech Stack:** Node 22+ ESM, `node --test`, three.js canvas walls, no dependencies.

**Spec:** `docs/superpowers/specs/2026-11-30-fred-past-setups-design.md` (phase 1 only).

## Global Constraints

- Paper and record only: never place orders, never change either trader's state, presets, gates or sizing.
- `vendor/smc-core.js` is never edited; the replay uses a **fresh** `makeCore` instance, never `smcCore()`'s cached live core.
- No look-ahead: the replay sees only 1m bars with close time `t <= T` (T = entry minute's open time).
- A Past setup never enters `state.fred.plans`, never counts in `fredSummary`.
- At most one Past setup analysed per cycle; replay failures are stored, never thrown into the cycle.
- New UI text in colloquial Cantonese (Traditional); trading terms stay English. Labels live in `ui/zh.mjs`.
- No new dependencies, no build step. Tests offline.
- Work on branch `fred-past-setups`; PR to `main`, merge only when Fred says "merge". Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. Saving a Past setup right after drawing (marks not yet flushed to the data repo) must still find all three marks — Task 5 flushes before saving.
2. A Coming plan already `filled` from the same marks must be cancelled (`reason: 'past'`), not left counting — Task 1 test.
3. A Past setup older than the live 100 h window still gets bars (own fetch) — Task 3 test with a fake `get`.
4. Aster 429 / network failure during analysis → `miss.error` + retry after 30 min, cycle result unchanged — Task 3 test.
5. Old saved states without `fred.past` must load — Task 1 test.

---

### Task 1: Past setups in state (`core/fred.mjs`)

**Files:**
- Modify: `core/fred.mjs` (export `walk` as `walkPlan`; add `savePast`, `deletePast`, `PAST_MAX`)
- Modify: `core/desk.mjs` (state schema + `normalize`: `fred: { plans: [], past: [] }`)
- Test: `test/fred.test.mjs`

**Interfaces:**
- Produces: `PAST_MAX = 100`; `savePast(state, symbol, now) -> setup | null`; `deletePast(state, id) -> boolean`; `walkPlan(p, bars, cfg, now)` (the existing `walk`, unchanged behaviour, exported).
- Setup shape: `{ id: 'past-<en.id>', kind: 'past', symbol, direction, entry, stop, target, t1, tf, rr, netRR, riskUnit, savedAt }` (direction / rr / netRR / riskUnit computed exactly as `planOf` does; `t1`, `tf` from the `en` mark).

- [ ] **Step 1: Write failing tests** in `test/fred.test.mjs`:
  - `'savePast snapshots en / sl / tp, removes the three marks, keeps other marks'`: state from `marks()` → `savePast(s, 'NVDAUSDT', AT + MIN)` returns setup with `id 'past-e1'`, `direction 1`, `entry 100`, `stop 99`, `target 102`, `t1 T0`, `tf '1h'`, `rr 2`; `s.fred.past.length === 1`; `s.marks.NVDAUSDT` has only the `ob` mark.
  - `'savePast cancels the Coming plan from the same marks even when filled'`: `step()` to a filled plan (path `[[100.5,101],[99.9,100.4]]`), then `savePast` → that plan `status 'cancelled'`, `reason 'past'`; `fredSummary(s.fred.plans)` → `closed 0, open 0, pending 0`.
  - `'savePast returns null without all three marks or with SL on the wrong side'`: missing `sl` → null; `sl 101` (same side as tp) → null; marks unchanged in both.
  - `'deletePast removes one setup by id'`: true then false on second call.
  - `'trackFred never walks Past setups'`: after `savePast`, `step()` with a path touching 100 → `s.fred.plans` has no new plan, `s.fred.past[0]` has no `status`.
  - `'old state without fred.past normalizes'`: `normalize({ ...freshState(), fred: { plans: [] } }).fred.past` deep-equals `[]`.
- [ ] **Step 2: Run** `node --test test/fred.test.mjs` — expect the new tests to FAIL (`savePast is not a function`).
- [ ] **Step 3: Implement** in `core/fred.mjs`: `savePast` uses the existing `latest()` per type and `planOf` validation (reuse, do not duplicate the side / SL check); cancels any `state.fred.plans` entry whose `id === \`${en.id}-${sl.id}-${tp.id}\`` and status is not `cancelled`; filters `state.marks[symbol]` to drop those three mark ids; pushes, then keeps the last `PAST_MAX`. `deletePast` filters by id. In `core/desk.mjs` add `past: []` to the fresh state and make `normalize` fill `fred.past` when missing.
- [ ] **Step 4: Run** `npm test` — all green.
- [ ] **Step 5: Commit** `git commit -m "Fred Past setups: save / delete, cancel the Coming plan, never walked"`.

### Task 2: Replay functions (`core/miss.mjs`, pure)

**Files:**
- Create: `core/miss.mjs`
- Test: `test/miss.test.mjs`

**Interfaces:**
- Consumes: `walkPlan` (Task 1), `Scanner` (core/pmr.mjs), `preTrade`, `economics` (core/reviewer.mjs), `framesFrom1m`, `runStep`, `withTradeVolume`, `M5`, `SMC_CFG`, `SMC_ADJ` (core/smc.mjs), `specOf` (core/aster.mjs).
- Produces:
  - `entryMinute(setup, bars1m) -> { T, approx }` — first 1m bar (close time `t`) with `t - MIN >= setup.t1`, `t - MIN < setup.t1 + tfMs(setup.tf)` and `l <= entry <= h`; `T = t - MIN`. None → `{ T: setup.t1, approx: true }`. `tfMs`: `'1m' 5m 15m 1h 4h 1d` → ms.
  - `hindsight(setup, bars1m, T, cfg) -> { result: 'target'|'stop'|'open', r, exitAt }` — a temp plan `{ ...setup, status: 'pending', activeAfter: T, checkedTo: 0 }` walked with `walkPlan` over bars with `t <= T + 7 d`; `won → 'target'`, `lost → 'stop'`, else `'open'` with `r: null`.
  - `pmrMiss(setup, bars1m, T, ctx) -> { stage, reason, at, side, events, gate, verdict }`; `ctx = { cfg, equity, active, spec }`.
  - `smcMiss(setup, smcBars1m, T, { h, cfg }) -> { took, skip, side, verdict }` — `h` is a fresh, prepped core handle.
  - `liveCheck(state, setup, T) -> { pmr: string, smc: string }`.
  - `PMR_VERDICT` table (below), exported for the UI.

PMR verdict, from the fresh `new Scanner(symbol, bars.filter(b => b.t <= T), { tickSize: spec.tickSize, params: cfg.pmr })` summary at T (`at` = time of the last scanner event, `events` = last 5 `{ t, title, text, reason }`):

| Condition (first match) | verdict |
|---|---|
| no event in the 24 h before T, or status `WAIT` / `PATTERN_CONFIRMED` | `NO_1H_BREAKOUT` |
| `anchor.direction !== setup.direction` | `OPPOSITE_SIDE` |
| `WAIT_POI` | `WAIT_POI` |
| `SKIPPED` + `NO_FRESH_CAUSAL_POI` | `NO_POI` |
| `WAIT_RETEST` | `WAIT_RETEST` |
| `EXPIRED` + `EXPIRED_NO_TOUCH` | `RETEST_TIMEOUT` |
| `POI_TOUCHED` | `WAIT_MSS` |
| `EXPIRED` + `NO_LTF_CONFIRMATION` | `MSS_TIMEOUT` |
| `EXPIRED` + `NO_ASSOCIATED_FVG` | `NO_FVG` |
| `LTF_CONFIRMED` | `WAIT_ENTRY` |
| `EXPIRED` + `ENTRY_WINDOW_PASSED` | `WINDOW_PASSED` |
| `CANCELLED` (any reason) | `SETUP_CANCELLED` |
| `SKIPPED` + `INVALID_PERPETUAL_PLAN` | `INVALID_PLAN` |
| `QUALIFIED` | `preTrade(plan, { cfg, equity, openNotional: 0, openCount: 0, holding: false, spec, book: null, funding: null, active }, { bypass: cfg.collect?.pmr ? ['rules', 'netrr'] : [] })` → ok ? `WOULD_ENTER` : `REVIEWER_<first token of reason, e.g. NET_RR / RULE / SIZE_BELOW_EXCHANGE_MINIMUM>`; `gate` = the preTrade result |
| otherwise | the status code |

`side`: `'none'` without anchor, else `'same'` / `'opposite'`.

SMC: frames from `smcBars` (`t <= T`), `runStep(h, D, s, { coins: [symbol] })` for each 5m step `s` from `T - 2 h` to the last 5m boundary `<= T`; read the last step's `scan.cands.find(c => c.s === symbol)`: `took` → `WOULD_ENTER`; `skip` → normalised exactly like `smcRun` in bot/backtest.mjs (numbers → `#`, text before `:`, ≤ 60 chars); none → `NO_CANDIDATE`.

`liveCheck`: within ±2 h of T for the symbol — PMR: a `state.trades` entry → `'entered'`, else a `state.decisions` entry → `'declined: <reason>'`, else `'none recorded'`; SMC the same from `state.smc.trades` / `state.smc.decisions`.

- [ ] **Step 1: Write failing tests** in `test/miss.test.mjs` (synthetic 1m bars like `test/desk.test.mjs`):
  - `'entryMinute: first 1m bar inside the 1h bar that touches the entry'` and `'… approx when none touches'`.
  - `'hindsight: stop beats target in one bar; target never on the fill bar; open after 7 days'`.
  - `'pmrMiss: no look-ahead'`: same report for bars cut at T and bars running 2 days past T.
  - `'pmrMiss: flat series → NO_1H_BREAKOUT'`.
  - `'pmrMiss: verdict table'`: call the exported mapping helper `pmrVerdict(summary, events, setup, T)` on hand-built summaries for each row (one assertion per row).
  - `'smcMiss uses its own core: the live handle keeps its positions'`: two `makeCore` instances, prep both, run `smcMiss` with the second; first's `positions()` unchanged; result has `verdict` string.
  - `'liveCheck reads decisions / trades within ±2 h only'`.
- [ ] **Step 2: Run** `node --test test/miss.test.mjs` — FAIL (module not found).
- [ ] **Step 3: Implement** `core/miss.mjs` with the interfaces above (`pmrVerdict` exported separately so the table is testable).
- [ ] **Step 4: Run** `npm test` — all green.
- [ ] **Step 5: Commit** `git commit -m "Miss report: replay PMR and SMC at Fred's entry minute"`.

### Task 3: Fetch, analyse, apply (`core/miss.mjs`, async helper)

**Files:**
- Modify: `core/miss.mjs`
- Test: `test/miss.test.mjs`

**Interfaces:**
- Consumes: Task 2 functions, `fetchBars` (core/aster.mjs), `makeCore`, `smcSource` (core/smc.mjs).
- Produces:
  - `pickPast(state, now) -> setup | null` — oldest `state.fred.past` entry with no `miss`, or with `miss.error` and `now - miss.at >= 30 min`.
  - `analyzePast(state, setup, { now, get, exInfo }) -> Promise<report>` — never rejects. Report = `{ at: now, T, approx, pmr, smc, live, hind, settings: { preset: cfg.pmrPreset, smcRaw: !!cfg.collect?.smc } }` or `{ at: now, error: string }`.
  - `applyMiss(state, id, report) -> boolean` — sets `miss` on the setup with that id if still present.

Fetch (sequential, `get` passed through to `fetchBars`): for `cfg.pmrSource` and, if different, `cfg.smcSource`, and `'trade'` when `smcSource === 'mark'`: `fetchBars(sym, { since: T0 - MIN, minutes: 4 * 1440, now: setup.t1 + tfMs(setup.tf), source, get })` for the replay window and `fetchBars(sym, { since: <last bar t>, minutes: 7 * 1440, now: min(t1 + 7 d, now), source, get })` for the hindsight window (PMR source only). SMC bars: `withTradeVolume(mark, trade)` when `smcSource === 'mark'`. SMC core: `makeCore(await smcSource(), exInfo)`, `h.prep(SMC_CFG, cfg.collect?.smc ? {} : SMC_ADJ, null)`. `ctx.spec` from `exInfo` via `specOf`; `ctx.equity = state.acct.equity`, `ctx.active = state.rules.active`.

- [ ] **Step 1: Write failing tests**:
  - `'pickPast: oldest unanalysed first; failed retried after 30 min only'`.
  - `'analyzePast fetches its own window (older than 100 h) with the given get'`: fake `get` records `startTime` params and returns synthetic klines; setup `t1` = now − 10 days; assert requests start before `t1 - 3 d` and the report has `pmr.verdict`, `smc.verdict`, `hind.result`.
  - `'analyzePast never rejects: a 429 becomes miss.error'`: fake `get` throws `AsterError`-like error → report `{ at, error }`.
  - `'applyMiss sets the report only on an existing setup'`.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test` — green.
- [ ] **Step 5: Commit** `git commit -m "Miss report: fetch its own bars, one setup per call, errors stored"`.

### Task 4: Run it in the cycle drivers

**Files:**
- Modify: `bot/run.mjs` (in `step`, after `withSmc(...)`: `const ps = pickPast(base, now); if (ps) applyMiss(next, ps.id, await analyzePast(base, ps, { now, exInfo: market.info }));`)
- Modify: `ui/app.mjs` (`refresh`: when this browser will trade — local mode, or store mode with `status.takeover || mayTrade(state.lastCycle)` — compute `report` for `pickPast(state)` **before** `update()`, then inside the `update` callback call `applyMiss(next, id, report)` on the fresh copy; local mode applies directly).

- [ ] **Step 1: Verify by a real cycle** (no new unit test: the logic is in Tasks 1–3). Seed a state from `freshState()` with Fred's live SKHY marks saved as a Past setup via `savePast` (scratch script under the job tmp dir), run `STATE_IN=… STATE_OUT=… node bot/run.mjs`, expect `fred.past[0].miss` with `pmr.verdict`, `smc.verdict`, `hind.result` (or a stored `error`), and the `cloud` summary line printed as before.
- [ ] **Step 2: Run** `npm test` — green.
- [ ] **Step 3: Commit** `git commit -m "Cycle drivers: analyse one Past setup per cycle"`.

### Task 5: Picks wall button 「存做 Past setup」

**Files:**
- Modify: `ui/wall.mjs` (button next to 我嘅 Entry in the tool bar, `data-past`; enabled when the active symbol has `en`, `sl`, `tp` marks; calls `api.savePast(active)`)
- Modify: `ui/app.mjs` (`api.savePast = async sym => { await flushMarks(); await mutate(n => savePast(n, sym, Date.now())); }`; toast-like note via `status.note` when it returns null: 「要畫齊 Entry / SL / Target，SL 同 Target 喺 Entry 兩邊」)
- Modify: `ui/zh.mjs` if labels are shared.

- [ ] **Step 1: Playwright check**: serve (`node tools/serve.mjs`), seed local state with Fred's SKHY marks (as in the review-wall check), open the Picks wall on SKHY, click 「存做 Past setup」; expect SKHY's three lines gone from the chart, `fred.past.length === 1` in localStorage, the SKHY Coming plan `cancelled` / `past`, no console errors. Screenshot to the job tmp dir.
- [ ] **Step 2: Commit** `git commit -m "Picks wall: 存做 Past setup"`.

### Task 6: Show it — review wall + Digest

**Files:**
- Modify: `ui/scene.mjs` (`drawReviews`: chart list = open Coming plans, then latest Past setups, then closed; a Past chart title `<SYM> <Long|Short> · Past · 事後 <+x.xxR | 中 stop | 未有結果>`, entry line from `t1`, and two text lines under the chart: `PMR：<zh verdict>`, `SMC：<zh verdict or skip text>`, or 「分析緊…」 / 「分析失敗，30 分鐘後再試」)
- Modify: `ui/app.mjs` (`pastBars` cache: for Past setups on the wall, fetch 1h klines of `cfg.pmrSource` for `[t1 − 48 h, t1 + 24 h]` once per setup id via `asterGet`; pass as `view.pastBars[id]`; Digest Fred block: 「Past setup · agents 點解冇入」 table — 股票, 方向, entry 時間, PMR, SMC, live, 事後, ✕ (`data-past-del` → `mutate(n => deletePast(n, id))`) — and the tally line 「PMR 最常卡：<verdict> n / N · SMC 最常卡：<verdict> n / N」 with 「樣本太細」 when N < 10)
- Modify: `ui/zh.mjs` (`MISS` labels for every `PMR_VERDICT` code plus `WOULD_ENTER` 「會入」, `NO_CANDIDATE` 「冇候選」; `missV(code)` helper)

- [ ] **Step 1: Playwright check** after Task 4/5 state: review wall (V, then close the panel) shows the SKHY Past chart with both reason lines; Digest (5) shows the Past table and tally; ✕ removes the row; no console errors. Screenshots to the job tmp dir.
- [ ] **Step 2: Run** `npm test` — green.
- [ ] **Step 3: Commit** `git commit -m "Review wall and Digest: Past setups and why the agents missed them"`.

### Task 7: Docs, verification, PR

**Files:**
- Modify: `CLAUDE.md` (invariant 14: Past setups never count; new invariant 15: miss report — record only, fresh SMC core, one per cycle, bars `t <= T`, own fetch window, error retry 30 min; code map row for `core/miss.mjs`; Where we left off; test count)

- [ ] **Step 1:** `npm test` — quote the summary line.
- [ ] **Step 2:** One real cycle as in Task 4 on the final branch; quote the `miss` verdicts.
- [ ] **Step 3: Commit, push, open PR** to `main` with the evidence (test line, cycle verdicts, screenshot paths). Do not merge.
