import { z } from "zod";
import type { DB } from "../db/db.js";
import { all, get, run, tx } from "../db/db.js";
import { D, Decimal, cents, cost6, px } from "../lib/money.js";
import { bad, conflict, notFound, AppError } from "../lib/errors.js";
import { uid } from "../lib/ids.js";
import type { Quote } from "../market/types.js";
import { nyParts } from "../market/calendar.js";
import { classify, parseOcc } from "../market/instruments.js";

/**
 * Multi-asset rules. Prices stay in the instrument's own currency and per-share terms (an option premium
 * of 3.10 means $3.10 per share), exactly as a broker shows them; cash always moves in the account's USD:
 *     cash = quantity × price × fxToUsd × multiplier          ("factor" = fxToUsd × multiplier)
 * Position cost basis (avg_cost) is stored in USD per unit, so P&L is in USD and includes FX moves.
 */
const factorOf = (q: Pick<Quote, "fxToUsd" | "multiplier">) => D(q.fxToUsd ?? "1").mul(q.multiplier ?? 1);
/** Crypto trades in fractions (8 decimals); everything else in whole shares/contracts. */
const QTY_DP = (symbol: string) => (classify(symbol) === "crypto" ? 8 : 0);

/** Everything the engine needs from the outside world — injectable for tests. */
export interface PriceSource {
  quote(symbol: string): Promise<Quote | null>;
  liquidity(symbol: string): number;
  session(): { tradingOpen: boolean };
  security(symbol: string): { symbol: string; tradable: number; sector?: string | null } | undefined;
  /** Register world stocks / crypto / option contracts in the security master on first use. */
  prepare?(symbol: string): Promise<void>;
}

export interface EngineOptions {
  fees: { perShare: string; minimum: string; maxPctOfNotional: string };
  slippage: { baseBps: string; impactBps: string };
  maxParticipation: string;
  now?: () => Date;
  onFill?: (e: { accountId: string; orderId: string; symbol: string; side: string; qty: string; price: string; status: string }) => void;
}

export const ORDER_TYPES = ["market", "limit", "stop", "stop_limit", "trailing_stop", "take_profit"] as const;

export const OrderRequest = z.object({
  symbol: z.string().min(1).max(24).transform((s) => s.toUpperCase()),
  side: z.enum(["buy", "sell"]),
  type: z.enum(ORDER_TYPES),
  quantity: z.union([z.string(), z.number()]).transform((v) => String(v)),
  limitPrice: z.union([z.string(), z.number()]).optional().transform((v) => (v === undefined || v === "" ? undefined : String(v))),
  stopPrice: z.union([z.string(), z.number()]).optional().transform((v) => (v === undefined || v === "" ? undefined : String(v))),
  trailPercent: z.union([z.string(), z.number()]).optional().transform((v) => (v === undefined || v === "" ? undefined : String(v))),
  trailAmount: z.union([z.string(), z.number()]).optional().transform((v) => (v === undefined || v === "" ? undefined : String(v))),
  timeInForce: z.enum(["day", "gtc"]).default("gtc"),
});
export type OrderRequest = z.input<typeof OrderRequest>;

const OPEN = ["open", "partially_filled", "pending"];
/** Extra cash reserved above the reference price for market-style buys (covers adverse movement + slippage). */
const MARKET_BUY_BUFFER = D("0.02");

const isPosDecimal = (s: string | undefined) => { if (s === undefined) return false; try { return D(s).isFinite() && D(s).gt(0); } catch { return false; } };

export class TradingEngine {
  constructor(private db: DB, private prices: PriceSource, private opts: EngineOptions) {}
  private now() { return (this.opts.now ?? (() => new Date()))(); }
  private ts() { return this.now().toISOString(); }

  // ───────────────────────────── Accounts & ledger ─────────────────────────────

  createAccount(userId: string, startingCash: string, opts: { kind?: "primary" | "competition"; competitionId?: string; name?: string } = {}) {
    const amount = cents(startingCash);
    if (amount.lte(0)) throw bad("invalid_amount", "Starting cash must be positive");
    const id = uid();
    tx(this.db, () => {
      run(this.db, "INSERT INTO accounts(id,user_id,kind,competition_id,name,starting_cash,cash,reserved_cash,created_at) VALUES (?,?,?,?,?,?,?,?,?)",
        id, userId, opts.kind ?? "primary", opts.competitionId ?? null, opts.name ?? "Main Portfolio", amount.toFixed(2), "0", "0", this.ts());
      this.postLedger(id, "deposit", amount, { memo: "Initial virtual capital" });
    });
    return id;
  }

  /** The only code path allowed to change an account's cash. Writes an append-only ledger row. */
  private postLedger(accountId: string, type: string, amount: Decimal, ref: { refType?: string; refId?: string; memo?: string } = {}) {
    const acct = get(this.db, "SELECT cash FROM accounts WHERE id = ?", accountId);
    if (!acct) throw notFound("Account not found");
    const next = cents(D(acct.cash).plus(amount));
    if (next.lt(0)) throw bad("insufficient_funds", "Insufficient cash for this transaction");
    const seq = (get(this.db, "SELECT COALESCE(MAX(seq),0) AS s FROM ledger_entries WHERE account_id = ?", accountId)!.s as number) + 1;
    run(this.db, "INSERT INTO ledger_entries(id,seq,account_id,type,amount,balance_after,ref_type,ref_id,memo,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
      uid(), seq, accountId, type, cents(amount).toFixed(2), next.toFixed(2), ref.refType ?? null, ref.refId ?? null, ref.memo ?? null, this.ts());
    run(this.db, "UPDATE accounts SET cash = ?, version = version + 1 WHERE id = ?", next.toFixed(2), accountId);
    return next;
  }

  private adjustReserved(accountId: string, delta: Decimal) {
    const a = get(this.db, "SELECT reserved_cash FROM accounts WHERE id = ?", accountId)!;
    const next = cents(D(a.reserved_cash).plus(delta));
    run(this.db, "UPDATE accounts SET reserved_cash = ? WHERE id = ?", (next.lt(0) ? D(0) : next).toFixed(2), accountId);
  }

  buyingPower(accountId: string) {
    const a = get(this.db, "SELECT cash, reserved_cash FROM accounts WHERE id = ?", accountId);
    if (!a) throw notFound("Account not found");
    return cents(D(a.cash).minus(a.reserved_cash));
  }

  /** Verify ledger integrity: replaying entries must reproduce the stored balance. */
  verifyLedger(accountId: string) {
    const rows = all(this.db, "SELECT amount, balance_after FROM ledger_entries WHERE account_id = ? ORDER BY seq", accountId);
    let bal = D(0); const errors: number[] = [];
    rows.forEach((r, i) => { bal = cents(bal.plus(r.amount)); if (!bal.eq(r.balance_after)) errors.push(i + 1); });
    const acct = get(this.db, "SELECT cash FROM accounts WHERE id = ?", accountId);
    return { ok: errors.length === 0 && bal.eq(acct?.cash ?? "0"), entries: rows.length, replayedBalance: bal.toFixed(2), storedBalance: acct?.cash, mismatchedSeqs: errors };
  }

  // ───────────────────────────── Fees & slippage ─────────────────────────────

  /**
   * Commission in USD. Stocks (US and world): per share with a minimum, capped at a % of notional.
   * Options: $0.65 per contract (a typical US broker rate). Crypto: 0.25% of notional (typical exchange taker fee).
   */
  fee(qty: Decimal, price: Decimal, symbol = "", factor: Decimal = D(1)) {
    const notional = qty.mul(price).mul(factor);
    const cls = symbol ? classify(symbol) : "us_equity";
    if (cls === "option") return cents(qty.mul("0.65"));
    if (cls === "crypto") return cents(notional.mul("0.0025"));
    let f = Decimal.max(D(this.opts.fees.minimum), qty.mul(this.opts.fees.perShare));
    f = Decimal.min(f, notional.mul(this.opts.fees.maxPctOfNotional));
    return cents(f);
  }

  slippageBps(qty: Decimal, liquidity: number) {
    const part = liquidity > 0 ? qty.div(liquidity) : D(1);
    return D(this.opts.slippage.baseBps).plus(D(this.opts.slippage.impactBps).mul(Decimal.min(part, 1)));
  }

  // ───────────────────────────── Order entry ─────────────────────────────

  async placeOrder(accountId: string, input: OrderRequest, idempotencyKey: string) {
    if (!idempotencyKey || idempotencyKey.length > 128) throw bad("idempotency_key_required", "An Idempotency-Key (1–128 chars) is required for every order");
    const parsed = OrderRequest.safeParse(input);
    if (!parsed.success) throw bad("invalid_order", "Invalid order", parsed.error.flatten());
    const o = parsed.data;

    // Idempotency: a repeated key returns the original order instead of creating a duplicate.
    const existing = get(this.db, "SELECT * FROM orders WHERE account_id = ? AND idempotency_key = ?", accountId, idempotencyKey);
    if (existing) {
      if (existing.symbol !== o.symbol || existing.side !== o.side || existing.type !== o.type || !D(existing.quantity).eq(o.quantity))
        throw conflict("idempotency_conflict", "Idempotency-Key was already used for a different order");
      return { order: this.getOrder(existing.id), duplicate: true };
    }

    await this.prices.prepare?.(o.symbol);
    const sec = this.prices.security(o.symbol);
    if (!sec) throw bad("unknown_symbol", `Unknown symbol ${o.symbol}`);
    if (!sec.tradable) throw bad("not_tradable", `${o.symbol} is not tradable (indices cannot be traded directly)`);
    const dp = QTY_DP(o.symbol);
    const unit = classify(o.symbol) === "option" ? "contracts" : classify(o.symbol) === "crypto" ? "units" : "shares";
    if (!isPosDecimal(o.quantity) || D(o.quantity).decimalPlaces() > dp) throw bad("invalid_quantity", dp ? `Quantity must be positive with at most ${dp} decimals` : `Quantity must be a positive whole number of ${unit}`);
    const qty = D(o.quantity);
    if (qty.gt(1_000_000)) throw bad("invalid_quantity", `Quantity exceeds the per-order maximum (1,000,000 ${unit})`);
    const opt = parseOcc(o.symbol);
    if (opt && opt.expiration < nyParts(this.now()).date) throw bad("expired_contract", "This option contract has expired");

    const quote = await this.prices.quote(o.symbol);
    if (!quote) throw new AppError(503, "no_quote", `No price available for ${o.symbol}`);
    const last = D(quote.price);
    const factor = factorOf(quote);

    // Type-specific validation
    const need = (cond: boolean, field: string) => { if (!cond) throw bad("invalid_order", `${field} is required and must be positive for ${o.type} orders`); };
    if (o.type === "limit" || o.type === "stop_limit" || o.type === "take_profit") need(isPosDecimal(o.limitPrice), o.type === "take_profit" ? "limitPrice (target)" : "limitPrice");
    if (o.type === "stop" || o.type === "stop_limit") need(isPosDecimal(o.stopPrice), "stopPrice");
    if (o.type === "trailing_stop") {
      if (!isPosDecimal(o.trailPercent) && !isPosDecimal(o.trailAmount)) throw bad("invalid_order", "trailPercent or trailAmount is required for trailing_stop orders");
      if (o.trailPercent && D(o.trailPercent).gte(100)) throw bad("invalid_order", "trailPercent must be below 100");
    }
    if (o.type === "stop" || o.type === "stop_limit") {
      const sp = D(o.stopPrice!);
      if (o.side === "sell" && sp.gte(last)) throw bad("invalid_stop", `Sell stop must be below the current price (${last.toFixed(2)})`);
      if (o.side === "buy" && sp.lte(last)) throw bad("invalid_stop", `Buy stop must be above the current price (${last.toFixed(2)})`);
    }
    if (o.type === "take_profit") {
      const tp = D(o.limitPrice!);
      if (o.side === "sell" && tp.lte(last)) throw bad("invalid_target", `Sell take-profit target must be above the current price (${last.toFixed(2)})`);
      if (o.side === "buy" && tp.gte(last)) throw bad("invalid_target", `Buy take-profit target must be below the current price (${last.toFixed(2)})`);
    }

    const id = uid(); const now = this.ts();
    let rejectReason: string | null = null;

    tx(this.db, () => {
      let reserve = D(0);
      if (o.side === "buy") {
        const refPx = o.type === "limit" || o.type === "stop_limit" ? D(o.limitPrice!) :
          o.type === "stop" ? D(o.stopPrice!).mul(D(1).plus(MARKET_BUY_BUFFER)) : D(quote.ask).mul(D(1).plus(MARKET_BUY_BUFFER));
        reserve = cents(qty.mul(refPx).mul(factor).plus(this.fee(qty, refPx, o.symbol, factor)));
        const bp = this.buyingPower(accountId);
        if (reserve.gt(bp)) rejectReason = `Insufficient buying power: need ~$${reserve.toFixed(2)}, available $${bp.toFixed(2)}`;
      } else {
        const pos = get(this.db, "SELECT quantity, reserved_qty FROM positions WHERE account_id = ? AND symbol = ?", accountId, o.symbol);
        const avail = pos ? D(pos.quantity).minus(pos.reserved_qty) : D(0);
        if (qty.gt(avail)) rejectReason = `Insufficient ${unit}: you can sell up to ${avail.toFixed()} ${o.symbol} (short selling and option writing are not enabled)`;
      }
      const status = rejectReason ? "rejected" : "open";
      const hw = o.type === "trailing_stop" ? last.toFixed(4) : null;
      run(this.db, `INSERT INTO orders(id,account_id,idempotency_key,symbol,side,type,time_in_force,quantity,limit_price,stop_price,trail_percent,trail_amount,high_water,low_water,reserved_cash,status,reject_reason,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        id, accountId, idempotencyKey, o.symbol, o.side, o.type, o.timeInForce, qty.toFixed(), o.limitPrice ? px(o.limitPrice).toFixed() : null, o.stopPrice ? px(o.stopPrice).toFixed() : null,
        o.trailPercent ?? null, o.trailAmount ?? null, hw, hw, rejectReason ? "0" : reserve.toFixed(2), status, rejectReason, now, now);
      if (!rejectReason) {
        if (o.side === "buy") this.adjustReserved(accountId, reserve);
        else {
          const pos = get(this.db, "SELECT reserved_qty FROM positions WHERE account_id = ? AND symbol = ?", accountId, o.symbol)!;
          run(this.db, "UPDATE positions SET reserved_qty = ? WHERE account_id = ? AND symbol = ?", D(pos.reserved_qty).plus(qty).toFixed(), accountId, o.symbol);
        }
      }
    });

    if (!rejectReason && this.isOpen(quote)) await this.tryExecute(id, quote);
    return { order: this.getOrder(id), duplicate: false };
  }

  cancelOrder(accountId: string, orderId: string) {
    return tx(this.db, () => {
      const o = get(this.db, "SELECT * FROM orders WHERE id = ? AND account_id = ?", orderId, accountId);
      if (!o) throw notFound("Order not found");
      if (!OPEN.includes(o.status)) throw bad("not_cancellable", `Order is ${o.status} and cannot be cancelled`);
      this.releaseRemaining(o);
      run(this.db, "UPDATE orders SET status = 'cancelled', updated_at = ? WHERE id = ?", this.ts(), orderId);
      return this.getOrder(orderId);
    });
  }

  private releaseRemaining(o: any) {
    if (o.side === "buy") { if (D(o.reserved_cash).gt(0)) this.adjustReserved(o.account_id, D(o.reserved_cash).neg()); run(this.db, "UPDATE orders SET reserved_cash = '0' WHERE id = ?", o.id); }
    else {
      const remaining = D(o.quantity).minus(o.filled_qty);
      const pos = get(this.db, "SELECT reserved_qty FROM positions WHERE account_id = ? AND symbol = ?", o.account_id, o.symbol);
      if (pos) run(this.db, "UPDATE positions SET reserved_qty = ? WHERE account_id = ? AND symbol = ?", Decimal.max(0, D(pos.reserved_qty).minus(remaining)).toFixed(), o.account_id, o.symbol);
    }
  }

  getOrder(id: string) { return get(this.db, "SELECT * FROM orders WHERE id = ?", id); }

  /** Each market has its own hours (London, Tokyo…); crypto never closes. Falls back to the NYSE session. */
  private isOpen(q: Quote) {
    const s = this.prices.session() as { tradingOpen: boolean; enforced?: boolean };
    if (s.enforced === false) return true; // simulator: hours not enforced
    return q.marketOpen ?? s.tradingOpen;
  }

  // ───────────────────────────── Matching / execution ─────────────────────────────

  /** Evaluate every working order against current prices. Called on each engine tick. */
  async processOpenOrders() {
    const open = all(this.db, "SELECT id, symbol, time_in_force, created_at FROM orders WHERE status IN ('open','partially_filled')");
    const today = nyParts(this.now()).date;
    const quotes = new Map<string, Quote | null>();
    let fills = 0;
    for (const o of open) {
      if (o.time_in_force === "day" && nyParts(new Date(o.created_at)).date < today) { this.expire(o.id); continue; }
      const opt = parseOcc(o.symbol);
      if (opt && opt.expiration < today) { this.expire(o.id); continue; }
      if (!quotes.has(o.symbol)) quotes.set(o.symbol, await this.prices.quote(o.symbol));
      const q = quotes.get(o.symbol);
      if (q && this.isOpen(q) && (await this.tryExecute(o.id, q))) fills++;
    }
    return { evaluated: open.length, fills };
  }

  private expire(orderId: string) {
    tx(this.db, () => {
      const o = get(this.db, "SELECT * FROM orders WHERE id = ?", orderId);
      if (!o || !OPEN.includes(o.status)) return;
      this.releaseRemaining(o);
      run(this.db, "UPDATE orders SET status = 'expired', updated_at = ? WHERE id = ?", this.ts(), orderId);
    });
  }

  /** Decide whether an order is executable now and at what price limit. Pure function of order + quote. */
  evaluate(o: any, q: Quote): { execute: boolean; limit?: Decimal; updates?: Record<string, string | number> } {
    const last = D(q.price); const bid = D(q.bid); const ask = D(q.ask);
    const updates: Record<string, string | number> = {};
    const isBuy = o.side === "buy";
    const marketable = (limit?: Decimal) => {
      if (!limit) return { execute: true, updates };
      return { execute: isBuy ? ask.lte(limit) : bid.gte(limit), limit, updates };
    };
    switch (o.type) {
      case "market": return marketable();
      case "limit": return marketable(D(o.limit_price));
      case "stop": {
        const hit = isBuy ? last.gte(o.stop_price) : last.lte(o.stop_price);
        if (hit || o.triggered) { updates.triggered = 1; return marketable(); }
        return { execute: false };
      }
      case "stop_limit": {
        const hit = o.triggered || (isBuy ? last.gte(o.stop_price) : last.lte(o.stop_price));
        if (!hit) return { execute: false };
        updates.triggered = 1; return marketable(D(o.limit_price));
      }
      case "take_profit": {
        const hit = o.triggered || (isBuy ? last.lte(o.limit_price) : last.gte(o.limit_price));
        if (!hit) return { execute: false };
        updates.triggered = 1; return marketable();
      }
      case "trailing_stop": {
        if (o.triggered) return marketable();
        if (!isBuy) {
          const hw = Decimal.max(D(o.high_water ?? last), last); updates.high_water = hw.toFixed(4);
          const stop = o.trail_percent ? hw.mul(D(1).minus(D(o.trail_percent).div(100))) : hw.minus(o.trail_amount);
          updates.stop_price = px(stop).toFixed();
          if (last.lte(stop)) { updates.triggered = 1; return marketable(); }
        } else {
          const lw = Decimal.min(D(o.low_water ?? last), last); updates.low_water = lw.toFixed(4);
          const stop = o.trail_percent ? lw.mul(D(1).plus(D(o.trail_percent).div(100))) : lw.plus(o.trail_amount);
          updates.stop_price = px(stop).toFixed();
          if (last.gte(stop)) { updates.triggered = 1; return marketable(); }
        }
        return { execute: false, updates };
      }
    }
    return { execute: false };
  }

  /** Attempt to (partially) fill one order. Fully transactional; safe to call repeatedly. */
  async tryExecute(orderId: string, q: Quote): Promise<boolean> {
    const liquidity = this.prices.liquidity(q.symbol);
    return tx(this.db, () => {
      const o = get(this.db, "SELECT * FROM orders WHERE id = ?", orderId);
      if (!o || !["open", "partially_filled"].includes(o.status)) return false; // guards against double processing
      const ev = this.evaluate(o, q);
      if (ev.updates && Object.keys(ev.updates).length) {
        const keys = Object.keys(ev.updates);
        run(this.db, `UPDATE orders SET ${keys.map((k) => `${k} = ?`).join(", ")}, updated_at = ? WHERE id = ?`, ...keys.map((k) => ev.updates![k]), this.ts(), o.id);
        Object.assign(o, ev.updates);
      }
      if (!ev.execute) return false;

      const remaining = D(o.quantity).minus(o.filled_qty);
      const dp = QTY_DP(o.symbol); const step = D(10).pow(-dp);
      const factor = factorOf(q);
      const cap = Decimal.max(dp ? step : 1, D(liquidity).mul(this.opts.maxParticipation).toDecimalPlaces(dp, Decimal.ROUND_DOWN));
      let fillQty = Decimal.min(remaining, cap);
      const isBuy = o.side === "buy";
      const ref = isBuy ? D(q.ask) : D(q.bid);
      const bps = this.slippageBps(fillQty, liquidity);
      let price = px(isBuy ? ref.mul(D(1).plus(bps.div(10000))) : ref.mul(D(1).minus(bps.div(10000))));
      if (ev.limit) price = isBuy ? Decimal.min(price, ev.limit) : Decimal.max(price, ev.limit);
      if (price.lte(0)) return false;

      const acct = get(this.db, "SELECT * FROM accounts WHERE id = ?", o.account_id)!;
      if (isBuy) {
        // Cash available to this order = its own reservation + unreserved cash.
        const avail = D(o.reserved_cash).plus(D(acct.cash).minus(acct.reserved_cash));
        const cost = (n: Decimal) => cents(n.mul(price).mul(factor)).plus(this.fee(n, price, o.symbol, factor));
        if (cost(fillQty).gt(avail)) { // shrink to what the cash covers (direct estimate, then step down)
          fillQty = Decimal.min(fillQty, avail.div(price.mul(factor).mul(1.01)).toDecimalPlaces(dp, Decimal.ROUND_DOWN));
          while (fillQty.gt(0) && cost(fillQty).gt(avail)) fillQty = fillQty.minus(step);
        }
        if (fillQty.lte(0)) {
          this.releaseRemaining(o);
          run(this.db, "UPDATE orders SET status = ?, reject_reason = ?, updated_at = ? WHERE id = ?", D(o.filled_qty).gt(0) ? "cancelled" : "rejected", "Insufficient buying power at execution price", this.ts(), o.id);
          return false;
        }
      }
      const notional = cents(fillQty.mul(price).mul(factor)); // USD
      const fee = this.fee(fillQty, price, o.symbol, factor);
      const slip = cents(price.minus(ref).abs().mul(fillQty).mul(factor));
      const fillId = uid();
      let realized = D(0);
      const pos = get(this.db, "SELECT * FROM positions WHERE account_id = ? AND symbol = ?", o.account_id, o.symbol);

      if (isBuy) {
        this.postLedger(o.account_id, "trade_buy", notional.neg(), { refType: "fill", refId: fillId, memo: `Buy ${fillQty} ${o.symbol} @ ${price.toFixed(4)}` });
        this.postLedger(o.account_id, "fee", fee.neg(), { refType: "fill", refId: fillId, memo: "Commission" });
        // Release the proportional share of the reservation for this fill.
        const release = D(o.reserved_cash).mul(fillQty).div(remaining);
        const newReserved = cents(D(o.reserved_cash).minus(release));
        this.adjustReserved(o.account_id, cents(release).neg());
        run(this.db, "UPDATE orders SET reserved_cash = ? WHERE id = ?", newReserved.toFixed(2), o.id);
        o.reserved_cash = newReserved.toFixed(2);
        const oldQty = pos ? D(pos.quantity) : D(0);
        const oldCost = pos ? oldQty.mul(pos.avg_cost) : D(0);
        const newQty = oldQty.plus(fillQty);
        const avg = cost6(oldCost.plus(notional).plus(fee).div(newQty)); // cost basis includes commissions
        if (pos) run(this.db, "UPDATE positions SET quantity = ?, avg_cost = ?, opened_at = CASE WHEN CAST(quantity AS REAL) = 0 THEN ? ELSE opened_at END, updated_at = ? WHERE account_id = ? AND symbol = ?", newQty.toFixed(), avg.toFixed(), this.ts(), this.ts(), o.account_id, o.symbol);
        else run(this.db, "INSERT INTO positions(account_id,symbol,quantity,reserved_qty,avg_cost,realized_pnl,opened_at,updated_at) VALUES (?,?,?,?,?,?,?,?)", o.account_id, o.symbol, newQty.toFixed(), "0", avg.toFixed(), "0", this.ts(), this.ts());
      } else {
        if (!pos || D(pos.quantity).lt(fillQty)) throw new AppError(500, "position_invariant", "Position smaller than sell fill");
        const proceeds = notional.minus(fee);
        realized = cents(proceeds.minus(fillQty.mul(pos.avg_cost)));
        this.postLedger(o.account_id, "trade_sell", notional, { refType: "fill", refId: fillId, memo: `Sell ${fillQty} ${o.symbol} @ ${price.toFixed(4)}` });
        this.postLedger(o.account_id, "fee", fee.neg(), { refType: "fill", refId: fillId, memo: "Commission" });
        run(this.db, "UPDATE positions SET quantity = ?, reserved_qty = ?, realized_pnl = ?, updated_at = ? WHERE account_id = ? AND symbol = ?",
          D(pos.quantity).minus(fillQty).toFixed(), Decimal.max(0, D(pos.reserved_qty).minus(fillQty)).toFixed(), cents(D(pos.realized_pnl).plus(realized)).toFixed(2), this.ts(), o.account_id, o.symbol);
      }

      run(this.db, "INSERT INTO fills(id,order_id,account_id,symbol,side,quantity,price,reference_price,slippage,fee,realized_pnl,executed_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
        fillId, o.id, o.account_id, o.symbol, o.side, fillQty.toFixed(), price.toFixed(4), ref.toFixed(4), slip.toFixed(2), fee.toFixed(2), realized.toFixed(2), this.ts());
      const newFilled = D(o.filled_qty).plus(fillQty);
      const avgFill = px(D(o.avg_fill_price ?? 0).mul(o.filled_qty).plus(price.mul(fillQty)).div(newFilled));
      const status = newFilled.eq(o.quantity) ? "filled" : "partially_filled";
      void dp;
      run(this.db, "UPDATE orders SET filled_qty = ?, avg_fill_price = ?, status = ?, updated_at = ? WHERE id = ?", newFilled.toFixed(), avgFill.toFixed(), status, this.ts(), o.id);
      if (status === "filled" && isBuy && D(o.reserved_cash).gt(0)) { this.adjustReserved(o.account_id, D(o.reserved_cash).neg()); run(this.db, "UPDATE orders SET reserved_cash = '0' WHERE id = ?", o.id); }
      this.opts.onFill?.({ accountId: o.account_id, orderId: o.id, symbol: o.symbol, side: o.side, qty: fillQty.toFixed(), price: price.toFixed(2), status });
      return true;
    });
  }

  // ───────────────────────────── Option expiry ─────────────────────────────

  /**
   * Cash-settle option positions after expiration (long positions only — writing options is not enabled).
   * Payoff per contract = intrinsic value at the underlying's official close on the expiration date × 100:
   *   call: max(0, S − K) · put: max(0, K − S). Out-of-the-money contracts expire worthless.
   * Exactly-once: the position goes to zero inside the same transaction as the ledger credit.
   */
  async settleExpiredOptions(closeOn: (underlying: string, date: string) => Promise<number | null>) {
    const today = nyParts(this.now()).date;
    const rows = all(this.db, "SELECT * FROM positions WHERE CAST(quantity AS REAL) > 0");
    let settled = 0;
    for (const p of rows) {
      const opt = parseOcc(p.symbol);
      if (!opt || opt.expiration >= today) continue;
      const S = await closeOn(opt.underlying, opt.expiration);
      if (S === null) continue; // try again next tick
      const intrinsic = D(opt.right === "call" ? Math.max(0, S - opt.strike) : Math.max(0, opt.strike - S));
      tx(this.db, () => {
        const pos = get(this.db, "SELECT * FROM positions WHERE account_id = ? AND symbol = ?", p.account_id, p.symbol);
        if (!pos || D(pos.quantity).lte(0)) return;
        for (const o of all(this.db, "SELECT * FROM orders WHERE account_id = ? AND symbol = ? AND status IN ('open','partially_filled','pending')", p.account_id, p.symbol)) {
          this.releaseRemaining(o); run(this.db, "UPDATE orders SET status = 'expired', updated_at = ? WHERE id = ?", this.ts(), o.id);
        }
        const qty = D(pos.quantity);
        const proceeds = cents(qty.mul(intrinsic).mul(100));
        const realized = cents(proceeds.minus(qty.mul(pos.avg_cost)));
        if (proceeds.gt(0)) this.postLedger(p.account_id, "trade_sell", proceeds, { refType: "option_expiry", refId: p.symbol, memo: `${p.symbol} expired in the money: ${qty} × $${intrinsic.toFixed(2)} × 100 (underlying ${opt.underlying} closed at $${S.toFixed(2)})` });
        run(this.db, "UPDATE positions SET quantity = '0', reserved_qty = '0', realized_pnl = ?, updated_at = ? WHERE account_id = ? AND symbol = ?", cents(D(pos.realized_pnl).plus(realized)).toFixed(2), this.ts(), p.account_id, p.symbol);
        run(this.db, "UPDATE securities SET tradable = 0 WHERE symbol = ?", p.symbol);
        settled++;
      });
    }
    return settled;
  }

  // ───────────────────────────── Corporate actions ─────────────────────────────

  createCorporateAction(a: { symbol: string; type: "cash_dividend" | "split"; amount?: string; ratio?: string; exDate: string }) {
    if (a.type === "cash_dividend" && !isPosDecimal(a.amount)) throw bad("invalid_action", "Dividend amount per share must be positive");
    if (a.type === "split" && !isPosDecimal(a.ratio)) throw bad("invalid_action", "Split ratio must be positive");
    const id = uid();
    run(this.db, "INSERT INTO corporate_actions(id,symbol,type,amount,ratio,ex_date,created_at) VALUES (?,?,?,?,?,?,?)", id, a.symbol, a.type, a.amount ?? null, a.ratio ?? null, a.exDate, this.ts());
    return id;
  }

  /** Apply all due, unprocessed corporate actions exactly once. */
  processCorporateActions() {
    const today = this.now().toISOString().slice(0, 10);
    const due = all(this.db, "SELECT * FROM corporate_actions WHERE processed_at IS NULL AND ex_date <= ?", today);
    for (const a of due) {
      tx(this.db, () => {
        const fresh = get(this.db, "SELECT processed_at FROM corporate_actions WHERE id = ?", a.id);
        if (fresh?.processed_at) return;
        const holders = all(this.db, "SELECT * FROM positions WHERE symbol = ? AND CAST(quantity AS REAL) > 0", a.symbol);
        for (const p of holders) {
          if (a.type === "cash_dividend") {
            const amt = cents(D(p.quantity).mul(a.amount));
            if (amt.gt(0)) this.postLedger(p.account_id, "dividend", amt, { refType: "corporate_action", refId: a.id, memo: `Dividend ${a.symbol} $${a.amount}/sh × ${p.quantity}` });
          } else {
            const r = D(a.ratio);
            run(this.db, "UPDATE positions SET quantity = ?, reserved_qty = ?, avg_cost = ?, updated_at = ? WHERE account_id = ? AND symbol = ?",
              D(p.quantity).mul(r).toFixed(), D(p.reserved_qty).mul(r).toFixed(), cost6(D(p.avg_cost).div(r)).toFixed(), this.ts(), p.account_id, a.symbol);
          }
        }
        if (a.type === "split") {
          const r = D(a.ratio);
          for (const o of all(this.db, "SELECT * FROM orders WHERE symbol = ? AND status IN ('open','partially_filled')", a.symbol)) {
            const scale = (v: string | null) => (v ? px(D(v).div(r)).toFixed() : null);
            run(this.db, "UPDATE orders SET quantity = ?, filled_qty = ?, limit_price = ?, stop_price = ?, high_water = ?, low_water = ?, trail_amount = ?, updated_at = ? WHERE id = ?",
              D(o.quantity).mul(r).toFixed(), D(o.filled_qty).mul(r).toFixed(), scale(o.limit_price), scale(o.stop_price), scale(o.high_water), scale(o.low_water), scale(o.trail_amount), this.ts(), o.id);
          }
        }
        run(this.db, "UPDATE corporate_actions SET processed_at = ? WHERE id = ?", this.ts(), a.id);
      });
    }
    return due.length;
  }
}
