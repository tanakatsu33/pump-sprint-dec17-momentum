# pump-sprint-dec17-momentum

[![make.fun bounty](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/tanakatsu33/pump-sprint-dec17-momentum/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/tanakatsu33/pump-sprint-dec17-momentum/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123)

A deterministic TypeScript paper trader with two entry lanes. It rides curves near graduation (55+ SOL real reserve) that show steady multi-wallet inflow at their recent high. It also scalps shallow curves (1.5–6 SOL) that just jumped on broad buying. Every position exits mechanically on take-profit, stop-loss or a hold-time limit.

Built by **tanakatsu33** for [Pump.fun 6H Paper Sprint (Dec 17): Free Entry, Top 10 Paid](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123). Paper money only; no real transactions, keys, dependencies, network access or install step.

Join make.fun with referral code **`4vfvf04g`**.

## Run it

Grade it locally with the competition kit, from this folder:

```sh
~/workspace/tools/node22/bin/node ~/workspace/makefun/pumpdec17-kit/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123-kit/cli/makefun.mjs grade-local --kit ~/workspace/makefun/pumpdec17-kit/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123-kit --bot . --driver process
```

The grader uses the committed `HEAD`; add `--worktree` for uncommitted edits and `--stress --stress-jobs 2` for the 20-copy robustness check (about 17 minutes).

The bot runs as `node main.ts` on Node 22.18+. It speaks agent-fun/replay/v2 over stdin/stdout: a `hello`, then one `batch` per slot (events, marks, fills, account), each answered with one reply carrying that slot's `orders`, then `done`. The wire format is handled by `vendor/makefun-bot.ts`, a byte-for-byte copy of the kit's `sdk/ts/makefun-bot.ts`. The strategy is in `strategy.ts`, and a per-lane report is printed to stderr at the end.

## Adopted parameters

| | grad lane | scalp lane |
|---|---|---|
| Real SOL reserve | 55–84 | 1.5–6 |
| Tape window | 30 slots | 30 slots |
| Net inflow | ≥ 2 SOL | ≥ 1 SOL |
| Distinct buyers | ≥ 6 | ≥ 6 |
| Price filter | last ≥ 95% of window high | rise +30%…+80% from window open |
| Top buyer share | — | ≤ 60% of buy SOL |
| Ticket | min(0.8 SOL, 95% of the 1%-of-reserve cap) | min(0.25 SOL, 95% of the cap) |
| Take-profit / stop-loss / max hold | +30% / −18% / 900 slots | +20% / −20% / 150 slots |
| Max open | 3 | 3 |

There are 5 positions at most in total, and one entry per coin for the run. The full revision log and the reasons for the entries I left out are in [STRATEGY.md](STRATEGY.md).

## Dev results (grade-local, commit d6a826c)

| Metric | Value |
|---|---|
| Net PnL | **+1.093 SOL** (return +10.9%) |
| 90% bootstrap interval | −0.445 … +2.613 SOL |
| Coins with a ≥ 0.01 SOL round trip | 74 (148 fills, win rate 50%) |
| Max drawdown | 8.5% |
| Net PnL at 2x fees | +0.726 SOL |
| Top 3 coins | 23% of gains; +0.47 SOL without them |
| Lane split | grad +1.01 SOL (20 entries, 13 TP / 6 SL), scalp +0.10 SOL (56 entries) |
| Determinism | two executions byte-identical (L1 regrade reproduced) |
| `--stress` (20 rebuilt copies) | median −0.64, p10 −2.18, p90 +0.17 SOL; 15/20 lost money; dev above 20/20 |

The draft parameters scored +0.44 SOL. The stress run warns that the dev score leans on this window's coins. On the same copies the draft lost more than the revision, so the fragility comes from the momentum approach itself rather than from the tuning. Treat the dev number as optimistic.

MIT licensed. Nothing in this repository submits to make.fun.
