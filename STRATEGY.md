# Strategy notes

## Idea

Two independent entry lanes share one book of at most 5 positions, one entry per coin for the whole run.

| | grad lane | scalp lane |
|---|---|---|
| Where | real SOL reserve 55–84 SOL (the curve is walking toward completion) | real SOL reserve 1.5–6 SOL (a shallow, young curve) |
| Tape (last 30 slots) | net inflow ≥ 2 SOL, ≥ 6 distinct buyers, last price ≥ 95% of window high | rise +30%…+80% from window open, ≥ 6 buyers, net inflow ≥ 1 SOL, top buyer ≤ 60% of buy SOL |
| Ticket | min(0.8 SOL, 95% of the 1%-of-reserve cap) | min(0.25 SOL, 95% of the cap) — in practice 0.014–0.057 SOL |
| Exit | +30% / −18% / 900 slots | +20% / −20% / 150 slots |
| Max open | 3 | 3 |

P&L for the exits is the position's sell value on the current curve, after 1.25% curve fees and the
tx fee, against its cost (fees included). Sells go out with max slippage so an exit is never refused.
The grad lane is checked first, so a deep curve never gets a scalp-sized ticket.

## Revision log (dev window, `grade-local --driver process`)

Draft (grad 0.5 SOL +30/−12/300, scalp +20/−12/150, scalp inflow 0.5, rise ≤ 150%): **+0.44 SOL**,
74 coins, DD 5.9%, 2x fees +0.11. Lane split: grad +0.42 (6 TP / 9 SL / 4 time), scalp +0.03
(16 TP / 31 SL / 9 time). Top-3 coins 34% of gains, −0.10 without them.

Weaknesses I read from that run:

1. Both lanes lost most trades to the stop: −12% sits inside the ordinary wobble right after a
   2-slot-latency fill, so good entries got shaken out.
2. The grad clock (300 slots) cut positions before +30% could arrive.
3. Scalp tickets are tiny (reserve cap), so the ~1.3%+ round-trip cost eats nearly the whole edge.
4. The result leaned on three coins.

What I tried, one change at a time (net PnL):

| Change | dev PnL | Verdict |
|---|---|---|
| grad TP 60% / hold 900 (ride to graduation), SL 12% | −0.53 | rejected: most grad coins fade, not graduate |
| grad TP 20% / hold 200 | +0.39 | no gain |
| grad buyers ≥ 8, inflow ≥ 3 | +0.43 | does not bind (same 20 coins) |
| grad near-high 98% + rise ≥ 3%; scalp near-high 90% + buyers ≥ 8 | +0.31 | rejected (scalp −0.05) |
| grad reserve floor 45 SOL | −0.22 | rejected: 45–55 SOL zone loses |
| grad reserve floor 65 SOL | −0.63 | rejected: entries too late |
| grad SL 8% | −0.14 | rejected |
| **grad SL 18%** | +0.50 | kept |
| **scalp SL 20%** | +0.56 | kept |
| scalp TP 30% / hold 250 | +0.53 | rejected |
| scalp reserve up to 12 SOL | −0.51 | rejected: 6–12 SOL band loses and crowds grad out |
| **scalp rise ≤ 80%** | +0.56 | kept as a guard (does not bind on dev) |
| **grad size up to 0.8 SOL** | +0.62 | kept |
| grad TP 40% (hold 300) | +0.32 | rejected |
| grad TP 25% | +0.51 | rejected (30% is the local best) |
| **scalp inflow ≥ 1 SOL** | +0.62 | kept as a guard (does not bind) |
| grad hold 450 | +0.77 | |
| grad hold 600 | +0.86 | |
| **grad hold 900** | **+1.09** | kept — no grad trade reaches the clock any more |
| grad TP 40% with hold 900 | +1.13 | rejected: more concentrated (−0.07 without top 3), lower 90% low |

## Entries I did not use, and why

- **Riding to graduation (hold until the CompleteEvent).** Tested directly (TP 60%, hold 900): on dev most
  55+ SOL curves fade back instead of completing, and the lane went to −0.55 SOL. Kept a fixed +30% TP.
- **Fresh-launch sniping (first slots after CreateEvent).** Not tested here. At a launch the real reserve
  is near 0, so the 1% cap allows only dust tickets that cannot clear the 0.01 SOL round-trip guardrail
  or the fixed tx fees; and creator-cluster dumps make it a separate rug-filter problem.
- **Mean reversion (buy the dip after a dump).** Not tested here. It fights exactly the flow signal both
  lanes rely on, and with a 1.3%+ round-trip cost it needs large bounces; out of scope for this session.
- **Mid-curve momentum (6–55 SOL).** Tested as the two band extensions above (6–12 for scalp, 45–55 for
  grad); both lost money, so the gap between the lanes is deliberate.
- **Pyramiding / adding to winners.** Not used: one entry per coin keeps the per-reply size cap simple
  and the run easy to audit.

## Robustness

`grade-local --stress` (20 block-rebuilt copies of the dev window) on the final parameters: median
−0.64 SOL, p10 −2.18, p90 +0.17; 15 of 20 copies lost money; the dev score is above all 20. The dev
number therefore leans on this window's coins. For comparison on the first 6 copies, the draft
parameters lost more (sum −2.04, 5/6 losing) than the revision (sum −1.48, 3/6 losing), so the
revision did not make robustness worse; the fragility belongs to the momentum approach itself.

## Determinism

No clock, no `Math.random`, no environment, no network. All state lives in insertion-ordered maps fed
by the batch stream. The lane report goes to stderr; stdout carries replies only. grade-local's two
executions match byte for byte (L1 regrade reproduced).
