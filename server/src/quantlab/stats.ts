/**
 * Statistics toolkit written from first principles (no libraries), so every formula is readable.
 * Used by the stat-arb, regime and execution labs.
 */

export const mean = (a: number[]) => a.reduce((s, x) => s + x, 0) / (a.length || 1);
export function std(a: number[], ddof = 1) { const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / Math.max(1, a.length - ddof)); }
export function correlation(a: number[], b: number[]) {
  const n = Math.min(a.length, b.length); const ma = mean(a.slice(0, n)), mb = mean(b.slice(0, n));
  let sab = 0, saa = 0, sbb = 0;
  for (let i = 0; i < n; i++) { const da = a[i] - ma, db = b[i] - mb; sab += da * db; saa += da * da; sbb += db * db; }
  return saa > 0 && sbb > 0 ? sab / Math.sqrt(saa * sbb) : 0;
}
export const diff = (a: number[]) => a.slice(1).map((x, i) => x - a[i]);

/** Solve A x = b (small dense system) by Gaussian elimination with partial pivoting. */
function solve(A: number[][], b: number[]): number[] {
  const n = b.length; const M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    if (Math.abs(M[c][c]) < 1e-14) throw new Error("singular matrix");
    for (let r = c + 1; r < n; r++) { const f = M[r][c] / M[c][c]; for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]; }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) { let s = M[r][n]; for (let k = r + 1; k < n; k++) s -= M[r][k] * x[k]; x[r] = s / M[r][r]; }
  return x;
}
function invert(A: number[][]): number[][] { const n = A.length; return Array.from({ length: n }, (_, j) => solve(A, Array.from({ length: n }, (_, i) => (i === j ? 1 : 0)))).reduce<number[][]>((cols, col, j) => { col.forEach((v, i) => { (cols[i] ??= [])[j] = v; }); return cols; }, []); }

/**
 * Ordinary least squares: y = X·β + ε. Returns coefficients, standard errors, t-statistics, residuals, R².
 * β = (XᵀX)⁻¹Xᵀy ;  Var(β) = σ²(XᵀX)⁻¹ with σ² = RSS/(n−k).
 */
export function ols(y: number[], X: number[][]) {
  const n = y.length, k = X[0].length;
  const XtX = Array.from({ length: k }, (_, i) => Array.from({ length: k }, (_, j) => X.reduce((s, row) => s + row[i] * row[j], 0)));
  const Xty = Array.from({ length: k }, (_, i) => X.reduce((s, row, r) => s + row[i] * y[r], 0));
  const beta = solve(XtX, Xty);
  const resid = y.map((yi, r) => yi - X[r].reduce((s, x, j) => s + x * beta[j], 0));
  const rss = resid.reduce((s, e) => s + e * e, 0);
  const sigma2 = rss / Math.max(1, n - k);
  const inv = invert(XtX);
  const se = beta.map((_, j) => Math.sqrt(Math.max(0, sigma2 * inv[j][j])));
  const my = mean(y); const tss = y.reduce((s, v) => s + (v - my) ** 2, 0);
  return { beta, se, t: beta.map((b, j) => (se[j] > 0 ? b / se[j] : 0)), resid, r2: tss > 0 ? 1 - rss / tss : 0 };
}

/**
 * Augmented Dickey–Fuller test (constant, no trend). H0: the series has a unit root (is NOT mean-reverting).
 *   Δy_t = α + ρ·y_{t−1} + Σ_{i=1..p} φ_i·Δy_{t−i} + ε_t        test statistic = t(ρ)
 * More negative than the critical value ⇒ reject H0 ⇒ evidence of stationarity / mean reversion.
 * `crit` defaults to MacKinnon asymptotic values for a single series; pass Engle–Granger values for
 * cointegration residuals (they are more negative because the hedge ratio was estimated).
 */
export function adf(series: number[], lags?: number, crit = { "1%": -3.43, "5%": -2.86, "10%": -2.57 }) {
  const dy = diff(series);
  // Regression on a common sample starting at `start`, so models with different lag counts are comparable.
  const fit = (p: number, start: number) => {
    const rows: number[][] = []; const y: number[] = [];
    for (let t = start; t < dy.length; t++) {
      const row = [1, series[t]];                     // constant, lagged level y_{t-1} (dy[t] = y[t+1]-y[t])
      for (let i = 1; i <= p; i++) row.push(dy[t - i]);
      rows.push(row); y.push(dy[t]);
    }
    return { r: ols(y, rows), n: y.length, k: 2 + p };
  };
  let p = lags ?? 0;
  if (lags === undefined) {
    // Schwert's rule gives the MAXIMUM lag; the actual lag is chosen by AIC. Always using the maximum
    // wastes degrees of freedom and makes the test much less able to detect mean reversion.
    const pmax = Math.min(12, Math.floor(12 * Math.pow(series.length / 100, 0.25)));
    let best = Infinity;
    for (let q = 0; q <= pmax; q++) {
      const { r, n, k } = fit(q, pmax);
      const rss = r.resid.reduce((s, e) => s + e * e, 0);
      const aic = n * Math.log(rss / n) + 2 * k;
      if (aic < best) { best = aic; p = q; }
    }
  }
  const { r, n } = fit(p, p);
  const stat = r.t[1];
  return { stat: +stat.toFixed(4), lags: p, n, crit, rejectAt: stat < crit["1%"] ? "1%" : stat < crit["5%"] ? "5%" : stat < crit["10%"] ? "10%" : null, pValue: approxP(stat, crit) };
}
/** Rough p-value by interpolating between the 1/5/10% critical values (good enough to rank, not to publish). */
function approxP(stat: number, c: { "1%": number; "5%": number; "10%": number }) {
  if (stat <= c["1%"]) return 0.01 * Math.exp((stat - c["1%"]) * 1.5);
  if (stat <= c["5%"]) return 0.01 + 0.04 * (stat - c["1%"]) / (c["5%"] - c["1%"]);
  if (stat <= c["10%"]) return 0.05 + 0.05 * (stat - c["5%"]) / (c["10%"] - c["5%"]);
  return Math.min(0.99, 0.1 + 0.9 * (1 - Math.exp(-(stat - c["10%"]) / 1.5)));
}
export const ENGLE_GRANGER_CRIT = { "1%": -3.9, "5%": -3.34, "10%": -3.04 };

/** Engle–Granger two-step cointegration test: regress y on x, then ADF on the residual spread. */
export function engleGranger(y: number[], x: number[]) {
  const r = ols(y, x.map((v) => [1, v]));
  const [alpha, beta] = r.beta;
  const spread = r.resid;
  return { alpha, beta, r2: r.r2, spread, adf: adf(spread, undefined, ENGLE_GRANGER_CRIT) };
}

/** Mean-reversion half-life from an AR(1) fit: Δe_t = λ·e_{t−1} + c ⇒ half-life = −ln 2 / λ (in bars). */
export function halfLife(e: number[]) {
  const r = ols(diff(e), e.slice(0, -1).map((v) => [1, v]));
  const lambda = r.beta[1];
  return lambda < 0 ? -Math.log(2) / lambda : Infinity;
}

/**
 * Kalman filter for a time-varying hedge ratio: y_t = α_t + β_t·x_t + ε_t, with [α, β] a random walk.
 * `delta` controls how fast β may drift (bigger = faster adaptation, noisier). Returns, per bar, the
 * prediction error e_t (the "spread") and its variance Q_t, so z_t = e_t / √Q_t is a self-normalising signal.
 */
export function kalmanHedge(y: number[], x: number[], delta = 1e-4, ve = 1e-3) {
  let th = [0, 0];                       // state [α, β]
  let P = [[1, 0], [0, 1]];             // state covariance
  const Vw = delta / (1 - delta);
  const alpha: number[] = [], beta: number[] = [], e: number[] = [], Q: number[] = [];
  for (let t = 0; t < y.length; t++) {
    const F = [1, x[t]];
    const R = [[P[0][0] + Vw, P[0][1]], [P[1][0], P[1][1] + Vw]];          // predict: P + Vw·I
    const yhat = F[0] * th[0] + F[1] * th[1];
    const RF = [R[0][0] * F[0] + R[0][1] * F[1], R[1][0] * F[0] + R[1][1] * F[1]];
    const q = F[0] * RF[0] + F[1] * RF[1] + ve;                             // innovation variance
    const err = y[t] - yhat;
    const K = [RF[0] / q, RF[1] / q];                                       // Kalman gain
    th = [th[0] + K[0] * err, th[1] + K[1] * err];
    P = [[R[0][0] - K[0] * RF[0], R[0][1] - K[0] * RF[1]], [R[1][0] - K[1] * RF[0], R[1][1] - K[1] * RF[1]]];
    alpha.push(th[0]); beta.push(th[1]); e.push(err); Q.push(q);
  }
  return { alpha, beta, e, Q };
}

/** Deterministic PRNG for reproducible research (mulberry32). */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
export function gauss(r: () => number) { const u = Math.max(r(), 1e-12), v = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }

/** k-means with k-means++ initialisation (deterministic via seed). Points are feature vectors. */
export function kmeans(points: number[][], k: number, seed = 1, iters = 100) {
  const r = rng(seed); const d2 = (a: number[], b: number[]) => a.reduce((s, v, i) => s + (v - b[i]) ** 2, 0);
  const centers: number[][] = [points[Math.floor(r() * points.length)].slice()];
  while (centers.length < k) {
    const dist = points.map((p) => Math.min(...centers.map((c) => d2(p, c))));
    let u = r() * dist.reduce((s, v) => s + v, 0);
    let idx = 0; while (idx < dist.length - 1 && (u -= dist[idx]) > 0) idx++;
    centers.push(points[idx].slice());
  }
  let labels = new Array(points.length).fill(0);
  for (let it = 0; it < iters; it++) {
    const next = points.map((p) => { let best = 0; for (let c = 1; c < k; c++) if (d2(p, centers[c]) < d2(p, centers[best])) best = c; return best; });
    const changed = next.some((l, i) => l !== labels[i]); labels = next;
    for (let c = 0; c < k; c++) { const mem = points.filter((_, i) => labels[i] === c); if (mem.length) centers[c] = mem[0].map((_, j) => mean(mem.map((m) => m[j]))); }
    if (!changed && it > 0) break;
  }
  return { labels, centers };
}

/**
 * Gaussian Hidden Markov Model on a 1-D series (e.g. daily returns), fitted with Baum–Welch (EM)
 * using scaled forward–backward recursions, plus Viterbi decoding of the most likely state path.
 */
export function gaussianHMM(x: number[], K = 3, iters = 60) {
  const n = x.length;
  const sorted = [...x].sort((a, b) => a - b);
  let mu = Array.from({ length: K }, (_, k) => sorted[Math.floor(((k + 0.5) / K) * (n - 1))]);
  let sd = Array.from({ length: K }, () => std(x));
  let A = Array.from({ length: K }, (_, i) => Array.from({ length: K }, (_, j) => (i === j ? 0.9 : 0.1 / (K - 1))));
  let pi = new Array(K).fill(1 / K);
  const pdf = (v: number, k: number) => Math.exp(-0.5 * ((v - mu[k]) / sd[k]) ** 2) / (sd[k] * Math.sqrt(2 * Math.PI)) + 1e-300;
  let logLik = -Infinity; let gamma: number[][] = [];
  for (let it = 0; it < iters; it++) {
    // E-step: scaled forward (alpha) and backward (beta) passes
    const al: number[][] = [], c: number[] = [];
    for (let t = 0; t < n; t++) {
      const row = Array.from({ length: K }, (_, j) => (t === 0 ? pi[j] : al[t - 1].reduce((s, a, i) => s + a * A[i][j], 0)) * pdf(x[t], j));
      const s = row.reduce((a, b) => a + b, 0) || 1e-300; c.push(s); al.push(row.map((v) => v / s));
    }
    const be: number[][] = Array.from({ length: n }, () => new Array(K).fill(1));
    for (let t = n - 2; t >= 0; t--) for (let i = 0; i < K; i++) be[t][i] = A[i].reduce((s, a, j) => s + a * pdf(x[t + 1], j) * be[t + 1][j], 0) / c[t + 1];
    gamma = al.map((a, t) => { const g = a.map((v, i) => v * be[t][i]); const s = g.reduce((p, q) => p + q, 0) || 1; return g.map((v) => v / s); });
    const xi = Array.from({ length: K }, () => new Array(K).fill(0));
    for (let t = 0; t < n - 1; t++) for (let i = 0; i < K; i++) for (let j = 0; j < K; j++) xi[i][j] += (al[t][i] * A[i][j] * pdf(x[t + 1], j) * be[t + 1][j]) / c[t + 1];
    // M-step
    pi = gamma[0].slice();
    A = xi.map((row) => { const s = row.reduce((a, b) => a + b, 0) || 1; return row.map((v) => v / s); });
    mu = Array.from({ length: K }, (_, k) => { const w = gamma.reduce((s, g) => s + g[k], 0) || 1; return gamma.reduce((s, g, t) => s + g[k] * x[t], 0) / w; });
    sd = Array.from({ length: K }, (_, k) => { const w = gamma.reduce((s, g) => s + g[k], 0) || 1; return Math.max(1e-6, Math.sqrt(gamma.reduce((s, g, t) => s + g[k] * (x[t] - mu[k]) ** 2, 0) / w)); });
    const ll = c.reduce((s, v) => s + Math.log(v), 0);
    if (Math.abs(ll - logLik) < 1e-6) { logLik = ll; break; }
    logLik = ll;
  }
  // Viterbi (log space)
  const lA = A.map((r) => r.map((v) => Math.log(v + 1e-300)));
  let dp = Array.from({ length: K }, (_, k) => Math.log(pi[k] + 1e-300) + Math.log(pdf(x[0], k)));
  const back: number[][] = [];
  for (let t = 1; t < n; t++) {
    const prev = dp; const b: number[] = [];
    dp = Array.from({ length: K }, (_, j) => { let best = 0; for (let i = 1; i < K; i++) if (prev[i] + lA[i][j] > prev[best] + lA[best][j]) best = i; b.push(best); return prev[best] + lA[best][j] + Math.log(pdf(x[t], j)); });
    back.push(b);
  }
  const path = new Array(n).fill(0); path[n - 1] = dp.indexOf(Math.max(...dp));
  for (let t = n - 2; t >= 0; t--) path[t] = back[t][path[t + 1]];
  return { mu, sd, A, pi, logLik, path, posterior: gamma };
}
