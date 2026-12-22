# R74 research bridge — design (2026-12-21)

Fred, 2026-12-21: integrate Ruby's (ChatGPT) R74 Claude Bridge into this desk. Keep both traders, their
strategies, risk, paper accounts and history unchanged; record fill evidence; give Ruby a private,
read-only research channel; PR first, no change to the running system until Fred says "merge".
Paper only.

## 1. Fill evidence (record only)

Nothing here is read by any trading code: no gate, size, fill, stop, target or exit may change.
Every new field is absent → null when its data is missing; never 0 for "unknown".

### PMR Trader (`core/desk.mjs`)

One record-only pass at the end of `cycle()` (`recordEvidence`), after all fills / exits of the cycle:

- A position or trade whose id was not in the input state (new fill this cycle) and has no
  `paperEvidence` gets
  `paperEvidence = { cycleAt, source, barEnd, fillPrice, requested, tradeVolume, tradeQuoteVolume, tradeTakerBuy, tradePrice, markPrice, book, spreadPct, markAtCycle }`
  - `barEnd` = `entryAt` (the fill bar's close time; bars carry `t` = open + 1 min, `core/aster.mjs`).
  - `trade*` from `market.tradeBars[symbol]` bar with `t === entryAt` (`v`, `q`, `tb`, `c`), else null.
  - `markPrice` = close of the mark 1m bar at `entryAt` when `market.pmrSource === 'mark'` (`market.bars`), else null.
  - `book` = `market.book[symbol]` `{ bid, ask, t }` and `spreadPct` = (ask − bid) / mid × 100: the
    **cycle-time** book, not the fill minute's (Aster has no historical book). `markAtCycle` = `market.funding[symbol].mark`.
- A trade that closed this cycle (id not in input `trades`) and has no `exitEvidence` gets
  `exitEvidence = { cycleAt, barEnd: exitAt, exitPrice, tradeVolume, tradeQuoteVolume, tradePrice, markPrice, book, spreadPct, markAtCycle }`.
- The PMR Trader has one exit per trade (no partials); `paperExits` = `[[exitAt, exit, reason, qty]]` for
  the bridge's shape.

### SMC Trader (`core/smc.mjs`; `vendor/smc-core.js` untouched, invariant 9)

The vendor already stores each exit leg's quantity (`p.exits.push({ t, px, q, why })`) but its log entry
maps only `[t, px, why]`. The harness in `makeCore` keeps a reference to each open position's `exits`
array (registered on every `walk` / `step`) and, when `H.step` splices `SM.log`, attaches the full legs to
the closed entry. `smcTrade` then sets
`paperExits = [[t, px, why, q], ...]` (null when the legs are unknown, e.g. a position opened before this
change), plus `paperEvidence` for the entry (5m fill: `tradeVolume` = sum of traded 1m `v` over the 5m bar
ending at `entryAt`, `tradePrice` = traded 1m close at `entryAt`, `markPrice` as above when mark bars are
loaded, cycle-time book / spread) and `exitEvidence` for the final exit. Ruby's `record_only.patch` edit to
`vendor/smc-core.js` is **not** applied.

### Amendments after Ruby's review (Codex, 2026-12-21)

- Every evidence pass is wrapped in try/catch: a recorder error is stored (`state.evidenceError`,
  `smc.evidenceError`) and never aborts `cycle()`, the SMC writeback or the save.
- The vendor's `exits` arrays and position objects are never mutated; legs are copied out. Positions
  restored from saved state already carry `{ t, px, q, why }` legs, so they are not "unknown".
- SMC evidence keeps the event time and the candle end apart (`eventAt`, `barEnd`); `tradeVolume5m`
  needs all five traded minutes (else null) and is the pre-entry closed candle's volume. SMC entry
  evidence is captured when the position opens and carried to the closed trade.
- Mark bars come from whichever series is mark (`pmrSource` / `smcSource`). `tb` is taker-buy **quote**
  volume (`tradeTakerBuyQuote`). The raw fill-minute bars are kept (`tradeBar`, `markBar`). A full
  minute's volume can include activity after the limit was touched.
- Research manifest: per-table oldest / newest row time and counts still in the live state, the previous
  export time (cap gaps are visible), source sha, cloud run and a cfg snapshot. Snapshots carry
  `source_sha`. `missed.json` marks a setup whose evaluation is still partial as `pending`.

## 2. Ruby research channel (private data repo)

- Repo `fredyu1996/aster-desk-data` (private), new branch **`ruby-research`**, normal history (one commit
  per export, parent = previous head, no force). `stocks-state` is only read (GET), never written.
- Driver `bot/research.mjs` (+ `core/research.mjs`), workflow `.github/workflows/research-export.yml`:
  every 6 h + `workflow_dispatch`, `node --test` first, secret `DATA_TOKEN`, vars `DATA_REPO`, `DATA_BRANCH`,
  `RESEARCH_BRANCH` (default `ruby-research`). Logs print counts and the commit sha only (Actions logs of
  this public repo are public). No artifact upload. Local mode: `STATE_IN=… RESEARCH_OUT=dir`.
- Layout (all JSON, UTC days):
  - `days/YYYY-MM-DD/pmr_trades.json`, `smc_trades.json` (closed trades by `exitAt` day, key `id`),
    `decisions.json` (both traders, by decision time, key model + id/symbol + t + status),
    `signals.json` (`state.setups` by `seenAt` day, key `id`, latest copy wins so evaluations update),
    `missed.json` (derived: declined / no-fill decisions and setups never traded),
    `accounts.json` (one snapshot per export run: equity, cash, open, pending, per trader),
    `manifest.json` (source state blob sha, cloud run, counts, sha256 per file).
  - `snapshots/YYYY-MM-DD/stock-desk-state.json`: the last state of that day (Ruby can run R74
    `bridge.py` on it).
  - `README.md`: schema of every file.
- Merge rule: read the existing day file, upsert by key, never drop a row the live state has already
  capped away. History is never overwritten: each day has its own folder and git keeps every version.
- ChatGPT read access: Fred grants ChatGPT's GitHub connector access to `aster-desk-data`. GitHub grants
  repo-level access, so it also sees `stocks-state` (same private data). No token is created here.

## 3. Verification

- `npm test` (203 before) all green, plus tests for each new field and the export merge.
- Replay (`tools/r74-replay.mjs`): the same state + the same captured market through `main` and this
  branch; decisions, orders, positions, trades and balances identical once the new fields are removed.
- `bridge.py` (R74) runs on a replayed state with the new fields.
- Report: `R74_INTEGRATION_REPORT.md`.
