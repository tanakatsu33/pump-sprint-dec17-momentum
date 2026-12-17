# Adversarial review

Authority: kit `RULES.txt`, `competition.yaml`, SDK and the simulator implementation embedded in
`cli/makefun.mjs` (`feesFor`, `closeQuote`, `resolve`, `finish`). No submission performed.

## Confirmed bugs fixed

- **Exit cancellation after failed/rejected sells.** Previously only `selling` was reset; if TP/SL
  disappeared before the next batch, no retry occurred. Exit intent now remains latched until flat.
  A max-hold exit was already bounded by the clock, but could retain the position until then.
- **Liquidity rejection loop.** `resolve` rejects sells whose gross quote exceeds real quote
  reserves, even with 10,000 bps slippage. Now size a backed slice using
  `floor(rq * vt / (vq - rq))` when necessary, and resume selling after partial fills. Zero liquidity
  still cannot be sold. Liquidity may disappear during latency; rejection then retains intent.
- **Exit marks overwritten by raw events.** SDK applies marks, then events. Marks contain the bot's
  cumulative impact; same-slot TradeEvents do not. Exit valuation now prefers fresh marks without
  modifying the vendored SDK. New-coin entries are unaffected by own prior impact (one entry/coin).
- **Incorrect valuation/accounting.** Filled quote amounts do not include fixed transaction fees;
  position cost excludes the buy tx fee. Ticket accounting now includes them and failed tx costs.
  Valuation caps at real reserves and uses the last observed protocol/creator rates with separate
  ceiling rounding, matching `closeQuote`, instead of always using the combined fallback rate.
- **Cash reservation.** New buys now reserve fixed fees for all same-reply exits, not just a fixed
  two-fee allowance. Pending fees were already reserved correctly by the SDK.
- **Diagnostic report.** Calling `report()` twice no longer doubles accumulated totals. Reports
  still omit end-of-replay resolutions that the protocol never sends as fills; grader totals win.

These are correctness fixes, not additional parameter fitting. No claim that they improve expected
returns. The profit reduction after correcting valuation is retained rather than optimizing around
mispriced exit signals.

## Protocol and guardrails

No malformed hello/batch/orders handling found: the SDK accepts hello (no reply required), emits
one `reply` with matching `seq` per batch, serializes amounts as u64 strings, assigns unique IDs,
and sends no reply to done. Stdout contains replies only. At most 16 orders/batch.

Buys use 95% of the SDK's decision-time 1%-of-real-reserve cap, one buy per mint/reply. The 1% cap
is a BUY spend cap, not a sell-token cap; sells additionally need gross backing by real reserves.
Position accounting correctly unions held mints and pending BUY mints; pending sells do not free
slots. New orders in the current reply increment the count locally. Both lane limits are 3 and
the global limit is 5. Cash starts at the hello's 10 SOL, with no shorts/leverage or external funds.

**Not guaranteed:** at least 20 coins with qualifying round trips and maximum DD ≤50% on final data.
Minimum order 0.0105 SOL only helps the buy-size test, not successful fills or completed round trips.
A failed buy permanently consumes that mint's entry opportunity. There is no account high-water
DD circuit breaker. A small simultaneous book limits instantaneous exposure, not repeated losses.
These remain strategy risks; no speculative minimum-activity or DD policy was added.

Completion is not a deadlock: simulator force-closes held positions before emitting that batch and
rejects pending orders on completed mints. The account removes the holding; ticket cleanup follows.
Final replay flattening/writeoff is also harness-owned. A forced close may realize a large loss.

## Parameters and economic risks

- Curve fees are 1.25% PER SIDE at fallback, not ~1.3% round trip. At unchanged reserves, exact-in
  buying then selling loses about 2.47% plus 0.000210 SOL fixed fees (and own impact/rounding).
  Scalp tickets of 0.01425–0.057 SOL therefore need roughly 2.84–3.94% just to break even.
- A historical +30–80% rise is not a forecast of further upside. Scalp permits price far below its
  window high (`minNearHigh=0`); grad permits any rise and any top-buyer concentration. Six distinct
  wallets are not six independent actors. The 30-slot window anchor may predate the window after
  inactivity; there is no fresh-history requirement. None proves a positive net edge.
- Buy slippage of 15%/20% tolerates a large output deterioration relative to +30%/+20% profit targets.
  Two-slot adverse selection, unrestricted sell slippage and gapping invalidate nominal SL bounds.
- Sizes are not obviously excessive for pure curve impact: roughly 1.2–1.4% marginal price lift on
  grad and 0.09–0.31% on scalp at entry-band endpoints, using vq≈real SOL+30 SOL. Average execution
  impact is smaller, but is not zero. Scalp's configured 0.25 SOL ticket never binds in its band;
  actual size follows the reserve cap. Reducing size has not been validated as an improvement.
- Dev tuning and its historical bootstrap interval crossing zero do not establish out-of-sample
  profitability. The old 20-copy stress result (15 losing) remains a major warning, not evidence
  that any revised version is robust. No new stress run was performed during this review.

## Measurements

`grade-local --driver process`, Node 22.18.0, same verified 128,058-event dev dataset:

| Version | Net SOL | 2x fees SOL | Qualifying coins | DD | Fills | Rejected/failed |
|---|---:|---:|---:|---:|---:|---:|
| Baseline HEAD 6d81573 | 1.092711011 | 0.726327061 | 74 | 8.5206265% | 148 | 1/2 |
| Exit/accounting fixes, before impact/observed-fee fix | 1.097157760 | 0.730556416 | 74 | 8.5047006% | 150 | 1/1 |
| All fixes | 1.046871754 | 0.681403306 | 74 | 8.5386321% | 148 | 1/4 |

All three passed trading guardrails, matched two executions, and reproduced L1 byte-for-byte.
Final action log SHA256: `5c9baa0a1881fd82782c4cf88ea3470a9f47625fc3e1ad8872803f9b1520e9ea`.
No clock, randomness, environment, external code loading or network dependence in runtime code.

Limits of validation: grade-local is an integration replay, not targeted fault-injection coverage;
zero-reserve/partial-sell and disappearing-signal reasoning was checked against simulator branches.
`chain_warnings` and `fee_fallback` remain. Process-driver Node/image differs from the server, so
result SHA256 equality with server is not expected. Local `no_transcripts`/unpriced status is not a
strategy guardrail failure; transcript eligibility has not been checked or submitted here.
