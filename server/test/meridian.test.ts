import { test } from "node:test";
import assert from "node:assert/strict";
import { backtest, validateSpec, type Bar } from "../src/quantlab/backtest.js";
import { enginePath, runBenchmark, runPlayground } from "../src/meridian/native.js";

const day = 86400;
const mkBars = (closes: number[], opens?: number[]): Bar[] => closes.map((c, i) => ({ time: 1_700_000_000 + i * day, open: opens ? opens[i] : c, high: c, low: c, close: c, volume: 1000 }));
const noCosts = { capital: 10_000, allocation: 1, costs: { commissionPerShare: 0, minCommission: 0, slippageBps: 0 } };

test("QuantLab: signals execute at the NEXT bar's open (no look-ahead)", () => {
  // Bar 0 closes at 100, bar 1 opens at 200: buy & hold must fill at 200, not 100.
  const bars = mkBars([100, 200, 200], [100, 200, 200]);
  const r = backtest(bars, { type: "buy_and_hold" }, noCosts);
  assert.equal(r.trades[0].entryPrice, 200);
  assert.equal(r.trades[0].shares, 50);
  assert.equal(r.equity[0].value, 10_000);   // still all cash after bar 0
});

test("QuantLab: commissions and slippage reduce returns", () => {
  const closes = Array.from({ length: 300 }, (_, i) => 100 + 10 * Math.sin(i / 8) + i * 0.05);
  const bars = mkBars(closes);
  const spec = { type: "sma_cross", fast: 5, slow: 20 } as const;
  const free = backtest(bars, spec, noCosts);
  const costly = backtest(bars, spec, { ...noCosts, costs: { commissionPerShare: 0.05, minCommission: 5, slippageBps: 30 } });
  assert.ok(free.trades.length >= 5, "oscillating prices should produce several crossovers");
  assert.ok((costly.metrics.totalReturnPct as number) < (free.metrics.totalReturnPct as number));
  assert.ok((costly.metrics.feesPaid as number) > 0 && (costly.metrics.slippagePaid as number) > 0);
});

test("QuantLab: never spends more cash than available; validation catches bad params", () => {
  const bars = mkBars(Array.from({ length: 100 }, (_, i) => 50 + i));
  const r = backtest(bars, { type: "buy_and_hold" }, { capital: 10_000, allocation: 1, costs: { commissionPerShare: 0, minCommission: 25, slippageBps: 0 } });
  assert.ok(r.equity.every((e) => e.value > 0));
  assert.equal(r.trades[0].shares, Math.floor((10_000 - 25) / 51));
  assert.ok(validateSpec({ type: "sma_cross", fast: 50, slow: 20 }));
  assert.equal(validateSpec({ type: "sma_cross", fast: 10, slow: 30 }), null);
});

const hasEngine = !!enginePath();
test("MERIDIAN engine bridge: playground reproduces the price-time priority example", { skip: !hasEngine && "C++ engine not built" }, async () => {
  const r = await runPlayground([
    { owner: 1, side: "buy", type: "limit", price: 200, qty: 100 },   // Alice
    { owner: 2, side: "buy", type: "limit", price: 202, qty: 150 },   // Bob
    { owner: 3, side: "buy", type: "limit", price: 201, qty: 200 },   // Charlie
    { owner: 4, side: "sell", type: "limit", price: 201, qty: 100 },  // David → hits Bob @ 202
  ]);
  const david = r.steps[3];
  assert.equal(david.trades.length, 1);
  assert.deepEqual({ buyId: david.trades[0].buyId, price: david.trades[0].price, qty: david.trades[0].qty }, { buyId: 2, price: 202, qty: 100 });
  assert.deepEqual(r.book.bids[0], { price: 202, qty: 50 });
});

test("MERIDIAN engine bridge: all three books agree on a benchmark workload", { skip: !hasEngine && "C++ engine not built" }, async () => {
  const out = await runBenchmark({ impl: "all", orders: 10_000, seed: 3, producers: 0, repeat: 1, profile: "balanced" });
  assert.equal(out.results.length, 3);
  assert.equal(new Set(out.results.map((x: any) => x.checksum)).size, 1);
  assert.ok(out.results.every((x: any) => x.throughputPerSec > 0 && x.latencyNs.p99 >= x.latencyNs.p50));
});

test("QuantLab: every metric is populated after closed trades", () => {
  const closes = Array.from({ length: 300 }, (_, i) => 100 + 10 * Math.sin(i / 8) + i * 0.05);
  const r = backtest(mkBars(closes), { type: "sma_cross", fast: 5, slow: 20 }, noCosts);
  for (const k of ["totalReturnPct", "sharpe", "maxDrawdownPct", "winRatePct", "avgTradeReturnPct", "exposurePct"]) assert.equal(typeof (r.metrics as any)[k], "number", k);
});

test("Arena order book: engine-built simulated depth is well-formed and labelled", { skip: !hasEngine && "C++ engine not built" }, async () => {
  const { simulatedDepth } = await import("../src/meridian/native.js");
  const d = await simulatedDepth("TEST", 198.72, 7);
  assert.equal(d.bids.length, 7); assert.equal(d.asks.length, 7);
  assert.ok(d.bids[0].price < 198.72 && d.asks[0].price > 198.72, "spread straddles the reference price");
  assert.ok(d.bids.every((b: any, i: number) => i === 0 || b.price < d.bids[i - 1].price), "bids descend");
  assert.ok(d.asks.every((a: any, i: number) => i === 0 || a.price > d.asks[i - 1].price), "asks ascend");
  assert.ok(d.bids.every((b: any) => b.qty > 0 && b.qty % 50 === 0));
  assert.equal(d.dataType, "simulated");
  assert.match(d.source, /not the real exchange book/);
});

test("Order book for expensive and tiny prices stays small (BTC, BRK.A, SHIB) — regression for a server-killing 370 MB ladder", { skip: !hasEngine && "C++ engine not built" }, async () => {
  const { simulatedDepth, ladderBand } = await import("../src/meridian/native.js");
  assert.equal(ladderBand(35_854), 17_927);          // a $358 stock: ±50% as before
  assert.equal(ladderBand(5_927_800), 200_000);      // $59,278 BTC: capped
  for (const [sym, px] of [["BTC-USD", 59_278.09], ["BRK.A", 712_000], ["SHIB-USD", 0.00001234], ["AAPL", 358.54]] as const) {
    const t0 = Date.now();
    const d = await simulatedDepth(sym, px, 15);
    assert.equal(d.bids.length, 15, `${sym} bids`); assert.equal(d.asks.length, 15, `${sym} asks`);
    assert.ok(d.bids[0].price < px && d.asks[0].price > px, `${sym} spread straddles the price`);
    assert.ok(Date.now() - t0 < 3000, `${sym} took ${Date.now() - t0} ms`);
  }
});
