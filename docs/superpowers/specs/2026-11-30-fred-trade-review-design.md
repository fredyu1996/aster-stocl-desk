# Fred's trade review: learn how he picks OB / FVG, SL and target — design

Date: 2026-11-30. Approved by Fred ("OK") in the conversation.

## Intent

Fred (2026-11-30): 「我想可以係交易直播果到睇到我現時既trade」, 「整個coming/past標籤」, 「當一個trade 入左之後, 想係佢到左Target 或者SL 果陣, 記錄個chart, 咁可以比agent 學到點樣畫圖畫得好啲同埋可以分析點解做得啱或做錯」, and what to learn: 「點簡OB, FVG, 點放target 同SL」.

Three parts:
1. **Live wall (P)**: Fred's own plans appear next to the traders' cards.
2. **Coming / Past label** on the Picks wall toolbar for the active symbol.
3. **Trade review**: when one of his plans closes (target or stop), and when a Past setup's hindsight resolves, the desk keeps a snapshot of his marks at that moment and analyses his zone, SL and target choice; the review wall redraws the chart with those marks; the Digest aggregates over all reviewed trades.

## Goals

- Snapshot of Fred's marks (all types) on the symbol at close (Coming) / at save (Past), so later erasing does not lose them.
- Per-trade review (record only) with: zone (OB / FVG containing the entry, type, tf, width in 1h ATR, entry depth %, first retest or not, fib level if drawn, max penetration into the zone after fill, whether a 1h close went through the zone's far edge); SL (distance in ATR and in % , which swing it sits beyond, MAE in R, stop-hunt = stopped and target reached within 24 h after); target (distance in R and ATR, at an opposing liquidity / swing or not, MFE as % of the target distance, "reached ≥ 80 % then reversed" when stopped).
- One short Cantonese verdict list per trade (e.g. 「SL 0.6 ATR，打咗之後 3 粒鐘去到 Target → 俾人掃 stop」).
- Digest 「你嘅畫圖」: aggregates by outcome (winners vs losers: SL ATR, target R, zone width, depth), stop-hunt rate, target-reach-then-reverse rate, OB vs FVG and by tf win rate; 「樣本太細」 under 10.
- Live wall: a 「我嘅 plan」 section — filled plans (live R, time held), pending plans (distance to entry %), 5m chart with E / SL / TP; click → Picks wall.

## Non-goals

- No change to PMR / SMC traders, presets, gates, sizing. No auto-learned rules (phase 2, through the backtest gate).
- No stored candles: charts are re-fetched from Aster when viewed (history is available there).

## Anti-goals

- A review using bars after the moment it describes for "what he saw" fields (zone freshness, ATR, swings must use bars ≤ fill time; only MAE / MFE / after-exit fields use later bars).
- Reviews breaking or delaying the trader cycle.

## Approaches (Fred picked 1)

1. Snapshot marks + features, re-fetch candles on view (picked): ~1–2 KB per trade, no state bloat.
2. Store candles too (~5 KB per trade): no benefit, Aster has history.
3. Nightly backtest job: next-day answers.

## Design

- **Snapshot**: `core/fred.mjs` — when `walkPlan` closes a plan (won / lost), `trackFred` sets `p.marksAt = <copy of state.marks[symbol]>` (en/sl/tp included); `savePast` sets `setup.marksAt` the same way before removing the three level marks.
- **Review** (`core/review.mjs`, pure `reviewTrade(item, { bars1m, cfg })` + `drawStats(items)`), run like the miss report: `pickReview(state, now)` picks at most one closed plan or resolved Past setup (hind target / stop) per cycle without `review`, waiting until `exitAt + 24 h` (or now ≥ exitAt + 24 h) so the stop-hunt field is final; `analyzeTrade` fetches its own 1m bars `[fill − 4 d, exit + 24 h]` sequentially (never rejects; `{ at, error }` retried after 30 min); `applyReview` on the fresh copy; wired in `bot/run.mjs` and `ui/app.mjs` after the miss report (one of each per cycle at most).
- **UI**: toolbar label; review wall closed-plan / resolved-Past charts drawn from re-fetched 1h bars with `marksAt` and the verdict lines; Digest 「你嘅畫圖」 block; east wall 「我嘅 plan」 cards.

## Left to the builder

Exact feature formulas (ATR = 14 × 1h on bars ≤ fill; swing = 3-bar fractal on 1h), verdict thresholds (documented in code), card layout following the existing live cards.
