// Two-lane pump.fun paper trader for agent-fun/replay/v2.
//
// Lane "grad": a curve that already holds a lot of real SOL is walking toward completion
// (graduation). If buying keeps flowing in from many wallets and the price sits at its recent high,
// ride it with a fixed-size ticket; completion closes the position at the final reserves, which is
// usually the best price the curve ever shows.
//
// Lane "scalp": a shallow curve whose price just jumped on broad buying (many wallets, no single
// wallet dominating, real net inflow). Take a small ticket and get out quickly.
//
// Both lanes exit mechanically: take-profit, stop-loss, or a hold-time limit, measured on the
// position's sell value after curve fees and the tx fee. One entry per coin over the whole run.
// Everything is a pure function of the batch stream: no clock, no randomness, no environment.

import type { Batch, BotState, Fill, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export type LaneName = 'grad' | 'scalp';

export interface Lane {
  name: LaneName;
  /** Real SOL reserve band at decision time. */
  minReserveSol: number;
  maxReserveSol: number;
  /** Buy SOL minus sell SOL over the window. */
  minNetInflowSol: number;
  /** Distinct buying wallets over the window. */
  minBuyers: number;
  /** Latest price / window high must be at least this. */
  minNearHigh: number;
  /** Latest price / window opening price - 1 must lie in [minRise, maxRise]. */
  minRise: number;
  maxRise: number;
  /** Largest single wallet's share of the window's buy SOL, at most. */
  maxTopBuyerShare: number;
  /** Ticket size in SOL (then clipped by the reserve cap). */
  sizeSol: number;
  takeProfit: number;
  stopLoss: number;
  maxHoldSlots: number;
  /** Most open tickets in this lane at once. */
  maxOpen: number;
  buySlippageBps: number;
}

export interface Config {
  windowSlots: number;
  /** Share of the per-reply size cap (1% of real reserve) we allow ourselves to use. */
  capUse: number;
  /** Below this a ticket is not worth its fees, and it would not count as a guardrail round trip. */
  minOrderSol: number;
  maxOpenTotal: number;
  /** Lanes in priority order. */
  lanes: Lane[];
}

// Revised after the first grade-local (draft: grad 0.5 SOL +30%/-12%/300 slots, scalp +20%/-12%/150
// slots, dev +0.44 SOL). Both lanes were losing most trades to a stop that sat inside ordinary
// post-entry noise, and grad positions were cut by the clock before their +30% could arrive. The
// stops were widened, the grad hold lengthened, the grad ticket raised to whatever the 95%-of-cap
// rule allows up to 0.8 SOL, and the scalp entry asks for 1 SOL net inflow and at most +80% rise.
// Every change was checked with grade-local on the dev window (see STRATEGY.md for the full log).
export const CONFIG: Config = {
  windowSlots: 30,
  capUse: 0.95,
  minOrderSol: 0.0105,
  maxOpenTotal: 5,
  lanes: [
    {
      name: 'grad',
      minReserveSol: 55,
      maxReserveSol: 84,
      minNetInflowSol: 2,
      minBuyers: 6,
      minNearHigh: 0.95,
      minRise: -1,
      maxRise: 1e9,
      maxTopBuyerShare: 1,
      sizeSol: 0.8,
      takeProfit: 0.3,
      stopLoss: 0.18,
      maxHoldSlots: 900,
      maxOpen: 3,
      buySlippageBps: 1500,
    },
    {
      name: 'scalp',
      minReserveSol: 1.5,
      maxReserveSol: 6,
      minNetInflowSol: 1,
      minBuyers: 6,
      minNearHigh: 0,
      minRise: 0.3,
      maxRise: 0.8,
      maxTopBuyerShare: 0.6,
      sizeSol: 0.25,
      takeProfit: 0.2,
      stopLoss: 0.2,
      maxHoldSlots: 150,
      maxOpen: 3,
      buySlippageBps: 2000,
    },
  ],
};

const LAMPORTS = 1_000_000_000;

interface Print {
  slot: number;
  isBuy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface Tape {
  prints: Print[];
  /** Price of the newest trade that has slid out of the window (the window's opening price). */
  anchor: number;
}

interface WindowView {
  buySol: number;
  sellSol: number;
  buyers: number;
  topBuyerSol: number;
  open: number;
  high: number;
  last: number;
}

interface Ticket {
  lane: Lane;
  decidedSlot: number;
  /** Slot the buy filled at; -1 while in flight. */
  openedSlot: number;
  selling: boolean;
  /** Once triggered, keep liquidating even if the signal disappears after a failed sell. */
  exitReason: 'tp' | 'sl' | 'time' | null;
}

interface LaneStats {
  entries: number;
  wins: number;
  spent: number;
  received: number;
  exitTp: number;
  exitSl: number;
  exitTime: number;
  exitComplete: number;
}

export class TwoLaneTrader {
  readonly cfg: Config;
  readonly tapes = new Map<Pubkey, Tape>();
  readonly curveFees = new Map<Pubkey, { protocol: bigint; creator: bigint }>();
  readonly tickets = new Map<Pubkey, Ticket>();
  /** Coins that already got their one entry. */
  readonly used = new Set<Pubkey>();
  /** Per-coin SOL ledger (lamports) for the end-of-run report. */
  readonly ledger = new Map<Pubkey, { lane: LaneName; spent: number; received: number }>();
  readonly stats = new Map<LaneName, LaneStats>();

  constructor(cfg: Config = CONFIG) {
    this.cfg = cfg;
    for (const lane of cfg.lanes) {
      this.stats.set(lane.name, { entries: 0, wins: 0, spent: 0, received: 0, exitTp: 0, exitSl: 0, exitTime: 0, exitComplete: 0 });
    }
  }

  onBatch(state: BotState, batch: Batch): OrderInput[] {
    const now = batch.slot;
    for (const f of batch.fills) this.#absorbFill(state, f);
    const active = this.#absorbEvents(batch, now);

    const orders: OrderInput[] = [];
    const maxOrders = state.hello.caps.max_orders_per_batch;
    const txFee = state.txFeeLamports();
    const fallbackFees = {
      protocol: BigInt(state.hello.fees.protocol_bps_fallback),
      creator: BigInt(state.hello.fees.creator_bps_fallback),
    };

    // Exits get order-cap priority. A slot is not reusable until the account confirms the close.
    for (const [mint, t] of this.tickets) {
      if (orders.length >= maxOrders) break;
      const pos = state.positions.get(mint);
      const inFlight = this.#hasPending(state, mint);
      if (pos === undefined) {
        // Nothing held and nothing in flight: the ticket is over (sold, closed by completion, or never filled).
        if (!inFlight) this.tickets.delete(mint);
        continue;
      }
      if (t.openedSlot < 0 || t.selling || inFlight) continue;
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      const tokens = pos.token_amount;
      // Marks include our cumulative impact. The SDK applies events after marks, so an
      // active coin's curve may otherwise be overwritten with the unshifted market tape.
      const mark = batch.marks.find((m) => m.mint === mint && m.slot >= curve.reserves_slot);
      const vt = mark === undefined ? curve.virtual_token_reserves : BigInt(mark.virtual_token_reserves);
      const vq = mark === undefined ? curve.virtual_quote_reserves : BigInt(mark.virtual_quote_reserves);
      const rq = mark === undefined ? curve.real_quote_reserves : BigInt(mark.real_quote_reserves);
      const raw = (tokens * vq) / (vt + tokens);
      const gross = raw < rq ? raw : rq;
      const observedFees = this.curveFees.get(mint);
      const fees = observedFees !== undefined && observedFees.protocol > 0n ? observedFees : fallbackFees;
      // The harness rounds each fee up separately, and values at the last trade's bps.
      const fee = (gross * fees.protocol + 9_999n) / 10_000n;
      const creatorFee = (gross * fees.creator + 9_999n) / 10_000n;
      const value = Math.max(0, Number(gross - fee - creatorFee - txFee));
      const ledger = this.ledger.get(mint)!;
      const pnl = (value + ledger.received) / ledger.spent - 1;
      if (t.exitReason === null) {
        if (pnl >= t.lane.takeProfit) t.exitReason = 'tp';
        else if (pnl <= -t.lane.stopLoss) t.exitReason = 'sl';
        else if (now - t.openedSlot >= t.lane.maxHoldSlots) t.exitReason = 'time';
        if (t.exitReason === null) continue;
        const s = this.stats.get(t.lane.name)!;
        if (t.exitReason === 'tp') s.exitTp++;
        else if (t.exitReason === 'sl') s.exitSl++;
        else s.exitTime++;
      }
      // Slippage cannot bypass the harness's real-reserve check. If liquidity drained,
      // sell a reserve-backed slice and keep the exit intent for the remaining tokens.
      let sellTokens = tokens;
      if (raw > rq) {
        const backed = (rq * vt) / (vq - rq);
        sellTokens = backed < tokens ? backed : tokens;
      }
      if (sellTokens <= 0n) continue; // No liquidity: wait for replenishment or the harness close.
      t.selling = true;
      orders.push({ side: 'sell', mint, token_amount: sellTokens, max_slippage_bps: 10_000 });
    }

    // Entries: only coins that traded on this slot can show a fresh signal.
    // Reserve fees for this reply's exits as well as one buy; pending fees are already deducted.
    let free = Number(state.freeCashLamports() - txFee * BigInt(orders.length + 1));
    let committed = state.committedPositionCount();
    for (const mint of active) {
      if (orders.length >= maxOrders || committed >= this.cfg.maxOpenTotal) break;
      if (this.used.has(mint) || this.tickets.has(mint) || state.positions.has(mint)) continue;
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      const reserveSol = Number(curve.real_quote_reserves) / LAMPORTS;
      const view = this.#window(mint, now);
      if (view === null) continue;
      const lane = this.#pickLane(reserveSol, view);
      if (lane === null) continue;
      const capLamports = Number(state.maxBuyLamports(mint)) * this.cfg.capUse;
      const lamports = Math.floor(Math.min(lane.sizeSol * LAMPORTS, capLamports, free));
      if (lamports < this.cfg.minOrderSol * LAMPORTS) continue;
      orders.push({ side: 'buy', mint, quote_lamports: BigInt(lamports), max_slippage_bps: lane.buySlippageBps });
      this.used.add(mint);
      this.tickets.set(mint, { lane, decidedSlot: now, openedSlot: -1, selling: false, exitReason: null });
      this.ledger.set(mint, { lane: lane.name, spent: 0, received: 0 });
      this.stats.get(lane.name)!.entries++;
      free -= lamports + Number(txFee);
      committed++;
    }
    return orders;
  }

  report(): string {
    const lines: string[] = [];
    const totals = new Map([...this.stats].map(([name, s]) => [name, { ...s }]));
    for (const l of this.ledger.values()) {
      if (l.spent === 0) continue;
      const s = totals.get(l.lane)!;
      s.spent += l.spent;
      s.received += l.received;
      if (l.received > l.spent) s.wins++;
    }
    for (const [name, s] of totals) {
      const pnl = (s.received - s.spent) / LAMPORTS;
      lines.push(
        `${name}: entries=${s.entries} wins=${s.wins} spent=${(s.spent / LAMPORTS).toFixed(3)} pnl=${pnl.toFixed(4)} ` +
          `tp=${s.exitTp} sl=${s.exitSl} time=${s.exitTime} complete=${s.exitComplete}`,
      );
    }
    return lines.join('\n');
  }

  #absorbFill(state: BotState, f: Fill): void {
    const t = this.tickets.get(f.mint);
    const l = this.ledger.get(f.mint);
    if (f.status === 'filled' && l !== undefined) {
      // Filled quote amounts include curve fees, but NOT the separately charged tx fee.
      if (f.side === 'buy') l.spent += Number(f.quote_lamports) + Number(f.tx_fee_lamports);
      else l.received += Number(f.quote_lamports) - Number(f.tx_fee_lamports);
    }
    if (l !== undefined) {
      // Tx fees of failed orders are a cost too.
      if (f.status === 'failed') l.spent += Number(f.tx_fee_lamports);
    }
    if (t === undefined) return;
    if (f.side === 'buy') {
      if (f.status === 'filled') t.openedSlot = f.slot;
      else if (!state.positions.has(f.mint)) this.tickets.delete(f.mint);
      return;
    }
    if (f.client_id.startsWith('_complete')) this.stats.get(t.lane.name)!.exitComplete++;
    // Failed/rejected sells and successful partial sells retain the exit intent.
    // Pending orders still prevent duplicate submissions; the account decides when we are flat.
    t.selling = false;
  }

  /** Fold the slot's trades into the tapes; returns the mints that traded, in first-trade order. */
  #absorbEvents(batch: Batch, now: number): Pubkey[] {
    const active: Pubkey[] = [];
    const seen = new Set<Pubkey>();
    for (const e of batch.events) {
      if (e.event !== 'TradeEvent') continue;
      this.curveFees.set(e.mint, { protocol: BigInt(e.fee_basis_points), creator: BigInt(e.creator_fee_basis_points) });
      let tape = this.tapes.get(e.mint);
      if (tape === undefined) {
        tape = { prints: [], anchor: 0 };
        this.tapes.set(e.mint, tape);
      }
      const vt = Number(e.virtual_token_reserves);
      const price = vt > 0 ? Number(e.virtual_quote_reserves) / vt : 0;
      tape.prints.push({ slot: e.slot, isBuy: e.is_buy, sol: Number(e.sol_amount) / LAMPORTS, user: e.user, price });
      if (!seen.has(e.mint)) {
        seen.add(e.mint);
        active.push(e.mint);
      }
    }
    const horizon = now - this.cfg.windowSlots;
    for (const mint of active) {
      const tape = this.tapes.get(mint)!;
      let cut = 0;
      while (cut < tape.prints.length && tape.prints[cut]!.slot <= horizon) cut++;
      if (cut > 0) {
        tape.anchor = tape.prints[cut - 1]!.price;
        tape.prints.splice(0, cut);
      }
    }
    return active;
  }

  #window(mint: Pubkey, now: number): WindowView | null {
    const tape = this.tapes.get(mint);
    if (tape === undefined) return null;
    const horizon = now - this.cfg.windowSlots;
    const perBuyer = new Map<string, number>();
    let buySol = 0;
    let sellSol = 0;
    let open = tape.anchor;
    let high = 0;
    let last = 0;
    for (const p of tape.prints) {
      if (p.slot <= horizon) continue;
      if (open <= 0) open = p.price;
      if (p.isBuy) {
        buySol += p.sol;
        perBuyer.set(p.user, (perBuyer.get(p.user) ?? 0) + p.sol);
      } else {
        sellSol += p.sol;
      }
      if (p.price > high) high = p.price;
      last = p.price;
    }
    if (last <= 0 || open <= 0) return null;
    let topBuyerSol = 0;
    for (const v of perBuyer.values()) if (v > topBuyerSol) topBuyerSol = v;
    return { buySol, sellSol, buyers: perBuyer.size, topBuyerSol, open, high, last };
  }

  #pickLane(reserveSol: number, v: WindowView): Lane | null {
    for (const lane of this.cfg.lanes) {
      if (reserveSol < lane.minReserveSol || reserveSol > lane.maxReserveSol) continue;
      if (this.#openIn(lane.name) >= lane.maxOpen) continue;
      if (v.buySol - v.sellSol < lane.minNetInflowSol) continue;
      if (v.buyers < lane.minBuyers) continue;
      if (v.last < v.high * lane.minNearHigh) continue;
      const rise = v.last / v.open - 1;
      if (rise < lane.minRise || rise > lane.maxRise) continue;
      if (v.buySol > 0 && v.topBuyerSol / v.buySol > lane.maxTopBuyerShare) continue;
      return lane;
    }
    return null;
  }

  #openIn(name: LaneName): number {
    let n = 0;
    for (const t of this.tickets.values()) if (t.lane.name === name) n++;
    return n;
  }

  #hasPending(state: BotState, mint: Pubkey): boolean {
    for (const p of state.pending.values()) if (p.order.mint === mint) return true;
    return false;
  }
}
