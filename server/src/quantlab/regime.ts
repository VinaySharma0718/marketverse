/**
 * Market regime detection on real daily data, with three methods side by side:
 *   1. Rules (transparent baseline): 20-day volatility vs its median, and 20-day momentum thresholds.
 *   2. k-means on standardised [20-day momentum, 20-day volatility].
 *   3. Gaussian Hidden Markov Model on daily returns (Baum–Welch + Viterbi): models regimes as hidden
 *      states with their own mean/volatility and PERSISTENCE (transition probabilities).
 * Then an out-of-sample-style check: does today's regime say anything about the NEXT 20 days'
 * volatility? If regimes carry no information about the future, they are just labels.
 */
import type { Bar } from "./backtest.js";
import { gaussianHMM, kmeans, mean, std } from "./stats.js";

export type RegimeName = "bull" | "bear" | "sideways" | "high_volatility";

export function detectRegimes(bars: Bar[], hmmStates = 3) {
  const closes = bars.map((b) => b.close);
  const r = closes.slice(1).map((c, i) => Math.log(c / closes[i]));
  const W = 20;
  if (r.length < W * 4) throw new Error("Need at least ~80 trading days of history");
  const days = r.length;
  const vol20: number[] = [], mom20: number[] = [];
  for (let t = 0; t < days; t++) {
    const w = r.slice(Math.max(0, t - W + 1), t + 1);
    vol20.push(std(w) * Math.sqrt(252)); mom20.push(w.reduce((a, b) => a + b, 0));
  }
  const medVol = [...vol20].sort((a, b) => a - b)[Math.floor(days / 2)];

  // 1) Rules
  const rules: RegimeName[] = vol20.map((v, t) => (v > 1.5 * medVol ? "high_volatility" : mom20[t] > 0.02 ? "bull" : mom20[t] < -0.02 ? "bear" : "sideways"));

  // 2) k-means on standardised features
  const zs = (a: number[]) => { const m = mean(a), s = std(a) || 1; return a.map((v) => (v - m) / s); };
  const fm = zs(mom20), fv = zs(vol20);
  const km = kmeans(fm.map((m, i) => [m, fv[i]]), 4, 7);
  const kc = km.centers.map((c, i) => ({ i, mom: c[0], vol: c[1] }));
  const hv = [...kc].sort((a, b) => b.vol - a.vol)[0].i;
  const rest = kc.filter((c) => c.i !== hv).sort((a, b) => b.mom - a.mom);
  const kmap: Record<number, RegimeName> = { [hv]: "high_volatility", [rest[0].i]: "bull", [rest[rest.length - 1].i]: "bear" };
  if (rest.length === 3) kmap[rest[1].i] = "sideways";
  const kLabels = km.labels.map((l) => kmap[l] ?? "sideways");

  // 3) Gaussian HMM on returns
  const hmm = gaussianHMM(r, hmmStates);
  const order = hmm.sd.map((s, k) => ({ k, s, m: hmm.mu[k] })).sort((a, b) => a.s - b.s);
  const hmap: Record<number, RegimeName> = {};
  // The most volatile state is "high volatility" when it is clearly more volatile than the calmest one
  // (works for any number of states ≥ 2); the others are labelled by their mean return.
  const isHighVol = (idx: number) => idx === order.length - 1 && order[idx].s > 1.5 * order[0].s && (order.length < 3 || order[idx].s > 1.25 * order[idx - 1].s);
  order.forEach((o, idx) => { hmap[o.k] = isHighVol(idx) ? "high_volatility" : o.m > 0.0003 ? "bull" : o.m < -0.0003 ? "bear" : "sideways"; });
  const hLabels = hmm.path.map((s) => hmap[s]);

  // Per-state statistics (annualised) and expected durations
  const states = order.map((o) => ({
    state: o.k, regime: hmap[o.k], meanDailyPct: +(hmm.mu[o.k] * 100).toFixed(3), annReturnPct: +(hmm.mu[o.k] * 252 * 100).toFixed(1), annVolPct: +(hmm.sd[o.k] * Math.sqrt(252) * 100).toFixed(1),
    days: hmm.path.filter((s) => s === o.k).length, expectedDurationDays: +(1 / Math.max(1e-6, 1 - hmm.A[o.k][o.k])).toFixed(1),
  }));

  // Information check: average realised volatility over the NEXT 20 days, grouped by today's HMM regime.
  const nextVol: Record<string, number[]> = {};
  for (let t = 0; t + W < days; t++) { const fw = r.slice(t + 1, t + 1 + W); (nextVol[hLabels[t]] ??= []).push(std(fw) * Math.sqrt(252) * 100); }
  const forwardCheck = Object.entries(nextVol).map(([k, v]) => ({ regime: k, observations: v.length, avgNext20dVolPct: +mean(v).toFixed(1) }));

  const agree = (a: string[], b: string[]) => +(a.filter((x, i) => x === b[i]).length / a.length * 100).toFixed(1);
  const lastPost = hmm.posterior[hmm.posterior.length - 1];
  const current = { rules: rules[days - 1], kmeans: kLabels[days - 1], hmm: hLabels[days - 1], hmmProbabilities: order.map((o) => ({ regime: hmap[o.k], probability: +lastPost[o.k].toFixed(3) })) };
  const ADAPT: Record<RegimeName, string> = {
    bull: "Trend-following strategies have historically suited persistent up-moves; market makers can quote tighter with normal risk aversion.",
    bear: "Reduce gross exposure; trend-following short signals or defensive positioning; market makers should skew inventory to avoid accumulating longs.",
    sideways: "Mean-reversion and pairs strategies tend to work better when prices oscillate without trend.",
    high_volatility: "Cut position sizes and widen market-making spreads (raise risk aversion γ); execution algorithms should slow down and avoid crossing wide spreads.",
  };
  return {
    days, from: bars[1].time, to: bars[bars.length - 1].time,
    series: r.map((_, t) => ({ time: bars[t + 1].time, close: closes[t + 1], vol20: +(vol20[t] * 100).toFixed(2), mom20: +(mom20[t] * 100).toFixed(2), rules: rules[t], kmeans: kLabels[t], hmm: hLabels[t] })),
    hmm: { states, transition: hmm.A.map((row) => row.map((v) => +v.toFixed(4))), logLikelihood: +hmm.logLik.toFixed(2), stateOrder: order.map((o) => o.k) },
    agreement: { rulesVsKmeans: agree(rules, kLabels), rulesVsHmm: agree(rules, hLabels), kmeansVsHmm: agree(kLabels, hLabels) },
    forwardCheck, current, adaptation: ADAPT[current.hmm],
  };
}
