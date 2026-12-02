import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openDb, get, run } from "../src/db/db.js";
import { TradingEngine, type PriceSource } from "../src/engine/trading.js";
import type { Quote } from "../src/market/types.js";
import { classify, parseOcc, occSymbol } from "../src/market/instruments.js";
import { normaliseCurrency } from "../src/market/yahoo.js";
import { blackScholes, simulatedExpirations } from "../src/market/options.js";

/** Fake prices with the multi-asset quote fields (currency, fxToUsd, multiplier, marketOpen). */
class Prices implements PriceSource {
  q: Record<string, Partial<Quote> & { price: string }> = {
    "HSBA.L": { price: "12.688", currency: "GBP", fxToUsd: "1.31", marketOpen: true },
    "BTC-USD": { price: "60000", marketOpen: true },
    "AAPL261218C00200000": { price: "3.10", multiplier: 100 },
    AAPL: { price: "205" },
  };
  quote = async (s: string): Promise<Quote | null> => {
    const x = this.q[s]; if (!x) return null;
    return { source: "test", sourceLabel: "test", dataType: "simulated", asOf: new Date().toISOString(), symbol: s, prevClose: x.price, open: "", high: "", low: "", change: "0", changePct: "0", volume: 0, avgVolume: 0, bid: x.price, ask: x.price, week52High: "", week52Low: "", ...x } as Quote;
  };
  liquidity = () => 1_000_000;
  session = () => ({ tradingOpen: true, enforced: true });
  security = (s: string) => (this.q[s] ? { symbol: s, tradable: 1 } : undefined);
}
const opts = { fees: { perShare: "0.005", minimum: "1.00", maxPctOfNotional: "0.01" }, slippage: { baseBps: "0", impactBps: "0" }, maxParticipation: "1" };

function setup(now = new Date("2026-12-01T15:00:00Z")) {
  const db = openDb(":memory:");
  for (const [s, t] of [["HSBA.L", "equity"], ["BTC-USD", "crypto"], ["AAPL261218C00200000", "option"], ["AAPL", "equity"]]) run(db, "INSERT INTO securities(symbol,name,exchange,asset_type,tradable) VALUES (?,?,?,?,1)", s, s, "T", t);
  run(db, "INSERT INTO users(id,email,display_name,password_hash,created_at) VALUES ('u1','a@b.c','A','x','now')");
  const prices = new Prices();
  const eng = new TradingEngine(db, prices, { ...opts, now: () => now });
  const acct = eng.createAccount("u1", "100000");
  const cash = () => get(db, "SELECT cash FROM accounts WHERE id = ?", acct).cash;
  const pos = (s: string) => get(db, "SELECT * FROM positions WHERE account_id = ? AND symbol = ?", acct, s);
  return { db, prices, eng, acct, cash, pos };
}

test("symbols are classified by shape; OCC option symbols round-trip; pence become pounds", () => {
  assert.equal(classify("AAPL"), "us_equity"); assert.equal(classify("BRK.B"), "us_equity");
  assert.equal(classify("HSBA.L"), "global_equity"); assert.equal(classify("RELIANCE.BO"), "global_equity"); assert.equal(classify("7203.T"), "global_equity");
  assert.equal(classify("^N225"), "index"); assert.equal(classify("GBPUSD=X"), "fx"); assert.equal(classify("BTC-USD"), "crypto");
  assert.equal(classify("AAPL261218C00200000"), "option");
  assert.deepEqual(parseOcc("AAPL261218P00187500"), { underlying: "AAPL", expiration: "2026-12-18", right: "put", strike: 187.5 });
  assert.equal(occSymbol("SPY", "2027-01-15", "call", 600), "SPY270115C00600000");
  assert.deepEqual(normaliseCurrency("GBp"), { currency: "GBP", divisor: 100 });
});

test("a London stock settles in USD at the live FX rate; cost basis is USD per share", async () => {
  const { eng, acct, cash, pos } = setup();
  const { order } = await eng.placeOrder(acct, { symbol: "HSBA.L", side: "buy", type: "market", quantity: 100 }, "k1");
  assert.equal(order.status, "filled");
  assert.equal(order.avg_fill_price, "12.688"); // fill price stays in GBP
  assert.equal(cash(), "98336.87"); // 100 × £12.688 × 1.31 = $1,662.13 + $1 fee
  assert.equal(pos("HSBA.L").avg_cost, "16.6313");
  assert.ok(eng.verifyLedger(acct).ok);
});

test("each market has its own hours: a closed London market keeps the order working", async () => {
  const { eng, acct, prices } = setup();
  prices.q["HSBA.L"].marketOpen = false;
  const { order } = await eng.placeOrder(acct, { symbol: "HSBA.L", side: "buy", type: "market", quantity: 10 }, "k1");
  assert.equal(order.status, "open");
  prices.q["HSBA.L"].marketOpen = true;
  await eng.processOpenOrders();
  assert.equal(eng.getOrder(order.id).status, "filled");
});

test("crypto trades in fractions with a 0.25% fee; more than 8 decimals is rejected", async () => {
  const { eng, acct, cash, pos } = setup();
  const { order } = await eng.placeOrder(acct, { symbol: "BTC-USD", side: "buy", type: "market", quantity: "0.015" }, "k1");
  assert.equal(order.status, "filled");
  assert.equal(pos("BTC-USD").quantity, "0.015");
  assert.equal(cash(), "99097.75"); // $900 + $2.25
  await assert.rejects(eng.placeOrder(acct, { symbol: "BTC-USD", side: "buy", type: "market", quantity: "0.000000001" }, "k2"), /at most 8 decimals/);
  const sell = await eng.placeOrder(acct, { symbol: "BTC-USD", side: "sell", type: "market", quantity: "0.005" }, "k3");
  assert.equal(sell.order.status, "filled");
  assert.equal(pos("BTC-USD").quantity, "0.01");
});

test("options: whole contracts × 100, $0.65/contract, cash-settled at expiry from the underlying's close", async () => {
  const { db, eng, acct, cash, pos } = setup();
  const sym = "AAPL261218C00200000";
  await assert.rejects(eng.placeOrder(acct, { symbol: sym, side: "buy", type: "market", quantity: "1.5" }, "k0"), /whole number of contracts/);
  const { order } = await eng.placeOrder(acct, { symbol: sym, side: "buy", type: "market", quantity: 2 }, "k1");
  assert.equal(order.status, "filled");
  assert.equal(cash(), "99378.70"); // 2 × $3.10 × 100 = $620 + $1.30
  assert.equal(pos(sym).avg_cost, "310.65");

  // The day after expiry: AAPL closed at $210 → intrinsic $10 → 2 × $10 × 100 = $2,000
  const later = new TradingEngine(db, new Prices(), { ...opts, now: () => new Date("2026-12-21T15:00:00Z") });
  assert.equal(await later.settleExpiredOptions(async (u, d) => (u === "AAPL" && d === "2026-12-18" ? 210 : null)), 1);
  assert.equal(pos(sym).quantity, "0");
  assert.equal(pos(sym).realized_pnl, "1378.70");
  assert.equal(cash(), "101378.70");
  assert.equal(await later.settleExpiredOptions(async () => 210), 0, "settles exactly once");
  assert.ok(later.verifyLedger(acct).ok);
  await assert.rejects(later.placeOrder(acct, { symbol: sym, side: "buy", type: "market", quantity: 1 }, "k9"), /expired/);
});

test("Black–Scholes: put–call parity holds; simulated expirations are Fridays, moved before holidays", () => {
  const S = 100, K = 105, T = 0.25, r = 0.04;
  const c = blackScholes("call", S, K, T, 0.3, r).price, p = blackScholes("put", S, K, T, 0.3, r).price;
  assert.ok(Math.abs(c - p - (S - K * Math.exp(-r * T))) < 1e-6);
  const ex = simulatedExpirations(new Date("2026-11-28T15:00:00Z"));
  assert.ok(ex.length >= 8);
  assert.ok(ex.includes("2026-12-24") && !ex.includes("2026-12-25"), "Christmas Friday → Thursday expiry");
  assert.ok(ex.includes("2026-12-31") && !ex.includes("2027-01-01"), "New Year's Day Friday → Thursday expiry");
  assert.ok(ex.every((d) => [4, 5].includes(new Date(`${d}T12:00:00Z`).getUTCDay())));
});

test("old databases are migrated so securities accept option contracts", () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "vq-")), "old.db");
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE securities (symbol TEXT PRIMARY KEY, name TEXT NOT NULL, exchange TEXT NOT NULL, asset_type TEXT NOT NULL CHECK (asset_type IN ('equity','etf','index','crypto')), sector TEXT, industry TEXT, country TEXT NOT NULL DEFAULT 'US', currency TEXT NOT NULL DEFAULT 'USD', tradable INTEGER NOT NULL DEFAULT 1);
    INSERT INTO securities(symbol,name,exchange,asset_type) VALUES ('AAPL','Apple','NASDAQ','equity');`);
  old.close();
  const db = openDb(file);
  run(db, "INSERT INTO securities(symbol,name,exchange,asset_type) VALUES ('AAPL261218C00200000','AAPL call','OPRA','option')");
  assert.equal(get(db, "SELECT COUNT(*) AS n FROM securities").n, 2);
  assert.equal(get(db, "SELECT name FROM securities WHERE symbol = 'AAPL'").name, "Apple");
  db.close();
});

test("cross-listings: US ADR ↔ home listing lookup (HDB ↔ HDFCBANK.NS/.BO)", async () => {
  const { findCrossListing, CROSS_LISTINGS } = await import("../src/market/instruments.js");
  assert.equal(findCrossListing("HDB")?.home, "HDFCBANK.NS");
  assert.equal(findCrossListing("HDFCBANK.NS")?.us, "HDB");
  assert.equal(findCrossListing("HDFCBANK.BO")?.ratio, 3, "BSE twin maps to the same company");
  assert.equal(findCrossListing("AAPL"), undefined);
  assert.equal(new Set(CROSS_LISTINGS.map((c) => c.us)).size, CROSS_LISTINGS.length, "no duplicate US symbols");
  assert.ok(CROSS_LISTINGS.every((c) => classify(c.home) === "global_equity" && classify(c.us) === "us_equity" && c.ratio > 0));
  // HDB parity with Friday 27 Nov 2026 closes: ₹857.25 × 3 × 0.0107538 $/₹ = $27.66 vs $28.53 → +3.2% ADR premium
  const homeInUsd = 857.25 * 3 * 0.0107538445;
  assert.equal(homeInUsd.toFixed(2), "27.66");
  assert.equal(((28.53 / homeInUsd - 1) * 100).toFixed(1), "3.2");
});
