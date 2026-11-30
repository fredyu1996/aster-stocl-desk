# Fred's Coming / Past setups and "why the agents missed it" — design

Date: 2026-11-30. Status: draft for Fred's approval. Two phases (Fred, 2026-11-30: 「自動試用加backtest，分兩期做」): **phase 1** = Past setups + miss report (built first); **phase 2** = auto-learned loosening rules, validated by the nightly backtest (direction agreed, detailed after phase 1 has data).

## Intent

Fred (2026-11-30): 「SKHY果個其實唔係一個setup, 已經過左 … 我將個entry 位放係邊條bar 上面既位置先係個entry 位, 同埋整個掣係Coming setup 或者Past Setup … 定係個trade 已經miss 左entry, 而我係mark 番比agents 睇佢可以點入」 and 「我想佢學我個思路, 就係點解佢當時無入」.

Fred draws trade plans (Entry / SL / Target, keys N / S / T) on the Picks wall. Today every plan is treated as a live paper plan (invariant 14). He needs two kinds:

- **Coming setup**: a trade he is preparing. Same as today's tracker: waits for price after he drew it, counts in his record.
- **Past setup**: a trade that already happened (he missed the entry). He marks the bar where he would have entered. It must never count in his record (hindsight). Its purpose is to teach the agents: for each Past setup the desk replays the PMR Trader and the SMC Trader at that moment and records **why each did not enter** (the stage it was stuck at and the reason).

Over many Past setups the desk shows which blockers recur. Any strategy change that follows stays a separate proposal that needs Fred's yes (CLAUDE.md "Working with Fred").

## Goals

1. A Coming / Past switch per plan on the Picks wall. Default Coming.
2. The Entry mark is anchored to the bar it was placed on: drawn from that bar to the right (both kinds), and for a Past setup that bar defines the entry time.
3. For each Past setup, once, a "miss report": what PMR and SMC each saw at the entry moment and why neither entered, computed inside the shared cycle (cloud or trading browser) and stored on the plan.
4. Show it: on the review wall plan chart (one line per trader) and in the Digest (5) Fred block (list + a blocker tally over all Past setups).
5. A hindsight outcome for Past setups (would it have hit TP or SL), shown separately, never mixed into his record.

## Non-goals

- Phase 1: no strategy, preset, gate or sizing change and no rules learned. Phase 2 adds auto-learned loosening, only through the backtest gate below.
- No order placement. No change to either trader's state.
- No analysis of Coming setups (they are measured by the existing tracker).
- Not re-analysing old Past setups when strategy code changes (one report per plan, stamped with the settings used).

## Anti-goals (would be a failure even if it works)

- A Past setup counted in Fred's win rate / total R.
- The replay leaking future data: the agents must see only bars closed before the entry minute.
- The replay touching the live SMC core's account / positions (it is a sandboxed singleton).
- A slow or failing replay delaying or breaking the trader cycle.

## Constraints

- Invariants 1–3 (causality, fill rules, R), 9 (`vendor/smc-core.js` never edited), 11 (bar sources), 14 (tracker is record only).
- The live desk keeps only ~100 h of 1m bars; Past setups can be older, so the replay fetches its own window.
- Aster rate limits (HTTP 429 seen when many klines are fetched at once): keep fetches small and sequential.
- No build step, no new dependencies.

## Approaches (Fred picked 1)

1. **In the shared cycle, once per new Past setup (picked).** A pure core function replays both traders on a fetched window and the result is stored on the plan. Answer within one cycle (~5 min), same in the cloud and every browser, testable offline.
2. Nightly backtest job: reuses the backtest cache, but Fred waits until the next day.
3. Browser only: instant, but not stored in the cloud state and not visible on another device.

## Design

### Marks and plan kind (revised after the builder check; builder's calls marked)

- Coming stays exactly as today: drawing en + sl + tp on a symbol makes the live paper plan (invariant 14).
- **Past = an explicit save action** (call: the wall keeps one en / sl / tp per symbol, so a mode flag on marks would turn every edit into a new Past plan and duplicate the tally). Picks wall button 「存做 Past setup」 next to 我嘅 Entry, enabled when the active symbol has en + sl + tp. It:
  1. snapshots the three marks into a new Past setup `{ id: 'past-<en.id>', kind: 'past', symbol, direction, entry, stop, target, t1, tf, savedAt }` in `state.fred.past` (separate list, last 100; `normalize` adds `[]`);
  2. cancels the Coming plan built from those same three mark ids, whatever its status (`reason: 'past'`), so a hindsight trade can never stay in his record (anti-goal 1);
  3. removes the three marks from the chart, so the next setup starts clean.
- Past setups are never changed by later mark edits. The Digest list has ✕ per Past setup to delete one (removes it and its report).
- Coming / Past is therefore: draw = Coming (default), 「存做 Past setup」 = Past. The Coming tracker never sees Past setups.
- Entry snap: while drawing, the Entry already magnets to O / H / L / C within 10 px (ui/wall.mjs:352); for the Past save, the entry minute search below covers a non-snapped price (call). Entry lines already start at `t1` (ui/wall.mjs:329): nothing to change there.

### Past plan lifecycle

- Lives only in `state.fred.past`. `trackFred` never walks it as a live order and `fredSummary` never counts it.
- **Entry minute**: the first 1m bar inside the `tf` bar `[t1, t1 + tf)` whose range touches `entry`; if none touches (should not happen with snapping), the `tf` bar's open time, flagged `entryApprox: true`.
- **Hindsight outcome** (`plan.hind`): walked from the entry minute over at most 7 days of bars fetched once with the replay (call: bounded fetch budget); not reached by then = `open`, final, never re-walked; with the tracker's existing rules (stop beats target, no target on the fill bar, same cost model) → `{ result: 'target' | 'stop' | 'open', r, exitAt }`. Shown labelled 事後 (hindsight). Excluded from `fredSummary`.

### Miss report (`plan.miss`)

New pure module `core/miss.mjs`, `missReport({ plan, pmrBars, smcBars, cfg, smcSrc, exInfo })`. `T` = entry minute open time.

- **PMR**: run a fresh `Scanner` on `pmrBars` closed before `T` (cfg.pmr preset as now). Report:
  - `stage` = the scanner status at `T` (e.g. `WAIT_POI`, `WAIT_RETEST`, `POI_TOUCHED`, `QUALIFIED`, `EXPIRED`, `CANCELLED`, `SKIPPED`), `reason`, the last ~5 scanner events before `T` (time, title, text), and the anchor direction.
  - `side`: whether the scanner's setup direction agrees with Fred's (`same` / `opposite` / `none`).
  - If `QUALIFIED` at or within the plan's entry window before `T`: run `preTrade` with an empty account at `cfg` equity, no open positions, today's rules and no book / funding (call: none are stored historically; so capacity verdicts cannot appear) (the Reviewer gate, collection mode as configured) on that plan and report the decision (e.g. `NET_RR`). Picks / marks gates are reported as "not modelled".
  - `verdict` (one short code for tallying): `NO_1H_BREAKOUT`, `NO_POI`, `WAIT_RETEST`, `NO_MSS`, `WINDOW_PASSED`, `SETUP_CANCELLED`, `OPPOSITE_SIDE`, `REVIEWER_<reason>`, `WOULD_ENTER` (it had a qualified same-side proposal that passes the gate), mapped from the scanner status / reason.
- **SMC**: a **fresh** core from `makeCore(src, exInfo)` (never the live one), `h.prep(SMC_CFG, adj per cfg.collect.smc, null)`, frames from `smcBars` (with `withTradeVolume` when `smcSource` is mark), `runStep` over the 5m steps of the last ~2 h before `T` with `coins = [symbol]`. Report the scan candidate for the symbol at the last step before `T`: `took`, `skip` text, side, zone; or `no candidate`. `verdict` = normalised skip text (numbers replaced like `bot/backtest.mjs` skips) or `WOULD_ENTER` / `NO_CANDIDATE`.
- **Live records cross-check** (call: the real miss can be operational): from `state.decisions`, `state.trades` and `state.smc.decisions` / `trades` for the symbol within ±2 h of `T`, report what the live traders actually did (declined + reason, entered, nothing recorded). Past watch lists and cloud gaps are not stored, so "not watched" cannot be proven; the report says `live: none recorded`.
- Stored: `plan.miss = { at, T, pmr: {...}, smc: {...}, settings: { preset, smcRaw } }` or `{ at, error }`.

### Where it runs

- `core/desk.mjs` cycle stays synchronous. The replay needs async fetches, so it runs in the two cycle drivers (`bot/run.mjs` and the trading browser in `ui/app.mjs`) after `cycle` + `withSmc`, through one shared async helper `analyzePast(state, { get, smcSource, exInfo, now })` in `core/miss.mjs`:
  - picks at most **one** Past setup per cycle with no `miss` (oldest first), fetches 1m bars for `[T − 4 d, T + 7 d ∧ now]` (the 7 days after T are for the hindsight walk only; the replay sees bars closed before T) for the PMR source and the SMC source (+ traded for volume if SMC uses mark), sequentially, using `fetchBars` with explicit `since` / `now`;
  - runs `missReport`, stores the result on the plan in the state the driver is about to save (same fresh-copy `update()` flow as other writes);
  - any error (network, 429, core) is stored as `miss.error` with a retry after 30 min; it never throws into the trader cycle.
- Viewing browsers do nothing (they read the stored report).

### UI

- Review wall (south), plan chart: Past plans show `Past · 事後 +2.1R` in the title and two short lines under the chart: `PMR：卡喺 <stage zh>（<reason zh>）`, `SMC：<skip zh>`; `分析緊…` until the report exists. Ordering: open Coming plans first, then latest Past, then closed.
- Digest (5) Fred block: Coming record unchanged; a new 「Past setup · agents 點解冇入」 table (symbol, side, entry time, PMR verdict, SMC verdict, 事後) and a tally line `PMR 最常卡：<verdict> n / N · SMC 最常卡：<verdict> n / N`, with 「樣本太細」 under 10.
- zh labels for the verdict codes in ui/zh.mjs.

### Tests (offline)

- `planOf`: mode → kind and id suffix; flipping mode cancels the old plan (`replaced`); Past plan never filled by `trackFred`; Past excluded from `fredSummary`.
- Entry minute selection inside a 1h bar; hindsight walk (stop beats target, no target on fill bar).
- `missReport` PMR: no look-ahead (bars after `T` added → identical report); verdict mapping on synthetic series (no breakout → `NO_1H_BREAKOUT`; qualified same side → `WOULD_ENTER`).
- `missReport` SMC: uses a fresh core (live core's positions untouched); returns a skip text for the symbol.
- `analyzePast`: one plan per call, error stored with retry time, never throws.

### Docs

CLAUDE.md: extend invariant 14 (Coming / Past, Past never counts), new invariant for the miss report (record only, fresh SMC core, one per cycle, no look-ahead), code map rows (`core/miss.mjs`), Where we left off.

## Left to the builder

- Exact verdict mapping table from scanner status / reason codes (read `core/pmr.mjs`).
- How far back the SMC steps run (enough for its 1h / 4h regime: the 4-day window should cover `H1_BARS` = 72 h).
- Button placement / styling on the Picks wall, following ui/styles.css.

## Phase 2 (agreed direction, to be detailed once phase 1 has data)

Fred wants the agents to learn rules automatically from his Past setups: 「我想佢地會自動學規則」, then 「自動試用加backtest」.

Past setups are hand-picked winners, so what they teach is always a **loosening** (a longer window, a lower floor). Loosening from winners alone also admits the losers Fred never marks, so a loosening only goes live after the nightly backtest shows it does not cost R. This mirrors invariant 5's 「自動試用，你可以否決」.

1. **Trigger:** a trader's miss verdict recurs in the analysed Past setups (proposal: ≥ 5 of the last 10, same verdict).
2. **Candidate:** a fixed mapping verdict → one knob, one step, only knobs reachable through `cfg` (never `vendor/smc-core.js`, never editing `PMR_PRESETS`): e.g. retest timed out → retest window × 1.5; MSS timed out → MSS window × 1.5; entry window passed → × 1.5; `REVIEWER_NET_RR` → `minNetRR` − 0.2 (floor 1.0); SMC skips → the matching `sm.cfg` override where one exists. At most 2 steps from the preset per knob, at most 3 active loosenings.
3. **Validation:** the nightly backtest runs the candidate as a report variant next to the live settings (existing `PMR_VARIANTS` path; SMC variants are new). It passes only if total R is not worse than live in **both** halves and the extra trades it adds are net positive with n ≥ 10.
4. **Live:** a passing candidate goes live automatically as an overlay (`rules.loosen`, `auto: true`, evidence: past-setup ids, backtest numbers), logged LEARNED. Fred can veto it (key into `rules.decided`, never proposed again). It retires (RETIRED) when two later nightly checks fail.
5. **UI:** Reviewer panel (3) lists the loosenings with their evidence and a veto button; the Digest shows the candidate queue.

Open for phase 2: trigger threshold, the exact verdict → knob table, SMC variant cost in the nightly run.
