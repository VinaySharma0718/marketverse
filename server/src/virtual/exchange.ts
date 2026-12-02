import { z } from "zod";
import type { DB } from "../db/db.js";
import { all, get, run, tx } from "../db/db.js";
import { D, Decimal, cents, px, cost6 } from "../lib/money.js";
import { uid, nowIso } from "../lib/ids.js";
import { bad, conflict, forbidden, notFound } from "../lib/errors.js";
import { TEMPLATES, findTemplate, type EventTemplate } from "./events.js";
import { mulberry32 } from "../lib/rng.js";

/**
 * Virtual Stock Exchange — a fully fictional market with its own central limit order book
 * (price-time priority), settlement, market-maker and noise-trader bots, and an event engine.
 * Prices emerge from order flow; bots anchor quotes to a fair value that events/earnings move.
 */
export const INDUSTRIES = ["Technology", "Artificial Intelligence", "Automotive", "Banking", "Biotech", "Clean Energy", "Consumer Goods", "Media", "Retail", "Utilities"];

export const CompanyInput = z.object({
  name: z.string().min(2).max(60),
  ticker: z.string().regex(/^[A-Z]{2,5}$/, "Ticker must be 2–5 uppercase letters"),
  industry: z.enum(INDUSTRIES as [string, ...string[]]),
  description: z.string().max(1000).default(""),
  headquarters: z.string().max(80).default(""),
  founders: z.string().max(200).default(""),
  logo: z.string().max(8).optional(), // emoji or 1–3 letters
  initialValuation: z.coerce.number().min(1e6).max(1e12),
  sharesOutstanding: z.coerce.number().int().min(10_000).max(1e10),
  revenue: z.coerce.number().min(0).max(1e12).default(0),
  netIncome: z.coerce.number().min(-1e12).max(1e12).default(0),
  growth: z.coerce.number().min(-0.5).max(2).default(0.1),
});

export const VOrderInput = z.object({
  companyId: z.string(),
  side: z.enum(["buy", "sell"]),
  type: z.enum(["market", "limit"]),
  quantity: z.coerce.number().int().positive().max(10_000_000),
  price: z.coerce.number().positive().optional(),
});

const MM = "bot:market-maker";
const NOISE = "bot:noise";

export class VirtualExchange {
  private rand = mulberry32(42);
  private seq = 0;
  private tickCount = 0;
  constructor(private db: DB) {
    this.seq = (get(db, "SELECT COALESCE(MAX(seq),0) AS s FROM v_orders")!.s as number);
  }

  // ───── Markets, accounts ─────
  createMarket(name: string, opts: { institutionId?: string; moderation?: "auto" | "manual"; startingCash?: string } = {}) {
    const id = uid();
    run(this.db, "INSERT INTO v_markets(id,name,institution_id,moderation,starting_cash,created_at) VALUES (?,?,?,?,?,?)", id, name, opts.institutionId ?? null, opts.moderation ?? "auto", opts.startingCash ?? "100000", nowIso());
    for (const bot of [MM, NOISE]) run(this.db, "INSERT INTO v_accounts(market_id, owner_id, cash) VALUES (?,?,?)", id, bot, "1000000000");
    return id;
  }
  markets(userId?: string) {
    return all(this.db, `SELECT m.*, (SELECT COUNT(*) FROM v_companies c WHERE c.market_id = m.id AND c.status = 'listed') AS listed, i.name AS institution_name
      FROM v_markets m LEFT JOIN institutions i ON i.id = m.institution_id
      WHERE m.institution_id IS NULL OR m.institution_id IN (SELECT institution_id FROM institution_members WHERE user_id = ?) ORDER BY m.created_at`, userId ?? "");
  }
  market(id: string) { const m = get(this.db, "SELECT * FROM v_markets WHERE id = ?", id); if (!m) throw notFound("Market not found"); return m; }

  account(marketId: string, ownerId: string) {
    const m = this.market(marketId);
    let a = get(this.db, "SELECT * FROM v_accounts WHERE market_id = ? AND owner_id = ?", marketId, ownerId);
    if (!a) { run(this.db, "INSERT INTO v_accounts(market_id, owner_id, cash) VALUES (?,?,?)", marketId, ownerId, m.starting_cash); a = get(this.db, "SELECT * FROM v_accounts WHERE market_id = ? AND owner_id = ?", marketId, ownerId); }
    return a!;
  }

  portfolio(marketId: string, ownerId: string) {
    const a = this.account(marketId, ownerId);
    const h = all(this.db, "SELECT h.*, c.ticker, c.name, c.last_price FROM v_holdings h JOIN v_companies c ON c.id = h.company_id WHERE h.market_id = ? AND h.owner_id = ? AND h.quantity > 0", marketId, ownerId);
    const holdings = h.map((x) => { const mv = cents(D(x.quantity).mul(x.last_price)); const cb = cents(D(x.quantity).mul(x.avg_cost)); return { companyId: x.company_id, ticker: x.ticker, name: x.name, quantity: x.quantity, reserved: x.reserved, avgCost: D(x.avg_cost).toFixed(4), price: x.last_price, marketValue: mv.toFixed(2), pnl: mv.minus(cb).toFixed(2) }; });
    const mv = holdings.reduce((s, x) => s.plus(x.marketValue), D(0));
    const m = this.market(marketId);
    const equity = cents(D(a.cash).plus(mv));
    return { cash: D(a.cash).toFixed(2), reservedCash: D(a.reserved_cash).toFixed(2), holdings, equity: equity.toFixed(2), returnPct: equity.minus(m.starting_cash).div(m.starting_cash).mul(100).toFixed(2), orders: all(this.db, "SELECT o.*, c.ticker FROM v_orders o JOIN v_companies c ON c.id = o.company_id WHERE o.market_id = ? AND o.owner_id = ? ORDER BY o.created_at DESC LIMIT 50", marketId, ownerId) };
  }

  // ───── Companies ─────
  createCompany(marketId: string, userId: string, input: unknown, canModerate: boolean) {
    const m = this.market(marketId);
    const p = CompanyInput.safeParse(input);
    if (!p.success) throw bad("invalid_company", "Invalid company details", p.error.flatten());
    const c = p.data;
    if (get(this.db, "SELECT 1 FROM v_companies WHERE market_id = ? AND ticker = ?", marketId, c.ticker)) throw conflict("ticker_taken", `Ticker ${c.ticker} is already listed in this market`);
    const price = px(D(c.initialValuation).div(c.sharesOutstanding));
    if (price.lt("0.5")) throw bad("invalid_company", "Initial share price must be at least $0.50 (valuation ÷ shares)");
    const status = m.moderation === "manual" && !canModerate ? "pending" : "listed";
    const id = uid();
    tx(this.db, () => {
      run(this.db, `INSERT INTO v_companies(id,market_id,ticker,name,logo,industry,description,headquarters,founders,shares_outstanding,initial_price,last_price,fair_value,revenue,net_income,growth,status,created_by,created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, id, marketId, c.ticker, c.name, c.logo ?? c.ticker.slice(0, 2), c.industry, c.description, c.headquarters, c.founders,
        c.sharesOutstanding, price.toFixed(), price.toFixed(), price.toFixed(), String(c.revenue), String(c.netIncome), c.growth, status, userId, nowIso());
      // Founders keep 10%; the market-maker inventory is 25%, noise traders 5%; the rest is unmodelled public float.
      const so = c.sharesOutstanding;
      this.credit(marketId, userId, id, Math.floor(so * 0.1), price);
      this.credit(marketId, MM, id, Math.floor(so * 0.25), price);
      this.credit(marketId, NOISE, id, Math.floor(so * 0.05), price);
      this.recordEvent(marketId, id, "ipo", `${c.name} (${c.ticker}) ${status === "listed" ? "lists" : "files to list"} on ${m.name} at $${price.toFixed(2)}`, `Initial valuation $${(c.initialValuation / 1e6).toFixed(1)}M across ${so.toLocaleString()} shares.`, { rule: "ipo", initialPrice: price.toFixed(2) });
    });
    return this.company(id);
  }
  moderate(companyId: string, approve: boolean) {
    const c = this.company(companyId);
    if (c.status !== "pending") throw bad("not_pending", "Company is not awaiting moderation");
    run(this.db, "UPDATE v_companies SET status = ? WHERE id = ?", approve ? "listed" : "rejected", companyId);
    return this.company(companyId);
  }
  private credit(marketId: string, owner: string, companyId: string, qty: number, price: Decimal) {
    if (qty <= 0) return;
    if (!owner.startsWith("bot:")) this.account(marketId, owner);
    run(this.db, "INSERT INTO v_holdings(market_id, owner_id, company_id, quantity, avg_cost) VALUES (?,?,?,?,?) ON CONFLICT(market_id, owner_id, company_id) DO UPDATE SET quantity = quantity + excluded.quantity", marketId, owner, companyId, qty, price.toFixed());
  }
  company(id: string) { const c = get(this.db, "SELECT * FROM v_companies WHERE id = ?", id); if (!c) throw notFound("Company not found"); return c; }
  companies(marketId: string) {
    const rows = all(this.db, "SELECT * FROM v_companies WHERE market_id = ? AND status IN ('listed','pending') ORDER BY ticker", marketId);
    const dayAgo = new Date(Date.now() - 864e5).toISOString();
    return rows.map((c) => {
      const first = get(this.db, "SELECT price FROM v_trades WHERE company_id = ? AND executed_at >= ? ORDER BY executed_at ASC LIMIT 1", c.id, dayAgo);
      const vol = get(this.db, "SELECT COALESCE(SUM(quantity),0) AS v FROM v_trades WHERE company_id = ? AND executed_at >= ?", c.id, dayAgo)!.v;
      const ref = D(first?.price ?? c.initial_price);
      return { ...c, marketCap: cents(D(c.last_price).mul(c.shares_outstanding)).toFixed(0), change24hPct: D(c.last_price).minus(ref).div(ref).mul(100).toFixed(2), volume24h: vol };
    });
  }
  companyDetail(id: string) {
    const c = this.company(id);
    const eps = D(c.net_income).div(c.shares_outstanding);
    return {
      ...c, marketCap: cents(D(c.last_price).mul(c.shares_outstanding)).toFixed(0), eps: eps.toFixed(4), pe: eps.gt(0) ? D(c.last_price).div(eps).toFixed(2) : null,
      book: this.book(id), trades: all(this.db, "SELECT price, quantity, executed_at FROM v_trades WHERE company_id = ? ORDER BY executed_at DESC LIMIT 40", id),
      candles: this.candles(id), events: all(this.db, "SELECT * FROM v_events WHERE company_id = ? ORDER BY created_at DESC LIMIT 30", id).map((e) => ({ ...e, impact: JSON.parse(e.impact) })),
      financials: this.financials(c),
    };
  }
  private financials(c: any) {
    const years = [3, 2, 1, 0];
    return years.map((k) => { const rev = D(c.revenue).div(Math.pow(1 + Math.max(-0.4, c.growth), k)); const ni = D(c.net_income).div(Math.pow(1 + Math.max(-0.4, c.growth), k)); return { period: `Y-${k}`, revenue: rev.toFixed(0), netIncome: ni.toFixed(0), margin: rev.gt(0) ? ni.div(rev).mul(100).toFixed(1) : "0" }; });
  }
  book(companyId: string) {
    const lvl = (side: string, dir: string) => all(this.db, `SELECT price, SUM(remaining) AS qty, COUNT(*) AS orders FROM v_orders WHERE company_id = ? AND side = ? AND status IN ('open','partially_filled') AND type = 'limit' GROUP BY price ORDER BY CAST(price AS REAL) ${dir} LIMIT 12`, companyId, side);
    return { bids: lvl("buy", "DESC"), asks: lvl("sell", "ASC") };
  }
  candles(companyId: string, bucketSec = 60) {
    const t = all(this.db, "SELECT price, quantity, executed_at FROM v_trades WHERE company_id = ? ORDER BY executed_at DESC LIMIT 5000", companyId).reverse();
    const out: { time: number; open: number; high: number; low: number; close: number; volume: number }[] = [];
    for (const x of t) {
      const ts = Math.floor(Date.parse(x.executed_at) / 1000); const b = ts - (ts % bucketSec); const p = Number(x.price);
      const last = out[out.length - 1];
      if (last && last.time === b) { last.high = Math.max(last.high, p); last.low = Math.min(last.low, p); last.close = p; last.volume += x.quantity; }
      else out.push({ time: b, open: p, high: p, low: p, close: p, volume: x.quantity });
    }
    return out;
  }

  // ───── Orders & matching ─────
  placeOrder(marketId: string, ownerId: string, input: unknown, idempotencyKey?: string) {
    const p = VOrderInput.safeParse(input);
    if (!p.success) throw bad("invalid_order", "Invalid order", p.error.flatten());
    const o = p.data;
    const c = this.company(o.companyId);
    if (c.market_id !== marketId) throw bad("wrong_market", "Company is not listed in this market");
    if (c.status !== "listed") throw bad("not_listed", "Company is not open for trading");
    if (o.type === "limit" && !o.price) throw bad("invalid_order", "Limit orders require a price");
    if (idempotencyKey) {
      const ex = get(this.db, "SELECT * FROM v_orders WHERE owner_id = ? AND idempotency_key = ?", ownerId, idempotencyKey);
      if (ex) return { order: ex, duplicate: true };
    }
    return tx(this.db, () => {
      const acct = this.account(marketId, ownerId);
      const last = D(c.last_price);
      let reserve = D(0);
      if (o.side === "buy") {
        const ref = o.type === "limit" ? D(o.price!) : last.mul("1.15");
        reserve = cents(ref.mul(o.quantity));
        const avail = D(acct.cash).minus(acct.reserved_cash);
        if (reserve.gt(avail)) throw bad("insufficient_funds", `Insufficient cash: need $${reserve.toFixed(2)}, available $${avail.toFixed(2)}`);
        run(this.db, "UPDATE v_accounts SET reserved_cash = ? WHERE market_id = ? AND owner_id = ?", cents(D(acct.reserved_cash).plus(reserve)).toFixed(2), marketId, ownerId);
      } else {
        const h = get(this.db, "SELECT * FROM v_holdings WHERE market_id = ? AND owner_id = ? AND company_id = ?", marketId, ownerId, c.id);
        const avail = h ? h.quantity - h.reserved : 0;
        if (o.quantity > avail) throw bad("insufficient_shares", `You can sell at most ${avail} ${c.ticker}`);
        run(this.db, "UPDATE v_holdings SET reserved = reserved + ? WHERE market_id = ? AND owner_id = ? AND company_id = ?", o.quantity, marketId, ownerId, c.id);
      }
      const id = uid();
      run(this.db, "INSERT INTO v_orders(id,market_id,company_id,owner_id,idempotency_key,side,type,price,quantity,remaining,reserved_cash,status,created_at,seq) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        id, marketId, c.id, ownerId, idempotencyKey ?? null, o.side, o.type, o.price ? px(o.price).toFixed() : null, o.quantity, o.quantity, reserve.toFixed(2), "open", nowIso(), ++this.seq);
      this.match(id);
      const after = get(this.db, "SELECT * FROM v_orders WHERE id = ?", id);
      if (after.type === "market" && after.remaining > 0) this.cancelInternal(after); // market orders are immediate-or-cancel
      return { order: get(this.db, "SELECT * FROM v_orders WHERE id = ?", id), duplicate: false };
    });
  }

  cancel(ownerId: string, orderId: string) {
    return tx(this.db, () => {
      const o = get(this.db, "SELECT * FROM v_orders WHERE id = ?", orderId);
      if (!o) throw notFound("Order not found");
      if (o.owner_id !== ownerId) throw forbidden();
      if (!["open", "partially_filled"].includes(o.status)) throw bad("not_cancellable", "Order is not open");
      this.cancelInternal(o);
      return get(this.db, "SELECT * FROM v_orders WHERE id = ?", orderId);
    });
  }
  private cancelInternal(o: any) {
    if (o.side === "buy") {
      const a = get(this.db, "SELECT reserved_cash FROM v_accounts WHERE market_id = ? AND owner_id = ?", o.market_id, o.owner_id)!;
      run(this.db, "UPDATE v_accounts SET reserved_cash = ? WHERE market_id = ? AND owner_id = ?", Decimal.max(0, cents(D(a.reserved_cash).minus(o.reserved_cash))).toFixed(2), o.market_id, o.owner_id);
    } else run(this.db, "UPDATE v_holdings SET reserved = MAX(0, reserved - ?) WHERE market_id = ? AND owner_id = ? AND company_id = ?", o.remaining, o.market_id, o.owner_id, o.company_id);
    run(this.db, "UPDATE v_orders SET status = 'cancelled', reserved_cash = '0' WHERE id = ?", o.id);
  }

  /** Price-time priority matching. The resting order's price sets the trade price. */
  private match(orderId: string) {
    const o = get(this.db, "SELECT * FROM v_orders WHERE id = ?", orderId);
    const opp = o.side === "buy" ? "sell" : "buy";
    const book = all(this.db, `SELECT * FROM v_orders WHERE company_id = ? AND side = ? AND type = 'limit' AND status IN ('open','partially_filled') AND id != ?
      ORDER BY CAST(price AS REAL) ${o.side === "buy" ? "ASC" : "DESC"}, seq ASC`, o.company_id, opp, o.id);
    let remaining = o.remaining as number;
    for (const r of book) {
      if (remaining <= 0) break;
      const price = D(r.price);
      if (o.type === "limit" && (o.side === "buy" ? price.gt(o.price) : price.lt(o.price))) break;
      if (r.owner_id === o.owner_id) continue; // self-trade prevention
      let qty = Math.min(remaining, r.remaining);
      if (o.side === "buy") {
        // Incoming buyer must be able to pay at this price from its reservation.
        const cur = get(this.db, "SELECT reserved_cash FROM v_orders WHERE id = ?", o.id)!;
        const affordable = D(cur.reserved_cash).div(price).floor().toNumber();
        qty = Math.min(qty, affordable);
        if (qty <= 0) break;
      }
      const buy = o.side === "buy" ? o : r; const sell = o.side === "buy" ? r : o;
      this.settle(buy, sell, qty, price);
      remaining -= qty;
    }
  }

  private settle(buy: any, sell: any, qty: number, price: Decimal) {
    const amount = cents(price.mul(qty));
    const mkt = buy.market_id; const cid = buy.company_id;
    // Buyer: release reservation for this fill, debit cash, add shares.
    const bo = get(this.db, "SELECT * FROM v_orders WHERE id = ?", buy.id)!;
    const release = Decimal.min(D(bo.reserved_cash), amount.plus(0));
    const ba = get(this.db, "SELECT * FROM v_accounts WHERE market_id = ? AND owner_id = ?", mkt, buy.owner_id)!;
    run(this.db, "UPDATE v_accounts SET cash = ?, reserved_cash = ? WHERE market_id = ? AND owner_id = ?", cents(D(ba.cash).minus(amount)).toFixed(2), Decimal.max(0, cents(D(ba.reserved_cash).minus(release))).toFixed(2), mkt, buy.owner_id);
    const bh = get(this.db, "SELECT * FROM v_holdings WHERE market_id = ? AND owner_id = ? AND company_id = ?", mkt, buy.owner_id, cid);
    if (bh) run(this.db, "UPDATE v_holdings SET quantity = ?, avg_cost = ? WHERE market_id = ? AND owner_id = ? AND company_id = ?", bh.quantity + qty, cost6(D(bh.quantity).mul(bh.avg_cost).plus(amount).div(bh.quantity + qty)).toFixed(), mkt, buy.owner_id, cid);
    else run(this.db, "INSERT INTO v_holdings(market_id, owner_id, company_id, quantity, avg_cost) VALUES (?,?,?,?,?)", mkt, buy.owner_id, cid, qty, price.toFixed());
    // Seller: remove shares (and their reservation), credit cash.
    const sh = get(this.db, "SELECT * FROM v_holdings WHERE market_id = ? AND owner_id = ? AND company_id = ?", mkt, sell.owner_id, cid)!;
    run(this.db, "UPDATE v_holdings SET quantity = ?, reserved = ? WHERE market_id = ? AND owner_id = ? AND company_id = ?", sh.quantity - qty, Math.max(0, sh.reserved - qty), mkt, sell.owner_id, cid);
    const sa = get(this.db, "SELECT * FROM v_accounts WHERE market_id = ? AND owner_id = ?", mkt, sell.owner_id)!;
    run(this.db, "UPDATE v_accounts SET cash = ? WHERE market_id = ? AND owner_id = ?", cents(D(sa.cash).plus(amount)).toFixed(2), mkt, sell.owner_id);
    // Orders
    for (const ord of [buy, sell]) {
      const cur = get(this.db, "SELECT * FROM v_orders WHERE id = ?", ord.id)!;
      const rem = cur.remaining - qty;
      const newRes = ord === buy ? cents(D(cur.reserved_cash).minus(release)) : D(0);
      run(this.db, "UPDATE v_orders SET remaining = ?, status = ?, reserved_cash = ? WHERE id = ?", rem, rem === 0 ? "filled" : "partially_filled", (rem === 0 ? D(0) : newRes).toFixed(2), ord.id);
      if (rem === 0 && ord === buy && newRes.gt(0)) {
        const a2 = get(this.db, "SELECT reserved_cash FROM v_accounts WHERE market_id = ? AND owner_id = ?", mkt, buy.owner_id)!;
        run(this.db, "UPDATE v_accounts SET reserved_cash = ? WHERE market_id = ? AND owner_id = ?", Decimal.max(0, cents(D(a2.reserved_cash).minus(newRes))).toFixed(2), mkt, buy.owner_id);
      }
    }
    run(this.db, "INSERT INTO v_trades(id,market_id,company_id,price,quantity,buyer,seller,executed_at) VALUES (?,?,?,?,?,?,?,?)", uid(), mkt, cid, price.toFixed(), qty, buy.owner_id, sell.owner_id, nowIso());
    run(this.db, "UPDATE v_companies SET last_price = ? WHERE id = ?", price.toFixed(), cid);
  }

  // ───── Event engine ─────
  private recordEvent(marketId: string, companyId: string | null, template: string, headline: string, body: string, impact: unknown) {
    run(this.db, "INSERT INTO v_events(id,market_id,company_id,template,headline,body,impact,created_at) VALUES (?,?,?,?,?,?,?,?)", uid(), marketId, companyId, template, headline, body, JSON.stringify(impact), nowIso());
  }

  events(marketId: string, limit = 50) { return all(this.db, "SELECT e.*, c.ticker FROM v_events e LEFT JOIN v_companies c ON c.id = e.company_id WHERE e.market_id = ? ORDER BY e.created_at DESC LIMIT ?", marketId, limit).map((e) => ({ ...e, impact: JSON.parse(e.impact) })); }

  /** Apply a scenario event using the template's explicit rules. */
  triggerEvent(marketId: string, templateId: string, target?: { companyId?: string; industry?: string }, overrides?: Partial<EventTemplate["effects"]>) {
    const t = findTemplate(templateId); if (!t) throw bad("unknown_template", "Unknown event template");
    const listed = all(this.db, "SELECT * FROM v_companies WHERE market_id = ? AND status = 'listed'", marketId);
    if (!listed.length) throw bad("empty_market", "No listed companies");
    const fx = { ...t.effects, ...overrides };
    return tx(this.db, () => {
      if (t.scope === "company") {
        const pool = listed.filter((c) => !t.industries?.length || t.industries.includes(c.industry));
        const c = target?.companyId ? listed.find((x) => x.id === target.companyId) : pool[Math.floor(this.rand() * pool.length)];
        if (!c) throw bad("no_target", "No eligible company for this event");
        const applied = this.applyToCompany(c, fx.fairValuePct, fx.sentiment, fx.growthDelta ?? 0, fx.revenuePct ?? 0);
        this.recordEvent(marketId, c.id, t.id, fill(t.headline, c), t.body, { rule: t.id, scope: "company", ...fx, applied });
      } else if (t.scope === "industry") {
        const ind = target?.industry ?? listed[Math.floor(this.rand() * listed.length)].industry;
        const affected = listed.filter((c) => c.industry === ind).map((c) => ({ ticker: c.ticker, ...this.applyToCompany(c, fx.fairValuePct, fx.sentiment, 0, 0) }));
        this.recordEvent(marketId, null, t.id, t.headline.replace("{industry}", ind), t.body, { rule: t.id, scope: "industry", industry: ind, ...fx, affected });
      } else {
        const affected = listed.map((c) => { const k = t.sensitivity?.[c.industry] ?? 1; return { ticker: c.ticker, sensitivity: k, ...this.applyToCompany(c, fx.fairValuePct * k, fx.sentiment * Math.sign(k || 1), 0, 0) }; });
        run(this.db, "UPDATE v_markets SET sentiment = MAX(-1, MIN(1, sentiment + ?)), rate_level = rate_level + ? WHERE id = ?", fx.sentiment, t.rateDelta ?? 0, marketId);
        this.recordEvent(marketId, null, t.id, t.headline, t.body, { rule: t.id, scope: "market", ...fx, rateDelta: t.rateDelta ?? 0, affected });
      }
      return this.events(marketId, 1)[0];
    });
  }

  private applyToCompany(c: any, fvPct: number, sentiment: number, growthDelta: number, revenuePct: number) {
    const fv = px(D(c.fair_value).mul(1 + fvPct));
    const s = Math.max(-1, Math.min(1, c.sentiment + sentiment));
    run(this.db, "UPDATE v_companies SET fair_value = ?, sentiment = ?, growth = ?, revenue = ?, net_income = ? WHERE id = ?", fv.toFixed(), s, c.growth + growthDelta,
      D(c.revenue).mul(1 + revenuePct).toFixed(0), D(c.net_income).mul(1 + revenuePct * 2).toFixed(0), c.id);
    return { fairValueBefore: D(c.fair_value).toFixed(2), fairValueAfter: fv.toFixed(2), sentimentAfter: +s.toFixed(2) };
  }

  /** Periodic earnings: revenue grows at the company's growth rate; surprise vs. expectation moves fair value. */
  private earnings(c: any) {
    const q = Math.max(-0.2, c.growth) / 4;
    const surprise = (this.rand() - 0.45) * 0.12; // slight positive skew, like real reporting
    const rev = D(c.revenue).mul(1 + q + surprise / 2);
    const ni = D(c.net_income).mul(1 + q + surprise * 1.5);
    const fvPct = surprise * 1.2;
    const fv = px(D(c.fair_value).mul(1 + fvPct));
    run(this.db, "UPDATE v_companies SET revenue = ?, net_income = ?, fair_value = ?, sentiment = MAX(-1, MIN(1, sentiment + ?)) WHERE id = ?", rev.toFixed(0), ni.toFixed(0), fv.toFixed(), surprise * 3, c.id);
    this.recordEvent(c.market_id, c.id, "earnings", `${c.name} reports quarterly results: ${surprise >= 0 ? "beat" : "miss"} by ${(Math.abs(surprise) * 100).toFixed(1)}%`, `Revenue $${(rev.toNumber() / 1e6).toFixed(1)}M, net income $${(ni.toNumber() / 1e6).toFixed(1)}M.`,
      { rule: "earnings", surprisePct: +(surprise * 100).toFixed(2), fairValuePct: +(fvPct * 100).toFixed(2), fairValueAfter: fv.toFixed(2) });
  }

  // ───── Bots / tick ─────
  tick() {
    this.tickCount++;
    const markets = all(this.db, "SELECT * FROM v_markets");
    for (const m of markets) {
      const companies = all(this.db, "SELECT * FROM v_companies WHERE market_id = ? AND status = 'listed'", m.id);
      for (const c of companies) {
        try { tx(this.db, () => this.botsFor(m, c)); } catch { /* a bot order failing (e.g. inventory) never stops the market */ }
      }
      // Decay sentiment toward neutral.
      run(this.db, "UPDATE v_companies SET sentiment = sentiment * 0.98 WHERE market_id = ?", m.id);
      run(this.db, "UPDATE v_markets SET sentiment = sentiment * 0.99 WHERE id = ?", m.id);
      // Occasional events/earnings so markets stay alive. Rates are configurable per deployment.
      if (companies.length && this.rand() < 0.03) { const c = companies[Math.floor(this.rand() * companies.length)]; try { tx(this.db, () => this.earnings(c)); } catch {} }
      if (companies.length && this.rand() < 0.012) {
        const pool = TEMPLATES.flatMap((t) => Array(t.weight).fill(t.id)).filter((id) => !id.startsWith("rate_") || this.rand() < 0.3);
        try { this.triggerEvent(m.id, pool[Math.floor(this.rand() * pool.length)]); } catch {}
      }
    }
  }

  private botsFor(m: any, c: any) {
    // Market maker: cancel stale quotes, re-quote around a blend of last trade and fair value.
    for (const o of all(this.db, "SELECT * FROM v_orders WHERE company_id = ? AND owner_id = ? AND status IN ('open','partially_filled')", c.id, MM)) this.cancelInternal(o);
    const last = Number(c.last_price), fv = Number(c.fair_value);
    const mid = last * 0.8 + fv * 0.2 * (1 + 0.02 * (c.sentiment + m.sentiment));
    const spread = Math.max(0.01, mid * 0.004);
    const lot = Math.max(10, Math.round(c.shares_outstanding * 0.00005));
    const inv = get(this.db, "SELECT quantity - reserved AS free FROM v_holdings WHERE market_id = ? AND owner_id = ? AND company_id = ?", m.id, MM, c.id)?.free ?? 0;
    for (let lvl = 0; lvl < 4; lvl++) {
      const off = spread / 2 + lvl * spread;
      const q = Math.round(lot * (1 + lvl * 0.7));
      this.botOrder(m.id, c.id, MM, "buy", "limit", q, Math.max(0.01, mid - off));
      if (inv > q * (lvl + 1)) this.botOrder(m.id, c.id, MM, "sell", "limit", q, mid + off);
    }
    // Noise traders: random market orders biased by sentiment and the gap to fair value (price discovery).
    if (this.rand() < 0.6) {
      const gap = (fv - last) / last;
      const pBuy = 0.5 + Math.max(-0.3, Math.min(0.3, gap * 2 + 0.15 * (c.sentiment + m.sentiment)));
      const side = this.rand() < pBuy ? "buy" : "sell";
      const q = Math.max(1, Math.round(lot * (0.2 + this.rand() * 1.5)));
      const free = get(this.db, "SELECT quantity - reserved AS free FROM v_holdings WHERE market_id = ? AND owner_id = ? AND company_id = ?", m.id, NOISE, c.id)?.free ?? 0;
      if (side === "buy" || free >= q) this.botOrder(m.id, c.id, NOISE, side, "market", q);
    }
  }

  private botOrder(marketId: string, companyId: string, owner: string, side: "buy" | "sell", type: "market" | "limit", qty: number, price?: number) {
    const c = this.company(companyId);
    const id = uid();
    const ref = type === "limit" ? D(price!) : D(c.last_price).mul("1.15");
    const reserve = side === "buy" ? cents(ref.mul(qty)) : D(0);
    if (side === "buy") { const a = get(this.db, "SELECT reserved_cash FROM v_accounts WHERE market_id = ? AND owner_id = ?", marketId, owner)!; run(this.db, "UPDATE v_accounts SET reserved_cash = ? WHERE market_id = ? AND owner_id = ?", cents(D(a.reserved_cash).plus(reserve)).toFixed(2), marketId, owner); }
    else run(this.db, "UPDATE v_holdings SET reserved = reserved + ? WHERE market_id = ? AND owner_id = ? AND company_id = ?", qty, marketId, owner, companyId);
    run(this.db, "INSERT INTO v_orders(id,market_id,company_id,owner_id,side,type,price,quantity,remaining,reserved_cash,status,created_at,seq) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
      id, marketId, companyId, owner, side, type, type === "limit" ? px(price!).toFixed() : null, qty, qty, reserve.toFixed(2), "open", nowIso(), ++this.seq);
    this.match(id);
    const after = get(this.db, "SELECT * FROM v_orders WHERE id = ?", id);
    if (after.type === "market" && after.remaining > 0) this.cancelInternal(after);
  }

  leaderboard(marketId: string) {
    const m = this.market(marketId);
    const accts = all(this.db, "SELECT a.*, u.display_name FROM v_accounts a JOIN users u ON u.id = a.owner_id WHERE a.market_id = ?", marketId);
    return accts.map((a) => {
      const mv = all(this.db, "SELECT h.quantity, c.last_price FROM v_holdings h JOIN v_companies c ON c.id = h.company_id WHERE h.market_id = ? AND h.owner_id = ?", marketId, a.owner_id).reduce((s, h) => s.plus(D(h.quantity).mul(h.last_price)), D(0));
      const eq = cents(D(a.cash).plus(mv));
      return { userId: a.owner_id, name: a.display_name, equity: eq.toFixed(2), returnPct: eq.minus(m.starting_cash).div(m.starting_cash).mul(100).toFixed(2) };
    }).sort((x, y) => Number(y.equity) - Number(x.equity));
  }
}

const fill = (s: string, c: any) => s.replace("{name}", c.name).replace("{ticker}", c.ticker).replace("{industry}", c.industry);
