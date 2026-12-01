# Fred's trade review + live cards + Coming/Past label — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Snapshot Fred's marks when his plans close / Past setups resolve, review his OB / FVG, SL and target choice, show it on the review wall and Digest; show his live plans on the east wall; label Coming / Past on the Picks wall.

**Architecture:** Pure `core/review.mjs` (features + stats) plus an async fetch-and-apply helper wired like `core/miss.mjs`; snapshot in `core/fred.mjs`; UI in ui/scene.mjs, ui/app.mjs, ui/wall.mjs, ui/zh.mjs.

**Tech Stack:** Node 22+ ESM, node --test, canvas walls, no deps.

**Spec:** `docs/superpowers/specs/2026-11-30-fred-trade-review-design.md`

## Global Constraints

- Record only: never change PMR / SMC traders, presets, gates, sizing; `vendor/smc-core.js` untouched; no new dependencies; tests offline.
- "What he saw" fields use bars with close time ≤ fill time only; MAE / MFE / penetration / stop-hunt use later bars.
- At most one review per cycle; `analyzeTrade` never rejects; errors `{ at, error }` retried after 30 min; a good review is never replaced by an error.
- New UI text colloquial Cantonese (Traditional); trading terms English.
- Branch `fred-trade-review`; commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`; PR to main, merge only when Fred says "merge".

## Review Focus

1. A plan closed on bars already walked before this change has no `marksAt` — review still runs with `marksAt: null` (zone fields "unknown").
2. Fred erases marks right after close — snapshot taken in the same `trackFred` pass, so it survives.
3. Entry inside no drawn OB / FVG → zone `null`, verdict 「入場位唔喺你畫嘅 OB / FVG 入面」.
4. Old states without the new fields load.
5. Review fetch for a symbol that left the watch list still works (own fetch).

---

### Task 1: Snapshot + Coming/Past status (core/fred.mjs)

**Files:** Modify `core/fred.mjs`; Test `test/fred.test.mjs`.
**Produces:** `p.marksAt` on plans that close (won / lost) in `trackFred` (deep copy of `state.marks[symbol]` at that pass); `setup.marksAt` in `savePast` (copy before removing the three marks); `fredStatus(state, symbol) -> { coming: 'none'|'partial'|'pending'|'filled', past: number }` (`partial` = some but not all of en / sl / tp drawn).

- [ ] Tests first: `'a closed plan keeps a snapshot of the marks at close, unaffected by later edits'`; `'savePast keeps marksAt including en/sl/tp'`; `'fredStatus: none / partial / pending / filled and past count'`. Run → FAIL.
- [ ] Implement. `npm test` green. Commit `Fred plans: snapshot marks at close / save, fredStatus`.

### Task 2: Review features + stats (core/review.mjs, pure)

**Files:** Create `core/review.mjs`; Test `test/review.test.mjs`.
**Consumes:** item = a closed plan (`{ symbol, direction, entry, stop, target, fill, fillAt, exit, exitAt, status, r, mae, mfe, riskUnit, marksAt }`) or a resolved Past setup (`{ ..., miss: { T, hind: { result, fillAt?, exitAt, r } } }` — use `miss.T` / `hind.fillAt` as fill time, `hind.exitAt` as exit).
**Produces:**
- `atr1h(bars1m, at, n = 14)` (1h bars from 1m, closed ≤ at).
- `reviewTrade(item, { bars1m, cfg }) -> { zone, sl, tp, verdicts: string[] }`:
  - `zone`: the latest `ob` / `fvg` mark in `marksAt` (drawn before fill) whose price range contains the entry, or null → `{ type, tf, widthAtr, depthPct (entry depth from the zone's near edge, 0–100), firstRetest (no 1m bar between the zone's end time `t2` (or `t1`) and fill touched the zone), fib (latest fib mark's retracement of the entry, if any), maxPenPct (after fill, deepest move into the zone as % of width, can exceed 100), brokeClose (a 1h close beyond the far edge after fill, before exit) }`.
  - `sl`: `{ atr, pct, beyondSwing (the nearest confirmed 3-bar 1h swing on the stop side, closed ≤ fill: 'swing' if the stop is beyond it, 'inside' if not, null if none), maeR: item.mae, hunted (stopped and the target reached within 24 h after exit) , huntedAfterH }`.
  - `tp`: `{ r (planned R:R), atr, atLiquidity (target within 0.2 × ATR of a confirmed 1h swing high (short: low) or of a 'liq' mark), mfePct (MFE as % of target distance), reachedThenReversed (stopped and mfePct ≥ 80) }`.
  - `verdicts`: Cantonese one-liners from fixed rules, e.g. hunted → 「SL x ATR，打咗之後 h 粒鐘去到 Target → 俾人掃 stop，SL 可能太緊」; reachedThenReversed → 「去到 Target 嘅 p% 先折返 → Target 可能太遠」; brokeClose && lost → 「1h 收穿你個 zone → zone 失效，stop 合理」; zone null → 「入場位唔喺你畫嘅 OB / FVG 入面」; won && !firstRetest → 「唔係第一次回踩都贏」 etc. (keep the rules small and documented).
- `drawStats(items) -> { n, byOutcome: { won: {...avg slAtr, tpR, zoneWidthAtr, depthPct}, lost: {...} }, huntedRate, reversedRate, byZone: { OB: {n, winRate}, FVG: {...} }, byTf: {...} }` over items with a `review`.

- [ ] Tests first (synthetic 1m bars): zone found / null; depthPct; firstRetest true/false; fib ret; maxPenPct + brokeClose; sl beyondSwing; hunted within 24 h; tp atLiquidity via swing and via liq mark; mfePct + reachedThenReversed; no look-ahead (atr / swings identical when bars after fill change); drawStats aggregates. Run → FAIL.
- [ ] Implement. `npm test` green. Commit `Trade review: zone, SL and target features with verdicts`.

### Task 3: Fetch, analyse, apply + cycle wiring

**Files:** Modify `core/review.mjs`, `bot/run.mjs`, `ui/app.mjs`; Test `test/review.test.mjs`.
**Produces:** `pickReview(state, now)` — oldest item (closed plan in `fred.plans` with status won/lost, or Past setup whose `miss.hind.result` is target/stop) with no `review` and `now >= exitAt + 24 h`, or with `review.error` and ≥ 30 min since; `analyzeTrade(state, item, { now, get }) -> Promise<review>` (fetch 1m bars of `cfg.pmrSource` for `[fillAt − 4 d, min(exitAt + 24 h, now)]` with `fetchBars` sequentially, sorted, deduped; empty → error 'no bars'; never rejects); `applyReview(state, id, review)` (finds in plans or past by id; keeps a good review over an error). Wiring identical to the miss report (run.mjs after the miss step; app.mjs only when this browser trades, computed before `update()`, applied on the fresh copy).

- [ ] Tests first: pickReview order + 24 h wait + retry; analyzeTrade with fake `get` (window, empty → error, 429 → error); applyReview keep-good. Run → FAIL.
- [ ] Implement + wire. `npm test` green. Commit `Trade review: one per cycle, own fetch, errors stored`.

### Task 4: UI — label, live cards, review-wall charts, Digest

**Files:** Modify `ui/wall.mjs`, `ui/scene.mjs`, `ui/app.mjs`, `ui/zh.mjs`.
- Picks wall toolbar: label next to 存做 Past setup from `fredStatus(state, active)`: 「Coming · 未畫」/「Coming · 未畫齊」/「Coming · 等入場」/「Coming · 入咗」 plus 「· Past ×N」 when N > 0.
- East wall (`liveItems` / `drawPositions`): add Fred's filled plans (who 'Fred', live R from current price, time held since fillAt) and pending plans (distance to entry %), with a 5m chart (scanMap m5 when watched, else none → text only) and E / SL / TP lines; click → Picks wall on that symbol (`fred:SYMBOL`).
- Review wall: closed plans / resolved Past setups with a review are drawable charts (after open and Past ones, in the existing slot order): 1h bars re-fetched once per id (reuse the Past chart fetch), `marksAt` drawn via the existing marks overlay, E / SL / TP, fill and exit marks, and up to 3 verdict lines.
- Digest: 「你嘅畫圖」 block — per-trade table (股票, 結果, zone 類型/時框/闊度 ATR, SL ATR, Target R, MFE %, 結論) and the `drawStats` lines, 「樣本太細」 under 10.

- [ ] Playwright: seed with one filled plan, one pending plan, one closed plan with `marksAt` and a hand-made `review`, one Past setup; check east wall cards, toolbar label (switch symbols), review-wall chart with marks and verdicts, Digest block; no console errors (ignore favicon 404 / Aster 429). Screenshots to `C:\Users\fredy\.claude\jobs\373ac000\tmp\review\`.
- [ ] `npm test` green. Commit `UI: Fred's live cards, Coming/Past label, trade-review charts and Digest`.

### Task 5: Docs + real check + PR

- [ ] CLAUDE.md: invariant 16 (trade review: record only, snapshot at close / save, one per cycle, 24 h wait, own fetch, no look-ahead for "what he saw" fields), code map row `core/review.mjs`, row updates, Where we left off, test count.
- [ ] `npm test`; one real cycle on a read-only copy of the live state (`gh api … stock-desk-state.json?ref=stocks-state` → STATE_IN, never write the data repo): quote the CRCL won plan's `review` (it closed 11-30 15:28 UTC, so it is reviewable after 12-01 15:28 UTC — if not yet, run with a faked later `now` in a scratch script calling `analyzeTrade` directly and quote that).
- [ ] Commit; push; PR (controller does this after the final review).
