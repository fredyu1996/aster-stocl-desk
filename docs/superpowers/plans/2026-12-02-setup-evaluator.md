# Setup log + nightly evaluator + history viewer — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development. Steps use checkbox (`- [ ]`) syntax.

**Goal:** record every setup (PMR at POI, SMC, Fred), make the Reviewer evaluation-only, evaluate setups nightly with diagnoses and lessons, and browse past trades on the review wall.

**Spec:** `docs/superpowers/specs/2026-12-02-setup-evaluator-design.md`

## Global Constraints

- Record / evaluate only: no change to how PMR / SMC find or size trades, apart from removing the Reviewer's rule / R:R blocks (permanent collection mode). Hard limits stay (trading off, already in symbol, max open, exchange minimum, spread, Fred's marks veto, Fred's reject).
- `vendor/smc-core.js` untouched; no new dependencies; tests offline (fake `get`).
- Setup records use only data known at the cycle that records them.
- State writes from the nightly job go through `core/github.mjs` `update` (retry on conflict). Never print tokens.
- New UI text colloquial Cantonese (Traditional), trading terms English; `esc` on data-derived strings.
- Branch `reviewer-evaluator`; commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`; PR to main; Fred said merge directly after review.

## Review Focus

1. The same PMR POI seen every cycle must create one setup (stable key: symbol + anchor.t + poi.knownAt).
2. Old states without `setups` / `lessons` load.
3. Nightly job and cloud cycle writing at once → `update` retry keeps both.
4. Evaluator on a symbol that left the watch list still fetches its bars.
5. State size: cap setups (400) and keep lessons compact.

---

### Task 1: Setup log (core/setups.mjs + cycle)

**Files:** Create `core/setups.mjs`; modify `core/desk.mjs` (state schema, normalize, call after the traders), `core/smc.mjs` (only if needed to expose SMC entries / candidate levels without touching vendor); tests `test/setups.test.mjs`.
**Produces:** `recordSetups(state, { scanMap | scanners, now })` appending `{ id, source: 'pmr'|'smc'|'fred', symbol, direction, zone: { type, lo, hi, tf }, entry, stop, target, fibRet?, seenAt, proposal?, ref? }` with stable ids (PMR `pmr|sym|anchor.t|poi.knownAt`; SMC `smc|sym|entryAt` or candidate key; Fred = plan / past id); links a later PMR proposal to its setup; cap 400. PMR levels: entry = POI mid, stop = far edge ∓ one tick, target = `anchor.target`. Investigate what the SMC sandbox exposes (read `makeCore` / `h`); record SMC entries for sure, skipped candidates only if levels are available without editing vendor — document the result in the code and the report.
- [ ] TDD: one setup per POI across cycles; levels long / short; proposal linked; Fred plans / past mirrored; cap; old state normalizes. Commit.

### Task 2: Reviewer evaluation-only

**Files:** `core/desk.mjs` (`DEFAULT_CFG.collect` forced on in `normalize`; decision path), ui/app.mjs Settings (remove the 收集數據模式 switches, add one muted line 「Reviewer 只做評估，唔會攔單（規則 / R:R）」), CLAUDE.md invariant 13 wording.
- [ ] TDD: a saved account with `collect: { pmr: false, smc: false }` normalizes to on; a proposal under the R:R floor with net reward > 0 and one matching an active rule are taken; hard limits still decline. Commit.

### Task 3: Nightly evaluator (core/evaluate.mjs + bot/evaluate.mjs + workflow)

**Files:** Create `core/evaluate.mjs` (pure: `evaluateSetup(setup, bars1m, { cfg, marks }) -> { at, filled, fillAt, outcome, exitAt, r, mae, mfe, codes: [], notes: [] }`, `lessons(setups, { now }) -> { night, rolling }`), `bot/evaluate.mjs` (fetch per setup with `fetchBars` sequentially, chunked; pick setups not evaluated or still open and < 7 d old; one `update` write at the end), `.github/workflows/evaluate.yml` (cron `30 22 * * *` + `workflow_dispatch`, same secrets / env as cloud-trader.yml); tests `test/evaluate.test.mjs`. Replace the per-cycle `pickReview` wiring in bot/run.mjs and ui/app.mjs with the nightly run (Fred's plans get `reviewTrade` there).
- [ ] TDD for every diagnosis code in the spec (synthetic bars, long and short), fill rules (limit; Fred's 0.1 % rule), lessons aggregation (top 3, 樣本太細 under 10, rolling 30 d). Real check: run `bot/evaluate.mjs` with `STATE_IN` / `STATE_OUT` on a read-only copy of the live state; quote counts and a few diagnoses (incl. Fred's CRCL long → `STOP_IN_LIQUIDITY` expected, MU long → `EDGE_TAP_NO_FILL` expected). Commit.

### Task 4: UI — lessons + review-wall history viewer

**Files:** ui/app.mjs (Reviewer panel 「每晚重點」, Digest lines, viewer overlay), ui/scene.mjs (review-wall click → viewer instead of the Picks wall), ui/zh.mjs (diagnosis labels), ui/styles.css.
- Viewer: list (filters 全部 / PMR / SMC / 我; outcome), large chart for the selected item (1h / 15m switch, bars fetched on demand and cached per id), zone box, fib levels, E / SL / TP, fill / exit markers, diagnosis lines; Esc closes; no jump to the Picks wall.
- [ ] Playwright check with a seeded state (setups from all three sources with evaluations): open the viewer from the review wall, filter, select, switch tf; Reviewer panel and Digest show lessons; no console errors. Screenshots to `C:/Users/fredy/.claude/jobs/373ac000/tmp/eval/`. Commit.

### Task 5: Docs + PR

- [ ] CLAUDE.md: invariant 13 (evaluation-only Reviewer), new invariant 17 (setup log + nightly evaluator + lessons), code map rows (core/setups.mjs, core/evaluate.mjs, bot/evaluate.mjs, evaluate.yml), Where we left off, Open items (PMR retest / MSS loosening backtest tomorrow), test count. Commit, push, PR (controller merges after the final review).
