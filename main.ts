// Entrypoint: the grader runs `node main.ts`, feeding hello / batch / done lines on stdin and reading
// one reply (the orders for that slot) per batch from stdout. The vendored shim owns the wire; the
// two-lane trader in strategy.ts decides the orders. The lane report goes to stderr only.

import { runBot } from './vendor/makefun-bot.ts';
import { TwoLaneTrader } from './strategy.ts';

const trader = new TwoLaneTrader();

await runBot({
  onBatch: (state, batch) => trader.onBatch(state, batch),
  onDone: () => {
    console.error(trader.report());
  },
});
