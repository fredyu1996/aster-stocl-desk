# R74 integration report — Claude Bridge into the aster-stocl-desk Cloud Workstation

Paper trading only. No real order is placed anywhere in this change. Nothing here is live until Fred merges the PR
and the research workflow runs for the first time.

## 1. Where things are

| What | Where |
| --- | --- |
| Code repo (public) | `fredyu1996/aster-stocl-desk`, branch `r74-research-bridge` (PR into `main`) |
| Data repo (private) | `fredyu1996/aster-desk-data` |
| Live desk state (read only for R74) | data repo, branch `stocks-state`, file `stock-desk-state.json` (force-updated, parentless commits; unchanged by R74) |
| Ruby research channel | data repo, branch `ruby-research` (normal parented history; created by the first export) |
| Design spec | `docs/superpowers/specs/2026-12-21-r74-research-bridge-design.md` |
| Fill evidence (PMR Trader) | `core/desk.mjs` — `fillEvidence()`, `recordEvidence()`, `cycle(..., { evidence = true })` |
| Fill evidence (SMC Trader) | `core/smc.mjs` — `smcCycle()` (`at5`, `note`, leg registry), `smcTrade()` |
| Research exporter | `core/research.mjs` (`buildExport`, `exportResearch`, `missed`, `coverage`, README schema), `bot/research.mjs` (CLI) |
| Research workflow | `.github/workflows/research-export.yml` (cron `23 */6 * * *` + manual dispatch) |
| Equivalence replay | `tools/r74-replay.mjs` |
| Tests | `test/desk.test.mjs`, `test/smc.test.mjs`, `test/research.test.mjs` (R74 tests are prefixed `R74:` or live in research.test) |

`vendor/smc-core.js` is untouched (repo invariant 9). Ruby's `record_only.patch` applies cleanly, but its vendor hunk was not
applied: the SMC exit legs are captured in the `core/smc.mjs` harness instead, which the vendor core already exposes
(`p.exits`), so the vendor file stays byte-identical.

## 2. What R74 records (record only)

The evidence pass runs after each trader has decided, inside `try/catch`. A failure is stored in `state.evidenceError` /
`state.smc.evidenceError` and never changes a decision, order, position, trade or account. Missing data is `null`, never 0.

### PMR Trader (`state.trades[]`, `state.positions[]`)

- `paperEvidence` — on each new fill (`entryAt` = close time of the 1m fill bar):
  `{ cycleAt, barEnd, source, fillPrice, requested, tradeVolume, tradeQuoteVolume, tradeTakerBuyQuote, tradePrice, markPrice,
  tradeBar {o,h,l,c,v,q,tb}, markBar {o,h,l,c}, book {bid,ask,t}, spreadPct, markAtCycle }`
- `exitEvidence` — on each close: the same fields without `source`, `fillPrice`, `requested`, plus `exitPrice` (`barEnd` = `exitAt`).
- `paperExits = [[exitAt, exit, reason, qty]]` — PMR closes in one leg.

### SMC Trader (`state.smc.trades[]`, open position `state.smc.acct.pos[sym].paperEvidence`)

- `paperEvidence` — captured when the position opens, carried to the trade: `{ cycleAt, eventAt, barEnd, source, fillPrice,
  requested, tradeVolume, tradeVolume5m, tradeQuoteVolume5m, tradeTakerBuyQuote5m, tradePrice, markPrice, tradeBar, markBar, book,
  spreadPct, markAtCycle }`. `eventAt` = the core's event time, `barEnd` = end of the 5m candle the core priced it from.
- `exitEvidence` — the final exit: the same without `source`, `fillPrice`, `requested`, plus `exitPrice`. Exit times follow the
  core: candle-walk exits are stamped `T − 1`, tick exits `T`; use `exitEvidence.barEnd` to find the candle.
- `markPrice` is the SMC source's mark bar when `smcSource = mark`, else the PMR mark series when `pmrSource = mark` (a reference
  price only; the SMC Trader still fills on its own source), else null.
- Volume is the sum of the five traded 1m bars of that 5m candle: `tradeVolume5m`, `tradeQuoteVolume5m`,
  `tradeTakerBuyQuote5m`, and `tradeVolume` (same value as `tradeVolume5m`, the name `bridge.py` reads). Null unless all five
  bars exist with a finite value.
- `paperExits = [[t, price, why, qty], ...]` — every exit leg, partial take-profits included; `null` when the legs were not
  captured (e.g. a position opened before R74). The legs sum to the trade's `qty` within the core's dust rule (residual up to
  `1e-6 × qty`), so compare with a tolerance, not exact equality.

### Field meanings

- `tradeVolume` = base-asset volume of the traded (last-price) kline(s); `tradeQuoteVolume` = USDT volume;
  `tradeTakerBuyQuote` = taker-buy USDT volume (kline field 10).
- `tradePrice` = traded 1m close at `barEnd`; `markPrice` = mark 1m close at `barEnd` (null when the trader runs on traded bars).
- `book` / `spreadPct` = best bid/ask at the cycle, `(ask − bid) / mid × 100`.
- `markAtCycle` = premium-index mark at the cycle. `cycleAt` = the cycle that recorded the fill.
- Times are UTC epoch ms. Bar `t` is the bar's close time.

Known limits:
- Aster has no historical order book, so the book and spread are the cycle-time book, not the fill minute's. Normally up to
  ~5 minutes after the fill; more when a cycle catches up after a gap. Compare `book.t` with `barEnd`.
- `fillEvidence` returns null when any minute's volume is not a finite number, but the kline parser (`core/aster.mjs`
  `klineBar`, shared with trading, unchanged) turns a raw `null` from the exchange into 0. Aster sends volumes as strings, so this
  is theoretical; treat a 0 volume with care.

## 3. Ruby research channel (`ruby-research` branch)

`bot/research.mjs` reads the live state from `stocks-state` (never writes it; refuses to write to it) and commits the export
to `ruby-research` as one normal commit per export (the first one creates the branch without a parent; every later one has
the previous head as parent; `force: false`; on a ref conflict (HTTP 422) it re-reads head and live state and rebuilds, up to 3
tries; no commit when nothing changed). History is kept: every day has its own folder, rows are upserted by key, and rows the live state has capped away
stay in the export once seen.

```
README.md                                  schema (written by the exporter; source of truth)
latest.json                                the last export's run record
days/YYYY-MM-DD/pmr_trades.json            PMR closed trades + evidence (day by exitAt, key id)
days/YYYY-MM-DD/smc_trades.json            SMC closed trades + evidence + all exit legs (day by exitAt, key id)
days/YYYY-MM-DD/decisions.json             both traders' decisions incl. declines / no fills (day by t)
days/YYYY-MM-DD/signals.json               the setup log: pmr / smc / fred setups + later evaluation (day by seenAt)
days/YYYY-MM-DD/missed.json                derived missed opportunities (see below)
days/YYYY-MM-DD/accounts.json              PMR + SMC account snapshot per exported state (key stateBlobSha)
days/YYYY-MM-DD/manifest.json              counts, sha256 per file, run records, coverage of the live state
snapshots/YYYY-MM-DD/stock-desk-state.json the day's last exported full state + source_sha (what bridge.py reads)
```

`missed.json`: PMR decisions `Declined` / `No fill`; SMC decisions `Declined`; PMR setups with no trade, position or order on
their plan and no Approved latest decision (`why` = `Declined <reason>` / `No fill <reason>` / `NO_DECISION` /
`NO_PROPOSAL`); SMC in-zone candidates never entered; Fred's Past setups and plans cancelled unfilled. `class: pending` while a
setup's evaluation is missing, partial or failed. Full field list and join keys: the branch's `README.md`.

Reading `missed.json`:
- One PMR opportunity can appear twice: as a `decision` row and as a `setup` row (joined by `setupId`). Dedupe by setup id
  before counting unique misses.
- SMC `decision` rows hold only `TRADING_OFF` / `MARK…` vetoes; most SMC skips are `setup` rows (in-zone candidates).
- Fred's unfilled cancelled plans appear only while their setup is still in the live setup log.
- A missed row is deleted once the opportunity is traded (or a decline is overridden). An export that runs on an older state
  than the last one only adds missing rows, so it can bring such a deleted row back until the next normal export. Exports are
  serialized (`concurrency: research-export`), so this needs a manual local run on an old state.

Dry run on a copy of the current live state (local only, nothing pushed): 171 files over 24 day folders; rows — PMR trades 7,
SMC trades 19, decisions 39, signals 273, missed 247, account snapshots 1. A second run on the same state wrote 0 files.

### How ChatGPT (Ruby) reads it

Read only, through GitHub: ChatGPT's GitHub connector on `fredyu1996/aster-desk-data`, branch `ruby-research`. Fred grants this.
Note: GitHub grants connector access per repository, not per branch, so the connector can also see `stocks-state` (the same
state that `snapshots/` already copies). A separate private repo would be needed to hide it.

`bridge.py` is not in this repo; it is Ruby's `R74_Claude_Bridge.zip` (bridge.py, market.py, windows.py, HANDOFF.md, manifest
version `R74.1`). For R75, Ruby can run it on a downloaded snapshot (the output directory must not exist yet):
`python bridge.py snapshots/YYYY-MM-DD/stock-desk-state.json run01` (options `--windows`, `--bars`, `--forward`: Ruby's HANDOFF.md).

## 4. Verification

### Tests

`npm test` (= `node --test test/*.test.mjs`): baseline `main` 203 pass. Branch `r74-research-bridge`: 222 pass, 0 fail (19 new tests).
No existing assertion was edited.

### Trading decisions and balances unchanged

`tools/r74-replay.mjs` runs `main` and this branch side by side, minute by minute, on the same input state and the same
captured Aster market bars (public REST, captured once, kept outside the repo). Each minute both run `cycle()` then
`withSmc()`, save and reload their state as `bot/run.mjs` does, and must be deep-equal once the R74 fields are removed:
decisions, orders, positions, trades, PMR account and SMC account / trades / `lastStep`.

Command: `node tools/r74-replay.mjs --state <state.json> --market <market.json> [--from ISO] [--minutes N] [--fresh] [--inject]`
(needs a `main` worktree, see the file header). Input: a copy of the live state (kept outside the repo) and 13,200 minutes of
captured bars for its 7 watched symbols. Final code (commit `f91ebc4` onwards):

| Scenario | Window | PMR fills / exits | SMC entries / closed (exit legs, multi-leg) | Result |
| --- | --- | --- | --- | --- |
| Live state copy | 13,200 min from 2026-12-12 | 1 / 1 | 0 / 0 | IDENTICAL |
| Fresh desk (`--fresh`) | 13,200 min from 2026-12-12 | 1 / 1 | 2 / 2 (3 legs, 1 multi-leg) | IDENTICAL |
| Live state + injected orders / positions (`--inject`) | 1,440 min from 2026-12-18 | 7 / 7 | 0 new / 3 (6 legs, 3 multi-leg) | IDENTICAL |

IDENTICAL = at every minute, decisions, orders, positions, trades and both accounts deep-equal between `main` and the branch.
(The live-state-copy row was run on `33fddca`, before the two evidence-only fixes in `f91ebc4`; the other two on `f91ebc4`.)

The replay leaves out `bot/run.mjs`'s network extras (learn sample, posture, miss report, instant pass), uses the capture-time
book and funding for every minute, and starts with an empty `state.seen`. The injected orders and positions are synthetic, to
force fills, stops, targets and partial legs on real bars.

### `bridge.py` on branch-produced states

Ruby's `bridge.py` (Python 3.14, `-I`) run on the replay's final branch states:

| State | Exit | PMR rows with `cycle_at` / `trade_vol_at_cycle` / `legs_json` | SMC rows with the same | max \|`leg_delta`\| |
| --- | --- | --- | --- | --- |
| Injected | 0 | 7 / 7 / 7 of 14 (the 7 new fills; older trades have no evidence) | 0 / 0 / 3 of 22 (positions opened before the run) | 6.1e-7 (PnL rounding) |
| Fresh desk | 1 (`cloud: null`, see section 6; CSVs written) | 1 / 1 / 1 of 1 | 2 / 2 / 2 of 2 | 1.1e-13 |

Before `f91ebc4`, SMC `trade_vol_at_cycle` was empty (0 of 2) because the bridge reads `tradeVolume`.

## 5. Before it goes live (Fred's actions, after merge only)

1. `DATA_TOKEN` (repo secret) must be allowed to create and push the `ruby-research` ref in `aster-desk-data` (contents: write).
   The cloud trader already writes `stocks-state` with it, so it most likely can.
2. The research workflow has never run on GitHub. It runs `node --test` first and exports only if the tests pass. Repo
   variables `DATA_REPO`, `DATA_BRANCH`, `RESEARCH_BRANCH` can override the defaults; the exporter refuses to write
   `stocks-state` or whatever `DATA_BRANCH` names. After merge, run it once by hand (Actions → research export → Run
   workflow) and check the `ruby-research` branch. Its log prints counts and the commit sha only (this repo is public).
3. GitHub's cron can be late or skipped. If exports lag, add a cron-job.org job that dispatches `research-export.yml`, like the
   existing cloud-trader job.
4. Grant ChatGPT's GitHub connector read access to `aster-desk-data`.

Merging also turns on the evidence pass in the live cloud trader and in every browser desk that loads the new code (both call
`cycle()` / `withSmc()` with evidence on by default), so evidence lands in `stocks-state` before the first research export. It
adds fields only; the replay above shows no change to trading.

## 6. Open items for Ruby (R75)

Bridge package (Ruby's code, not changed here):

- `windows.py`: `assert end % 300000 == 0` fails on SMC exits (exit times are `T − 1`), which stops the whole run.
- `windows.py`: a 429 / 418 from Aster is re-raised and all output is lost; back off and keep partial results instead.
- `market.py`: no retry; one timeout loses the batch.
- `bridge.py`: `markPriceKlines[0]` raises IndexError on an empty response.
- `bridge.py`: crashes with `TypeError` when `state.cloud` is null (`s['cloud']['run']`), after the CSVs are written and
  before `manifest.json`. A fresh desk starts with `cloud: null`, and a synced browser cycle can save a state before any cloud
  run; the exporter copies the state as it is.
- `bridge.py`: leg check tolerance `1e-7` vs the SMC core's dust rule (`1e-6 × qty0`); legs can differ by rounding.
- PMR and SMC ids can share a namespace in the bridge's leg key (low risk; SMC ids start with `smc|`).
- SMC volume is a 5m sum (`tradeVolume` = `tradeVolume5m`), PMR's a 1m bar's: compare per trader, not across.

Desk side:

- Book and spread are cycle-time (section 2). A per-minute book recorder would fix it.
- PMR evidence is keyed by trade id; a fill whose id already exists in the input state gets no evidence. Live, `state.seen`
  stops repeat ids, so this only showed up in the replay harness.
- Evidence starts from the merge: trades closed before it have no `paperEvidence` / `exitEvidence` / `paperExits`.
