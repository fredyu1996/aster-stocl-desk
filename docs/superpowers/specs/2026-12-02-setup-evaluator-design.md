# Setup log, nightly evaluator, Reviewer as evaluator, review-wall history viewer — design

Date: 2026-12-02. Approved by Fred ("OK 開工").

## Intent

Fred (2026-12-02): 「我想只個trade 做唔做到都要記低佢, 只要有setup 就得, 要reviewer 去睇番點會做唔到, 邊到做錯, 佢個角色係做trade setup 後, 唔係負責攔單, 佢係一個evaluation 既角色, 同埋review 唔洗等到個trade 24小時後先review, 太耐, 可能夜晚run 一次, 然後記低重點, 比trading agents 去學,去改善」; 「setup 既定義係搵到OB/FVG做入錯位,然後可能配合埋Fib, 跟住就有entry, SL 同TP」; 「PMR 唔洗有Proposal」; 「我想整多個功能係覆盤牆到, 我可以睇番過往既交易chart, 唔會彈番去心水牆果到」.

## Definitions

A **setup** = an OB / FVG used as the entry zone (optionally with Fred's fib), with entry, SL and TP.

- **PMR**: recorded when the Scanner finds a fresh causal 15m POI after a confirmed 1H breakout (status `WAIT_RETEST`, reason `FRESH_CAUSAL_15M_POI`), no proposal needed. Entry = POI midpoint; SL = beyond the POI's far edge by one tick; TP = the 1H pattern target (`anchor.target`, the "PMR 1H target" line). Fred's latest fib drawn before the POI (if any) is attached (`fibRet` of the entry). If the same scanner setup later produces a proposal, the proposal's 5m entry / SL / TP are linked to it (`proposal: { entry, stop, target, signalAt }`).
- **SMC**: an SMC entry (it has zone, entry, SL, TP). Candidates that were skipped are recorded too when the sandboxed core exposes their zone and levels without editing `vendor/smc-core.js`; if it does not, only entries are recorded and the gap is documented.
- **Fred**: every Coming plan and every Past setup.

## Goals

1. `state.setups` — every new setup is appended inside the shared cycle (dedupe by a stable key per source; cap 400, oldest dropped). Record only.
2. **Reviewer never blocks a trade on rules or R:R**: collection mode becomes permanent for PMR and SMC (the 收集數據模式 switches are removed from Settings; `normalize` sets them on). Hard limits stay: trading off, already in the symbol, max open, exchange minimum size, spread, Fred's marks veto, Fred's ✕ reject.
3. **Nightly evaluator** (new GitHub Actions workflow, ~22:30 UTC after the US close, plus manual dispatch): evaluates every setup not yet evaluated (and re-evaluates those still open, up to 7 days), fetching its own 1m mark bars sequentially. Per setup: filled or not (limit at entry; Fred's 0.1 % near-entry rule for his plans), outcome (TP / SL / open), MAE / MFE, and diagnosis codes with Cantonese text, at least:
   - `EDGE_TAP_NO_FILL` — price tapped the zone's near edge but never reached the entry, then went to TP (the MU case);
   - `NEVER_RETURNED` — price never came back to the zone;
   - `ZONE_BROKEN` — a 1h close through the far edge before entry;
   - `STOP_IN_LIQUIDITY` — stopped, the stop was within 0.5 × ATR beyond a confirmed swing (or Fred's liq mark), and price then reversed ≥ 1R toward TP within 24 h (the CRCL case);
   - `STOP_TOO_TIGHT_HUNT` — stopped, price went ≤ 1 ATR past the stop, then hit TP within 24 h;
   - `TARGET_TOO_FAR` — filled, reached ≥ 80 % of the TP distance, then stopped or reversed below entry;
   - `CLEAN_WIN` / `CLEAN_LOSS`.
   Fred's plans use the existing `reviewTrade` features too; the 24 h per-cycle review (`pickReview`) is replaced by the nightly run.
4. **Nightly lessons**: `state.lessons = { at, night: { pmr, smc, fred }, rolling: {...} }` — per source: counts by outcome and diagnosis, the top 3 diagnoses with their rate and sample size (樣本太細 under 10), and one-line Cantonese key points; rolling = last 30 days. Shown in the Reviewer panel (3) as 「每晚重點」 and in the Digest. Strategy changes still only through phase 2 (backtest-validated auto-trial, Fred can veto).
5. **Review-wall history viewer**: clicking the review wall opens a viewer on the review wall itself (no jump to the Picks wall): a list of past setups and trades (filter: PMR / SMC / 我 / all; outcome) and a large chart for the selected one (1h or 15m bars fetched on demand) with the zone, fib, entry / SL / TP, fill and exit markers and the evaluator's diagnosis lines.

## Non-goals / anti-goals

- No automatic strategy change in this project (phase 2).
- No look-ahead in the setup record (it is written at the cycle that sees it) — the evaluator uses later bars only for outcome / diagnosis, which is its job.
- `vendor/smc-core.js` untouched; no new dependencies; the cloud 5-min cycle stays fast (setup recording is in-memory only).

## Approaches (picked: 1)

1. Separate nightly workflow writing state through `update()` (retries on conflict) — slow fetches never delay the 5-min trader cycle.
2. Inside one cloud cycle at night — simpler but a long cycle on busy days.
3. Browser — would miss nights when no browser is open.
