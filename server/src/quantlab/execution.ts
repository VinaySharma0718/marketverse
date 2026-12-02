/**
 * Optimal execution laboratory: how should an investor buy X shares within one trading day?
 *
 * Price model (Almgren–Chriss style, linear impact), per interval j = 1..N (τ = 1/N day):
 *   S_j = S_{j−1} + σ_int·Z_j + drift_int + γ·n_j                (permanent impact of our own trading)
 *   execution price of slice j = S_{j−1} + ε + η_j·n_j            (half-spread + temporary impact)
 *   η_j = κ_tmp · σ_int / V_j          → buying 100% of an interval's volume costs κ_tmp interval-sigmas
 *   γ   = κ_perm · σ_daily·S0 / ADV    → buying a full day's volume moves the price κ_perm daily-sigmas
 * Cost = implementation shortfall = Σ n_j·(exec_j − S0), reported in basis points of X·S0.
 *
 * Strategies:
 *   TWAP      equal slices
 *   VWAP      slices ∝ the expected intraday volume profile (U-shaped)
 *   POV       trade ρ × the volume that actually printed in each interval
 *   Almgren–Chriss   x_j = X·sinh(κ(N−j))/sinh(κN): optimal trade-off between impact and risk
 *                    (risk aversion λ; λ→0 gives TWAP, large λ front-loads)
 *   Adaptive  starts from the A–C schedule, scales each slice by the liquidity actually available
 *             (realised/expected volume), caps participation at 20%, and catches up at the end.
 * All strategies face identical random paths (common random numbers) in every scenario.
 */
import { gauss, rng } from "./stats.js";

export interface ExecParams {
  shares: number; side: "buy" | "sell";
  price: number; volDaily: number; adv: number;          // calibrated from real market data
  intervals: number; paths: number;
  spreadBps: number; kTemp: number; kPerm: number;
  lambda: number;                                          // Almgren–Chriss risk aversion (per $²)
  povRate: number; seed: number;
}

export const SCENARIOS = [
  { id: "normal", name: "Normal", volMult: 1, liqMult: 1, drift: 0 },
  { id: "high_vol", name: "High volatility", volMult: 2.5, liqMult: 1, drift: 0 },
  { id: "low_liq", name: "Low liquidity", volMult: 1, liqMult: 0.3, drift: 0 },
  { id: "adverse_trend", name: "Price trending against you", volMult: 1, liqMult: 1, drift: 1.0 },
  { id: "crisis", name: "Liquidity crisis", volMult: 2, liqMult: 0.2, drift: 0.5 },
] as const;
export const STRATS = ["twap", "vwap", "pov", "almgren_chriss", "adaptive"] as const;
type Strat = (typeof STRATS)[number];

const profile = (N: number) => { const w = Array.from({ length: N }, (_, j) => 1 + 1.5 * (((j + 0.5) / N - 0.5) * 2) ** 2); const s = w.reduce((a, b) => a + b, 0); return w.map((v) => v / s); };

/** Almgren–Chriss holdings trajectory (discrete): cosh(κ) = 1 + λσ²/(2η̃), η̃ = η − γ/2. */
export function almgrenChriss(X: number, N: number, sigmaInt: number, eta: number, gamma: number, lambda: number) {
  const etaT = Math.max(eta - gamma / 2, eta * 0.1);
  const kappa = Math.acosh(1 + (lambda * sigmaInt * sigmaInt) / (2 * etaT));
  const x = Array.from({ length: N + 1 }, (_, j) => (kappa < 1e-9 ? X * (1 - j / N) : (X * Math.sinh(kappa * (N - j))) / Math.sinh(kappa * N)));
  return { kappa, holdings: x, trades: x.slice(1).map((v, j) => x[j] - v) };
}

export function runExecutionLab(p: ExecParams) {
  const N = p.intervals, X = p.shares, sgn = p.side === "buy" ? 1 : -1;
  const prof = profile(N);
  const results: any[] = [];
  const schedules: Record<string, number[]> = {};
  const histograms: Record<string, number[]> = {};
  for (const sc of SCENARIOS) {
    const sigmaInt = p.volDaily * sc.volMult * p.price * Math.sqrt(1 / N);
    const advS = p.adv * sc.liqMult;
    const expVol = prof.map((w) => w * advS);
    const eps = (p.price * p.spreadBps) / 2 / 10_000;
    const gamma = (p.kPerm * p.volDaily * p.price) / p.adv;              // permanent impact uses NORMAL liquidity (market depth)
    const etaAvg = (p.kTemp * sigmaInt) / (advS / N);
    const ac = almgrenChriss(X, N, sigmaInt, etaAvg, gamma, p.lambda);
    const driftInt = (sgn * sc.drift * p.volDaily * p.price) / N;        // positive drift = moves against us
    const costs: Record<Strat, number[]> = { twap: [], vwap: [], pov: [], almgren_chriss: [], adaptive: [] };
    const maxPart: Record<Strat, number[]> = { twap: [], vwap: [], pov: [], almgren_chriss: [], adaptive: [] };
    for (let path = 0; path < p.paths; path++) {
      // Same random draws in EVERY scenario and for every strategy (common random numbers): differences
      // between cells then come from the scenario/strategy, not from luck. (Path noise is ~100× larger
      // than the effects being compared, so without this the comparisons are meaningless.)
      const r = rng(p.seed * 7919 + path * 104729);
      const Z = Array.from({ length: N }, () => gauss(r));
      const realVol = expVol.map((v) => v * Math.exp(0.35 * gauss(r) - 0.06125));   // lognormal, mean-preserving
      for (const st of STRATS) {
        let S = p.price, remaining = X, cost = 0, mp = 0;
        const sched: number[] = [];
        for (let j = 0; j < N; j++) {
          let n: number;
          const last = j === N - 1;
          switch (st) {
            case "twap": n = X / N; break;
            case "vwap": n = X * prof[j]; break;
            case "pov": n = last ? remaining : Math.min(remaining, p.povRate * realVol[j]); break;
            case "almgren_chriss": n = ac.trades[j]; break;
            case "adaptive": {
              const base = ac.trades[j] * Math.min(2, Math.max(0.5, realVol[j] / expVol[j]));
              const behind = remaining - ac.holdings[j + 1];                  // shares we are behind the A–C plan
              n = last ? remaining : Math.min(remaining, Math.max(0, Math.min(base + 0.25 * Math.max(0, behind), 0.2 * realVol[j])));
              break;
            }
          }
          n = Math.min(remaining, Math.max(0, n));
          if (last) n = remaining;
          const eta = (p.kTemp * sigmaInt) / realVol[j];
          const execPx = S + sgn * (eps + eta * n);
          cost += sgn * n * (execPx - p.price);
          mp = Math.max(mp, n / realVol[j]);
          remaining -= n;
          S = S + sigmaInt * Z[j] + driftInt + sgn * gamma * n;
          if (path === 0 && sc.id === "normal") sched.push(X - remaining);
        }
        costs[st].push((cost / (X * p.price)) * 10_000);
        maxPart[st].push(mp);
        if (path === 0 && sc.id === "normal") schedules[st] = sched;
      }
    }
    for (const st of STRATS) {
      const c = [...costs[st]].sort((a, b) => a - b);
      const m = c.reduce((a, b) => a + b, 0) / c.length;
      const sd = Math.sqrt(c.reduce((a, v) => a + (v - m) ** 2, 0) / Math.max(1, c.length - 1));
      results.push({ scenario: sc.id, scenarioName: sc.name, strategy: st, meanBps: +m.toFixed(2), stdBps: +sd.toFixed(2), p95Bps: +c[Math.floor(0.95 * (c.length - 1))].toFixed(2), meanUsd: +((m / 10_000) * X * p.price).toFixed(0), maxParticipation: +(maxPart[st].reduce((a, b) => a + b, 0) / maxPart[st].length).toFixed(3) });
      if (sc.id === "normal") {
        const lo = c[0], hi = c[c.length - 1], bins = 24, w = (hi - lo) / bins || 1;
        const h = new Array(bins).fill(0); for (const v of c) h[Math.min(bins - 1, Math.floor((v - lo) / w))]++;
        histograms[st] = h; (histograms as any)[`${st}_range`] = [lo, hi];
      }
    }
  }
  // Best strategy per scenario by mean cost and by a cost + risk objective (mean + 1·std)
  const best = SCENARIOS.map((sc) => {
    const rows = results.filter((r) => r.scenario === sc.id);
    const byMean = rows.reduce((a, b) => (b.meanBps < a.meanBps ? b : a));
    const byRisk = rows.reduce((a, b) => (b.meanBps + b.stdBps < a.meanBps + a.stdBps ? b : a));
    return { scenario: sc.id, lowestMean: byMean.strategy, lowestMeanPlusStd: byRisk.strategy };
  });
  const sigmaIntN = p.volDaily * p.price * Math.sqrt(1 / N);
  const acN = almgrenChriss(X, N, sigmaIntN, (p.kTemp * sigmaIntN) / (p.adv / N), (p.kPerm * p.volDaily * p.price) / p.adv, p.lambda);
  return { params: p, participationOfAdv: X / p.adv, kappa: acN.kappa, results, best, schedules, histograms, profile: prof };
}
