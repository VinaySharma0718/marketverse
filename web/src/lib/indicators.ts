// Copied from server/src/lib/indicators.ts — keep in sync (display-only math).
/** Technical indicators over numeric close arrays. Display/analytics only (not money math). */
export const sma = (v: number[], n: number) => v.map((_, i) => (i + 1 < n ? null : v.slice(i + 1 - n, i + 1).reduce((a, b) => a + b, 0) / n));
export function ema(v: number[], n: number): (number | null)[] {
  const k = 2 / (n + 1); const out: (number | null)[] = []; let prev: number | null = null;
  v.forEach((x, i) => {
    if (i + 1 < n) { out.push(null); return; }
    if (prev === null) prev = v.slice(0, n).reduce((a, b) => a + b, 0) / n; else prev = x * k + prev * (1 - k);
    out.push(prev);
  });
  return out;
}
export function rsi(v: number[], n = 14): (number | null)[] {
  const out: (number | null)[] = [null]; let g = 0, l = 0;
  for (let i = 1; i < v.length; i++) {
    const ch = v[i] - v[i - 1]; const up = Math.max(ch, 0), dn = Math.max(-ch, 0);
    if (i <= n) { g += up; l += dn; if (i < n) { out.push(null); continue; } g /= n; l /= n; }
    else { g = (g * (n - 1) + up) / n; l = (l * (n - 1) + dn) / n; }
    out.push(l === 0 ? 100 : 100 - 100 / (1 + g / l));
  }
  return out;
}
export function macd(v: number[], f = 12, s = 26, sig = 9) {
  const ef = ema(v, f), es = ema(v, s);
  const line = v.map((_, i) => (ef[i] !== null && es[i] !== null ? (ef[i] as number) - (es[i] as number) : null));
  const valid = line.filter((x): x is number => x !== null);
  const sigVals = ema(valid, sig); const offset = line.length - valid.length;
  const signal = line.map((_, i) => (i < offset ? null : sigVals[i - offset]));
  const hist = line.map((x, i) => (x !== null && signal[i] !== null ? x - (signal[i] as number) : null));
  return { line, signal, hist };
}
export function bollinger(v: number[], n = 20, k = 2) {
  const mid = sma(v, n);
  const upper: (number | null)[] = [], lower: (number | null)[] = [];
  v.forEach((_, i) => {
    if (mid[i] === null) { upper.push(null); lower.push(null); return; }
    const w = v.slice(i + 1 - n, i + 1); const m = mid[i] as number;
    const sd = Math.sqrt(w.reduce((a, b) => a + (b - m) ** 2, 0) / n);
    upper.push(m + k * sd); lower.push(m - k * sd);
  });
  return { mid, upper, lower };
}
