import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { openDb, get, all, run, type DB } from "../src/db/db.js";
import { TradingEngine, type PriceSource } from "../src/engine/trading.js";
import type { Quote } from "../src/market/types.js";

class FakePrices implements PriceSource {
  prices: Record<string, number> = { AAPL: 100, MSFT: 200 };
  liq = 1_000_000;
  open = true;
  quote = async (s: string): Promise<Quote | null> => {
    const p = this.prices[s]; if (p === undefined) return null;
    return { source: "test", sourceLabel: "test", dataType: "simulated", asOf: new Date().toISOString(), symbol: s, price: String(p), prevClose: String(p), open: String(p), high: String(p), low: String(p), change: "0", changePct: "0", volume: 0, avgVolume: 0, bid: String(p), ask: String(p), week52High: String(p), week52Low: String(p) };
  };
  liquidity = () => this.liq;
  session = () => ({ tradingOpen: this.open });
  security = (s: string) => (this.prices[s] !== undefined ? { symbol: s, tradable: 1 } : s === "^GSPC" ? { symbol: s, tradable: 0 } : undefined);
}

let db: DB; let prices: FakePrices; let eng: TradingEngine; let acct: string;
const opts = { fees: { perShare: "0.005", minimum: "1.00", maxPctOfNotional: "0.01" }, slippage: { baseBps: "0", impactBps: "0" }, maxParticipation: "1" };

beforeEach(() => {
  db = openDb(":memory:");
  for (const s of ["AAPL", "MSFT", "^GSPC"]) run(db, "INSERT INTO securities(symbol,name,exchange,asset_type,tradable) VALUES (?,?,?,?,?)", s, s, "TEST", s.startsWith("^") ? "index" : "equity", s.startsWith("^") ? 0 : 1);
  run(db, "INSERT INTO users(id,email,display_name,password_hash,created_at) VALUES ('u1','a@b.c','A','x','now')");
  prices = new FakePrices();
  eng = new TradingEngine(db, prices, opts);
  acct = eng.createAccount("u1", "100000");
});

const cash = () => get(db, "SELECT cash, reserved_cash FROM accounts WHERE id = ?", acct);
const pos = (s = "AAPL") => get(db, "SELECT * FROM positions WHERE account_id = ? AND symbol = ?", acct, s);

test("market buy fills, debits cash incl. fee, records ledger", async () => {
  const { order } = await eng.placeOrder(acct, { symbol: "AAPL", side: "buy", type: "market", quantity: 10 }, "k1");
  assert.equal(order.status, "filled");
  assert.equal(cash().cash, "98999.00"); // 1000 notional + $1 min fee
  assert.equal(cash().reserved_cash, "0.00");
  assert.equal(pos().quantity, "10");
  assert.equal(pos().avg_cost, "100.1"); // fee capitalised into cost basis
  assert.ok(eng.verifyLedger(acct).ok);
});

test("idempotency key prevents duplicate orders", async () => {
  await eng.placeOrder(acct, { symbol: "AAPL", side: "buy", type: "market", quantity: 10 }, "same");
  const again = await eng.placeOrder(acct, { symbol: "AAPL", side: "buy", type: "market", quantity: 10 }, "same");
  assert.equal(again.duplicate, true);
  assert.equal(all(db, "SELECT * FROM orders").length, 1);
  assert.equal(pos().quantity, "10");
  await assert.rejects(() => eng.placeOrder(acct, { symbol: "AAPL", side: "buy", type: "market", quantity: 11 }, "same"), /different order/);
});

test("rejects when buying power insufficient", async () => {
  const { order } = await eng.placeOrder(acct, { symbol: "AAPL", side: "buy", type: "market", quantity: 5000 }, "big");
  assert.equal(order.status, "rejected");
  assert.match(order.reject_reason, /buying power/);
  assert.equal(cash().cash, "100000.00");
});

test("cannot sell shares you do not own (no shorting) and cannot trade indices", async () => {
  const { order } = await eng.placeOrder(acct, { symbol: "AAPL", side: "sell", type: "market", quantity: 1 }, "s1");
  assert.equal(order.status, "rejected");
  await assert.rejects(() => eng.placeOrder(acct, { symbol: "^GSPC", side: "buy", type: "market", quantity: 1 }, "i1"), /not tradable/);
  await assert.rejects(() => eng.placeOrder(acct, { symbol: "AAPL", side: "buy", type: "market", quantity: 1.5 }, "f1"), /whole number/);
});

test("sell computes realized P&L net of fees and average cost", async () => {
  await eng.placeOrder(acct, { symbol: "AAPL", side: "buy", type: "market", quantity: 100 }, "b1"); // cost 10000 + 1 fee => avg 100.01
  prices.prices.AAPL = 110;
  const { order } = await eng.placeOrder(acct, { symbol: "AAPL", side: "sell", type: "market", quantity: 50 }, "s1");
  assert.equal(order.status, "filled");
  const fill = get(db, "SELECT * FROM fills WHERE order_id = ?", order.id);
  // proceeds 5500 - 1 fee = 5499; cost 50 * 100.01 = 5000.5 => 498.50
  assert.equal(fill.realized_pnl, "498.50");
  assert.equal(pos().quantity, "50");
  assert.equal(cash().cash, String((100000 - 10001 + 5499).toFixed(2)));
  assert.ok(eng.verifyLedger(acct).ok);
});

test("limit buy rests, reserves cash, fills when price crosses, cancellation releases reservation", async () => {
  const { order } = await eng.placeOrder(acct, { symbol: "AAPL", side: "buy", type: "limit", quantity: 10, limitPrice: 95 }, "l1");
  assert.equal(order.status, "open");
  assert.equal(cash().reserved_cash, "951.00");
  await eng.processOpenOrders();
  assert.equal(eng.getOrder(order.id).status, "open");
  prices.prices.AAPL = 94;
  await eng.processOpenOrders();
  const o = eng.getOrder(order.id);
  assert.equal(o.status, "filled");
  assert.equal(o.avg_fill_price, "94"); // fills at the better market price, never worse than limit
  assert.equal(cash().reserved_cash, "0.00");

  const { order: o2 } = await eng.placeOrder(acct, { symbol: "AAPL", side: "buy", type: "limit", quantity: 10, limitPrice: 50 }, "l2");
  assert.equal(cash().reserved_cash, "501.00");
  eng.cancelOrder(acct, o2.id);
  assert.equal(cash().reserved_cash, "0.00");
  assert.throws(() => eng.cancelOrder(acct, o2.id), /cannot be cancelled/);
});

test("stop loss triggers only when price falls through the stop", async () => {
  await eng.placeOrder(acct, { symbol: "AAPL", side: "buy", type: "market", quantity: 10 }, "b");
  await assert.rejects(() => eng.placeOrder(acct, { symbol: "AAPL", side: "sell", type: "stop", quantity: 10, stopPrice: 105 }, "bad"), /below the current price/);
  const { order } = await eng.placeOrder(acct, { symbol: "AAPL", side: "sell", type: "stop", quantity: 10, stopPrice: 90 }, "s");
  assert.equal(pos().reserved_qty, "10");
  prices.prices.AAPL = 91; await eng.processOpenOrders();
  assert.equal(eng.getOrder(order.id).status, "open");
  prices.prices.AAPL = 89; await eng.processOpenOrders();
  assert.equal(eng.getOrder(order.id).status, "filled");
  assert.equal(pos().quantity, "0");
});

test("stop-limit triggers then respects limit", async () => {
  await eng.placeOrder(acct, { symbol: "AAPL", side: "buy", type: "market", quantity: 10 }, "b");
  const { order } = await eng.placeOrder(acct, { symbol: "AAPL", side: "sell", type: "stop_limit", quantity: 10, stopPrice: 95, limitPrice: 94 }, "sl");
  prices.prices.AAPL = 93; await eng.processOpenOrders(); // triggered but bid < limit
  let o = eng.getOrder(order.id);
  assert.equal(o.triggered, 1); assert.equal(o.status, "open");
  prices.prices.AAPL = 94.5; await eng.processOpenOrders();
  o = eng.getOrder(order.id);
  assert.equal(o.status, "filled");
});

test("trailing stop ratchets with high-water mark", async () => {
  await eng.placeOrder(acct, { symbol: "AAPL", side: "buy", type: "market", quantity: 10 }, "b");
  const { order } = await eng.placeOrder(acct, { symbol: "AAPL", side: "sell", type: "trailing_stop", quantity: 10, trailPercent: 10 }, "t");
  prices.prices.AAPL = 120; await eng.processOpenOrders();
  let o = eng.getOrder(order.id);
  assert.equal(o.stop_price, "108"); assert.equal(o.status, "open");
  prices.prices.AAPL = 110; await eng.processOpenOrders();
  assert.equal(eng.getOrder(order.id).stop_price, "108"); // doesn't move down
  prices.prices.AAPL = 107; await eng.processOpenOrders();
  o = eng.getOrder(order.id);
  assert.equal(o.status, "filled");
});

test("take-profit sells when target reached", async () => {
  await eng.placeOrder(acct, { symbol: "AAPL", side: "buy", type: "market", quantity: 10 }, "b");
  const { order } = await eng.placeOrder(acct, { symbol: "AAPL", side: "sell", type: "take_profit", quantity: 10, limitPrice: 120 }, "tp");
  prices.prices.AAPL = 119; await eng.processOpenOrders();
  assert.equal(eng.getOrder(order.id).status, "open");
  prices.prices.AAPL = 121; await eng.processOpenOrders();
  assert.equal(eng.getOrder(order.id).status, "filled");
});

test("partial fills when liquidity is limited", async () => {
  prices.liq = 30; // maxParticipation=1 => 30 shares per tick
  const { order } = await eng.placeOrder(acct, { symbol: "AAPL", side: "buy", type: "market", quantity: 100 }, "p");
  assert.equal(order.status, "partially_filled"); assert.equal(order.filled_qty, "30");
  await eng.processOpenOrders(); await eng.processOpenOrders(); await eng.processOpenOrders();
  const o = eng.getOrder(order.id);
  assert.equal(o.status, "filled"); assert.equal(o.filled_qty, "100");
  assert.equal(all(db, "SELECT * FROM fills WHERE order_id = ?", order.id).length, 4);
  assert.equal(cash().reserved_cash, "0.00");
  assert.ok(eng.verifyLedger(acct).ok);
});

test("slippage worsens buy price proportional to size", async () => {
  const e2 = new TradingEngine(db, prices, { ...opts, slippage: { baseBps: "10", impactBps: "0" } });
  const { order } = await e2.placeOrder(acct, { symbol: "AAPL", side: "buy", type: "market", quantity: 10 }, "slip");
  assert.equal(order.avg_fill_price, "100.1");
});

test("market closed: market orders queue until open", async () => {
  prices.open = false;
  const { order } = await eng.placeOrder(acct, { symbol: "AAPL", side: "buy", type: "market", quantity: 1 }, "c");
  assert.equal(order.status, "open");
  await eng.processOpenOrders();
  assert.equal(eng.getOrder(order.id).status, "open");
  prices.open = true; await eng.processOpenOrders();
  assert.equal(eng.getOrder(order.id).status, "filled");
});

test("dividends credit cash once; splits adjust shares and cost basis", async () => {
  await eng.placeOrder(acct, { symbol: "AAPL", side: "buy", type: "market", quantity: 10 }, "b");
  const before = Number(cash().cash);
  eng.createCorporateAction({ symbol: "AAPL", type: "cash_dividend", amount: "0.25", exDate: "2000-01-01" });
  assert.equal(eng.processCorporateActions(), 1);
  assert.equal(eng.processCorporateActions(), 0);
  assert.equal(Number(cash().cash), before + 2.5);
  eng.createCorporateAction({ symbol: "AAPL", type: "split", ratio: "2", exDate: "2000-01-01" });
  eng.processCorporateActions();
  assert.equal(pos().quantity, "20");
  assert.equal(pos().avg_cost, "50.05");
  assert.ok(eng.verifyLedger(acct).ok);
});

test("ledger is append-only", () => {
  assert.throws(() => run(db, "UPDATE ledger_entries SET amount = '1'"), /append-only/);
});
