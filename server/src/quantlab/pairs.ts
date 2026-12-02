/**
 * Statistical-arbitrage laboratory: pairs trading with proper statistics and out-of-sample testing.
 *
 * Pipeline (each step guards against a classic mistake):
 *  1. Align the two price histories by date, work in log prices.
 *  2. Split into TRAIN (first part) and TEST (unseen later part). All estimation uses TRAIN only —
 *     estimating the hedge ratio on the whole sample and then "testing" on it is data leakage.
 *  3. On TRAIN: return correlation, Engle–Granger cointegration (OLS hedge ratio + ADF on the spread),
 *     half-life of mean reversion. Correlation alone is NOT evidence of a tradable relationship.
 *  4. Signal: z-score of the spread — static (TRAIN mean/std) or Kalman (adaptive hedge ratio).
 *  5. Trade: z > entry ⇒ short the spread (sell A, buy β·B); z < −entry ⇒ long the spread;
 *     exit when |z| < exit; stop out when |z| > stop. Decision at close t, execution at open t+1.
 *  6. Costs on both legs (commission + slippage). Report TRAIN and TEST metrics separately.
 */
import type { Bar } from "./backtest.js";
import { computeMetrics } from "./backtest.js";
import { correlation, diff, engleGranger, halfLife, kalmanHedge, mean, std } from "./stats.js";

export interface PairsParams {
  method: "static" | "kalman";
  entryZ: number; exitZ: number; stopZ: number;
  trainFraction: number;
  capital: number;
  commissionPerShare: number; minCommission: number; slippageBps: number;
  kalmanDelta: number;
}

interface PairTrade { entryTime: number; exitTime: number | null; entryPrice: number; exitPrice: number | null; shares: number; pnl: number | null; returnPct: number | null; fees: number; direction: "long_spread" | "short_spread"; exitReason?: string }

export function alignBars(a: Bar[], b: Bar[]) {
  const mb = new Map(b.map((x) => [x.time, x]));
  const out: { time: number; a: Bar; b: Bar }[] = [];
  for (const x of a) { const y = mb.get(x.time); if (y) out.push({ time: x.time, a: x, b: y }); }
  return out;
}

export function pairsStudy(barsA: Bar[], barsB: Bar[], p: PairsParams) {
  const rows = alignBars(barsA, barsB);
  if (rows.length < 120) throw new Error(`Only ${rows.length} overlapping bars — need at least 120`);
  const la = rows.map((r) => Math.log(r.a.close)), lb = rows.map((r) => Math.log(r.b.close));
  const split = Math.floor(rows.length * p.trainFraction);

  // ── Statistics on the TRAIN window only ──
  const eg = engleGranger(la.slice(0, split), lb.slice(0, split));
  const trainSpread = eg.spread;
  const sMu = mean(trainSpread), sSd = std(trainSpread);
  const hl = halfLife(trainSpread);
  const retCorr = correlation(diff(la.slice(0, split)), diff(lb.slice(0, split)));

  // ── Signal over the full period (parameters frozen from TRAIN for the static method) ──
  let z: number[]; let hedge: number[];
  if (p.method === "kalman") {
    const k = kalmanHedge(la, lb, p.kalmanDelta);
    z = k.e.map((e, i) => (i < 20 ? 0 : e / Math.sqrt(k.Q[i])));  // first bars: filter still warming up
    hedge = k.beta;
  } else {
    z = la.map((v, i) => (v - eg.alpha - eg.beta * lb[i] - sMu) / sSd);
    hedge = la.map(() => eg.beta);
  }

  const sim = (from: number, to: number) => simulate(rows, z, hedge, from, to, p);
  const train = sim(0, split), test = sim(split, rows.length);
  return {
    bars: rows.length, splitIndex: split, splitTime: rows[split].time,
    stats: {
      returnCorrelation: +retCorr.toFixed(4), hedgeRatio: +eg.beta.toFixed(4), intercept: +eg.alpha.toFixed(4), r2: +eg.r2.toFixed(4),
      adf: eg.adf, cointegrated: eg.adf.rejectAt !== null && eg.adf.rejectAt !== "10%", halfLifeBars: Number.isFinite(hl) ? +hl.toFixed(1) : null,
      spreadMean: sMu, spreadStd: sSd,
      warnings: [
        ...(Math.abs(retCorr) > 0.7 && eg.adf.rejectAt === null ? ["High correlation but NO cointegration: the prices move together day to day but can drift apart permanently."] : []),
        ...(hl > (rows.length - split) / 2 ? ["Half-life is long relative to the test period: few reversion cycles to trade."] : []),
      ],
    },
    series: rows.map((r, i) => ({ time: r.time, a: r.a.close, b: r.b.close, z: +z[i].toFixed(4), hedge: +hedge[i].toFixed(4) })),
    train, test,
  };
}

function simulate(rows: { time: number; a: Bar; b: Bar }[], z: number[], hedge: number[], from: number, to: number, p: PairsParams) {
  const fee = (shares: number) => (shares > 0 ? Math.max(p.minCommission, shares * p.commissionPerShare) : 0);
  const slip = p.slippageBps / 10_000;
  let cash = p.capital, qa = 0, qb = 0, pos: 0 | 1 | -1 = 0, feesPaid = 0, slippagePaid = 0, inMarket = 0;
  let open: PairTrade | null = null; let entryValue = 0;
  const equity: { time: number; value: number }[] = [];
  const trades: PairTrade[] = [];
  const legNotional = p.capital * 0.5;

  const trade = (i: number, dqa: number, dqb: number) => {
    const pa = rows[i].a.open, pb = rows[i].b.open;
    const fa = pa * (1 + Math.sign(dqa) * slip), fb = pb * (1 + Math.sign(dqb) * slip);
    const f = fee(Math.abs(dqa)) + fee(Math.abs(dqb));
    cash -= dqa * fa + dqb * fb + f; qa += dqa; qb += dqb; feesPaid += f;
    slippagePaid += Math.abs(dqa) * pa * slip + Math.abs(dqb) * pb * slip;
    return f;
  };

  for (let i = from; i < to; i++) {
    // Execute the decision made at the previous close (no look-ahead).
    if (i > from) {
      const zz = z[i - 1];
      let want: 0 | 1 | -1 = pos;
      if (pos === 0) { if (zz > p.entryZ) want = -1; else if (zz < -p.entryZ) want = 1; }
      else if (Math.abs(zz) < p.exitZ) want = 0;
      else if (Math.abs(zz) > p.stopZ) want = 0;
      if (want !== pos) {
        if (pos !== 0) {
          const f = trade(i, -qa, -qb);
          const value = cash + qa * rows[i].a.open + qb * rows[i].b.open;
          if (open) { open.exitTime = rows[i].time; open.fees += f; open.pnl = value - entryValue; open.returnPct = (open.pnl / p.capital) * 100; open.exitReason = Math.abs(zz) > p.stopZ ? "stop" : "reverted"; trades.push(open); open = null; }
          pos = 0;
        }
        if (want !== 0 && !(Math.abs(zz) > p.stopZ)) {
          // Long spread = +A, −β·B (in dollar terms); short spread = the opposite.
          const pa = rows[i].a.open, pb = rows[i].b.open, b = hedge[i - 1];
          const sharesA = Math.floor(legNotional / pa);
          const sharesB = Math.floor((legNotional * Math.abs(b)) / pb);
          entryValue = cash + qa * pa + qb * pb;
          const f = trade(i, want * sharesA, -want * Math.sign(b || 1) * sharesB);
          open = { entryTime: rows[i].time, exitTime: null, entryPrice: z[i - 1], exitPrice: null, shares: sharesA, pnl: null, returnPct: null, fees: f, direction: want === 1 ? "long_spread" : "short_spread" };
          pos = want;
        }
      }
    }
    if (pos !== 0) inMarket++;
    equity.push({ time: rows[i].time, value: cash + qa * rows[i].a.close + qb * rows[i].b.close });
  }
  if (open) { const last = equity[equity.length - 1].value; open.pnl = last - entryValue; open.returnPct = (open.pnl / p.capital) * 100; open.exitReason = "end"; trades.push(open); }
  const fakeBars = rows.slice(from, to).map((r) => r.a);
  const metrics = computeMetrics(equity, trades as any, p.capital, fakeBars, { feesPaid, slippagePaid, barsInMarket: inMarket });
  return { metrics, equity, trades };
}
