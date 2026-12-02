import { test } from "node:test";
import assert from "node:assert/strict";
import { adf, correlation, engleGranger, gauss, gaussianHMM, halfLife, kalmanHedge, kmeans, ols, rng } from "../src/quantlab/stats.js";
import { almgrenChriss, runExecutionLab } from "../src/quantlab/execution.js";
import { pairsStudy } from "../src/quantlab/pairs.js";
import { detectRegimes } from "../src/quantlab/regime.js";
import { enginePath, runMarketMaking } from "../src/meridian/native.js";
import type { Bar } from "../src/quantlab/backtest.js";

const r = rng(123);
const day = 86400;
const toBars = (closes: number[]): Bar[] => closes.map((c, i) => ({ time: 1_600_000_000 + i * day, open: c, high: c, low: c, close: c, volume: 1_000_000 }));

test("OLS recovers known coefficients", () => {
  const X = Array.from({ length: 500 }, () => [1, gauss(r), gauss(r)]);
  const y = X.map((x) => 2 + 3 * x[1] - 1.5 * x[2] + 0.1 * gauss(r));
  const fit = ols(y, X);
  assert.ok(Math.abs(fit.beta[0] - 2) < 0.03 && Math.abs(fit.beta[1] - 3) < 0.03 && Math.abs(fit.beta[2] + 1.5) < 0.03);
  assert.ok(fit.r2 > 0.99);
});

test("ADF: rejects a unit root for a stationary AR(1) but not for a random walk", () => {
  const rw = [0]; const ar = [0];
  for (let i = 1; i < 1000; i++) { rw.push(rw[i - 1] + gauss(r)); ar.push(0.7 * ar[i - 1] + gauss(r)); }
  assert.equal(adf(rw, 1).rejectAt, null);
  assert.equal(adf(ar, 1).rejectAt, "1%");
  assert.ok(Math.abs(halfLife(ar) - Math.log(2) / 0.3) < 0.8);   // AR(0.7): λ ≈ −0.3 ⇒ half-life ≈ 2.3 bars
});

test("Engle–Granger finds cointegration in a constructed pair; correlation alone does not imply it", () => {
  const x = [100]; for (let i = 1; i < 800; i++) x.push(x[i - 1] + gauss(r));
  const noise = [0]; for (let i = 1; i < 800; i++) noise.push(0.6 * noise[i - 1] + gauss(r) * 0.5);
  const y = x.map((v, i) => 5 + 1.5 * v + noise[i]);
  const eg = engleGranger(y, x);
  assert.ok(Math.abs(eg.beta - 1.5) < 0.05);
  assert.ok(eg.adf.rejectAt === "1%" || eg.adf.rejectAt === "5%");
  // Two independent random walks: often highly "correlated" in levels, but NOT cointegrated.
  const w1 = [0], w2 = [0]; for (let i = 1; i < 800; i++) { w1.push(w1[i - 1] + gauss(r)); w2.push(w2[i - 1] + gauss(r)); }
  assert.notEqual(engleGranger(w1, w2).adf.rejectAt, "1%");
});

test("Kalman filter tracks a hedge ratio that changes over time", () => {
  const x = Array.from({ length: 600 }, (_, i) => 50 + 10 * Math.sin(i / 30) + gauss(r));
  const beta = x.map((_, i) => (i < 300 ? 1 : 2));
  const y = x.map((v, i) => beta[i] * v + 0.2 * gauss(r));
  const k = kalmanHedge(y, x, 1e-3, 0.05);
  assert.ok(Math.abs(k.beta[280] - 1) < 0.15, `beta before switch ${k.beta[280]}`);
  assert.ok(Math.abs(k.beta[590] - 2) < 0.15, `beta after switch ${k.beta[590]}`);
});

test("k-means separates obvious clusters; Gaussian HMM separates calm vs volatile regimes", () => {
  const pts = [...Array.from({ length: 50 }, () => [gauss(r) * 0.1, gauss(r) * 0.1]), ...Array.from({ length: 50 }, () => [5 + gauss(r) * 0.1, 5 + gauss(r) * 0.1])];
  const km = kmeans(pts, 2, 3);
  assert.equal(new Set(km.labels.slice(0, 50)).size, 1);
  assert.notEqual(km.labels[0], km.labels[99]);
  const x = [...Array.from({ length: 300 }, () => 0.005 * gauss(r)), ...Array.from({ length: 300 }, () => 0.03 * gauss(r))];
  const hmm = gaussianHMM(x, 2);
  const calm = hmm.path[150], wild = hmm.path[450];
  assert.notEqual(calm, wild);
  assert.ok(hmm.sd[wild] > 3 * hmm.sd[calm]);
  assert.ok(hmm.path.slice(0, 300).filter((s) => s === calm).length > 270);
});

test("Pairs study: statistics come from the TRAIN window only; test window is out-of-sample", () => {
  const x = [100]; for (let i = 1; i < 500; i++) x.push(x[i - 1] * Math.exp(0.01 * gauss(r)));
  const s = [0]; for (let i = 1; i < 500; i++) s.push(0.85 * s[i - 1] + 0.01 * gauss(r));
  const y = x.map((v, i) => Math.exp(0.2 + 1.0 * Math.log(v) + s[i]));
  const res = pairsStudy(toBars(y), toBars(x), { method: "static", entryZ: 2, exitZ: 0.5, stopZ: 4, trainFraction: 0.5, capital: 100_000, commissionPerShare: 0, minCommission: 0, slippageBps: 0, kalmanDelta: 1e-4 });
  assert.equal(res.splitIndex, 250);
  assert.ok(res.stats.cointegrated);
  assert.ok(res.test.equity[0].time >= res.splitTime, "test equity starts at the split");
  assert.ok(res.train.trades.length > 0 && res.test.trades.length > 0);
  assert.ok(correlation(x, y) > 0.5);
});

test("Almgren–Chriss: λ→0 gives TWAP; higher risk aversion front-loads; execution lab completes the order", () => {
  const twap = almgrenChriss(10_000, 10, 0.5, 1e-3, 0, 0);
  assert.ok(twap.trades.every((n) => Math.abs(n - 1000) < 1e-6));
  const urgent = almgrenChriss(10_000, 10, 0.5, 1e-3, 0, 1e-3);
  assert.ok(urgent.trades[0] > urgent.trades[9] * 3, "risk-averse schedule trades much more at the start");
  const lab = runExecutionLab({ shares: 200_000, side: "buy", price: 100, volDaily: 0.02, adv: 5_000_000, intervals: 26, paths: 60, spreadBps: 2, kTemp: 0.5, kPerm: 0.3, lambda: 1e-6, povRate: 0.1, seed: 3 });
  for (const st of ["twap", "vwap", "pov", "almgren_chriss", "adaptive"]) assert.ok(Math.abs(lab.schedules[st].at(-1)! - 200_000) < 1e-6, `${st} completes`);
  const cost = (sc: string, st: string) => lab.results.find((x: any) => x.scenario === sc && x.strategy === st).meanBps;
  assert.ok(cost("low_liq", "twap") > cost("normal", "twap"), "lower liquidity costs more");
  assert.ok(cost("adverse_trend", "twap") > cost("normal", "twap"), "a trend against you costs more");
});

test("Regime detection flags the volatile half of a series and reports a forward check", () => {
  const closes = [100];
  for (let i = 1; i < 500; i++) closes.push(closes[i - 1] * Math.exp((i < 250 ? 0.006 : 0.035) * gauss(r) + (i < 250 ? 0.0008 : 0)));
  const res = detectRegimes(toBars(closes), 2);
  const late = res.series.slice(300).filter((s) => s.hmm === "high_volatility").length / 199;
  assert.ok(late > 0.8, `late high-vol share ${late}`);
  assert.ok(res.forwardCheck.length >= 2);
  assert.ok(res.hmm.states.every((s) => s.expectedDurationDays > 1));
});

test("C++ market-making lab: inventory-aware strategies hold less inventory than the naive one", { skip: !enginePath() && "C++ engine not built" }, async () => {
  const out = await runMarketMaking({ price: 100, volDaily: 0.02, sessions: 4, steps: 600, regime: "calm", gamma: 0.0001, k: 0.1, lambda: 0.3, seed: 5, pathRegime: "calm" });
  const get = (s: string) => out.results.find((x: any) => x.strategy === s);
  assert.equal(out.results.length, 4);
  assert.ok(get("avellaneda_stoikov").meanAbsInventory < get("basic").meanAbsInventory);
  assert.ok(get("inventory_skew").meanAbsInventory < get("basic").meanAbsInventory);
  assert.equal(out.paths.length, 4);
});
