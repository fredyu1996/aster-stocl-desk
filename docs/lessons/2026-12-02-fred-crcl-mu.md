# Fred's trades, 2026-12-01 → 12-02: CRCL long (stopped, then up) and MU long (missed by the FVG top)

Source: live state `stocks-state` (Fred's plans and marks), Aster mark-price klines (15m / 1h), read 2026-12-02 ~17:10 UTC.
Fred (2026-12-02): 「記低CRCL long 果個trade, 分析點解會SL左先升番上去, 同埋MU果個long, 掂到FVG 既頂佢就升上去target」.

## CRCL long — plan `g1t39svo-gn0qxbpu-38qp1my1`, lost −1.08R

| | Price | Time (UTC) |
|---|---|---|
| Entry (his mark) | 49.55 | drawn 12-01 19:26 on the 15m 19:00 bar |
| Fill (market, within 0.1 %) | 49.63 | 12-01 20:07 |
| SL | 48.69 | hit 12-02 03:19 |
| Target | 53.41 | not reached |
| Low after the stop | **48.01** | 12-02 10:45 |
| High after the stop | **51.39** | 12-02 16:00 (first 15m close back above the fill 14:30) |

His other marks: fib (bull) A 47.34 → B 52.29 (0.5 = 49.82, 0.618 = 49.23, **0.79 = 48.38**), liquidity (SSL) 47.90, 1h ATR at fill ≈ 0.72.

What happened:
1. The SL (48.69) sat just under the obvious 15m swing lows 48.89 (12-01 22:45) and 48.87 (12-02 02:00): a resting-stop pool. Price ran it at 03:19 (low 48.44) and kept going.
2. The real low came at 48.01 — below his own fib 0.79 (48.38) and above his SSL mark 47.90. That is the liquidity he had drawn, almost reached, then reversed to 51.39 (+3.4 ATR from the low).
3. So the trade idea (long from the 0.5–0.79 retracement, target the 52.29 high) was right in direction; the stop was inside the zone his own fib said price could reach.

Lessons:
- **SL inside the fib 0.79 / above the marked SSL = inside the sweep.** For a fib-retracement long, put the stop beyond 0.79 *and* beyond the next marked liquidity (here below 47.90), or take a smaller position.
- **Or wait for the sweep:** enter after price takes the swing lows / reaches 0.79 and a 15m MSS back up (here the 14:00–14:45 15m move from 48.17 to 50.99), with the stop under the sweep low (48.01).
- Desk review terms: stop distance 0.94 ATR (49.63 → 48.69); price went 0.94 ATR past the stop (48.69 → 48.01) before reversing; target not reached within 24 h, so the review will not call it a stop hunt (it needs the target hit). The lesson above is the "stop inside the swept liquidity" case.

## MU long — plan `51gu02db-laweq6mo-g50smv4o`, still pending (never filled)

| | Price | Time (UTC) |
|---|---|---|
| 15m FVG (bull) | 696.54 – 705.02 | 12-01 15:15–15:45 |
| Entry (his mark, inside the FVG) | 699.98 | drawn 12-01 19:23 |
| SL | 688.26 | (below the SSL mark 689.78) |
| Target | 755.06 | |
| Deepest pullback after drawing | **703.93** | 12-02 11:15 |
| High afterwards | **760.59** | 12-02 14:45 — target reached |

What happened: price came back to the FVG, tapped 703.93 — inside the top of the gap (705.02), 0.56 % above his entry — and left for the target. The 0.1 % near-entry rule did not fill it (0.56 %).

Lessons:
- **Strong FVGs often hold at the near edge (top for a long).** An entry at the FVG top (705) with the same stop: risk 16.8, reward 50.0 → R:R ≈ 3.0, filled.
- **Scale in:** part at the FVG top, part at the midpoint, so a shallow tap still catches the move.
- If the plan should count "tapped the zone and went to target" as a missed fill, the Past-setup flow records it (save it as a Past setup on the 11:15 bar).

## For the trading agents (record only until Fred approves a rule)

- PMR enters at the 5m FVG **midpoint**; SMC rejects entries "at the edge of the zone". MU is a case where the edge held and the midpoint never filled — worth measuring how often that happens before changing either rule.
- CRCL is a case where a stop just under obvious swing lows was swept; measure the fraction of losing stops that sit within ~0.5 ATR under a confirmed swing low.
