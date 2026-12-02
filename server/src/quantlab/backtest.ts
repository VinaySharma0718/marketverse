/**
 * MERIDIAN QuantLab — a small, honest backtesting engine.
 *
 * Realism rules (each one prevents a classic way backtests lie):
 *  1. No look-ahead: a signal is computed from bar t's CLOSE and executed at bar t+1's OPEN.
 *  2. Costs: per-share commission (with a minimum) and slippage in basis points on every fill.
 *  3. Whole shares only, long-only, no leverage: you can't buy more than your cash allows.
 *  4. Same data for every strategy in a comparison, so differences come from the strategy alone.
 *
 * Money here is plain floating point on purpose: this is a research simulation, not the account
 * ledger. Results are rounded for display; nothing here moves anyone's (virtual) balance.
 */
import { rsi, sma } from "../lib/indicators.js";

export interface Bar { time: number; open: number; high: number; low: number; close: number; volume: number }

export type StrategySpec =
  | { type: "buy_and_hold" }
  | { type: "sma_cross"; fast: number; slow: number }
  | { type: "mean_reversion"; lookback: number; entryZ: number; exitZ: number }
  | { type: "momentum"; lookback: number; threshold: number }
  | { type: "rsi"; period: number; buyBelow: number; sellAbove: number };

export interface CostModel { commissionPerShare: number; minCommission: number; slippageBps: number }
export interface BacktestOptions { capital: number; allocation: number; costs: CostModel }

export interface TradeRecord { entryTime: number; exitTime: number | null; entryPrice: number; exitPrice: number | null; shares: number; pnl: number | null; returnPct: number | null; fees: number }

export const STRATEGY_INFO: Record<StrategySpec["type"], { name: string; description: string; defaults: Record<string, number> }> = {
  buy_and_hold: { name: "Buy & hold", description: "Buy on the first bar and hold to the end. The baseline every strategy should beat after costs.", defaults: {} },
  sma_cross: { name: "Moving-average crossover", description: "Long when the fast SMA is above the slow SMA, flat otherwise (trend following).", defaults: { fast: 20, slow: 50 } },
  mean_reversion: { name: "Mean reversion (z-score)", description: "Buy when price is entryZ standard deviations below its moving average; sell when it reverts above exitZ.", defaults: { lookback: 20, entryZ: -1.5, exitZ: 0 } },
  momentum: { name: "Momentum", description: "Long while the trailing `lookback`-bar return exceeds `threshold` %, flat otherwise.", defaults: { lookback: 60, threshold: 5 } },
  rsi: { name: "RSI oscillator", description: "Buy when RSI drops below `buyBelow` (oversold); sell when it rises above `sellAbove`.", defaults: { period: 14, buyBelow: 30, sellAbove: 70 } },
};

/** Desired position (true = long) after seeing bar i's close. Only uses data up to and including bar i. */
function signals(bars: Bar[], s: StrategySpec): boolean[] {
  const c = bars.map((b) => b.close);
  const out: boolean[] = new Array(bars.length).fill(false);
  switch (s.type) {
    case "buy_and_hold": out.fill(true); break;
    case "sma_cross": {
      const f = sma(c, s.fast), sl = sma(c, s.slow);
      for (let i = 0; i < c.length; i++) out[i] = f[i] !== null && sl[i] !== null && (f[i] as number) > (sl[i] as number);
      break;
    }
    case "mean_reversion": {
      const m = sma(c, s.lookback); let inPos = false;
      for (let i = 0; i < c.length; i++) {
        if (m[i] === null) continue;
        const w = c.slice(i + 1 - s.lookback, i + 1); const mu = m[i] as number;
        const sd = Math.sqrt(w.reduce((a, x) => a + (x - mu) ** 2, 0) / w.length) || 1e-9;
        const z = (c[i] - mu) / sd;
        if (!inPos && z <= s.entryZ) inPos = true; else if (inPos && z >= s.exitZ) inPos = false;
        out[i] = inPos;
      }
      break;
    }
    case "momentum": for (let i = s.lookback; i < c.length; i++) out[i] = (c[i] / c[i - s.lookback] - 1) * 100 > s.threshold; break;
    case "rsi": {
      const r = rsi(c, s.period); let inPos = false;
      for (let i = 0; i < c.length; i++) { const v = r[i]; if (v === null) continue; if (!inPos && v < s.buyBelow) inPos = true; else if (inPos && v > s.sellAbove) inPos = false; out[i] = inPos; }
      break;
    }
  }
  return out;
}

export function validateSpec(s: StrategySpec): string | null {
  const pos = (n: number, max = 400) => Number.isFinite(n) && n >= 2 && n <= max;
  switch (s.type) {
    case "sma_cross": return pos(s.fast) && pos(s.slow) && s.fast < s.slow ? null : "fast/slow must be 2–400 with fast < slow";
    case "mean_reversion": return pos(s.lookback) && s.entryZ < s.exitZ ? null : "lookback 2–400 and entryZ must be below exitZ";
    case "momentum": return pos(s.lookback) && Number.isFinite(s.threshold) ? null : "lookback must be 2–400";
    case "rsi": return pos(s.period, 100) && s.buyBelow < s.sellAbove ? null : "period 2–100 and buyBelow < sellAbove";
    default: return null;
  }
}

export function backtest(bars: Bar[], spec: StrategySpec, opt: BacktestOptions) {
  const started = performance.now();
  const want = signals(bars, spec);
  const fee = (shares: number) => Math.max(opt.costs.minCommission, shares * opt.costs.commissionPerShare);
  let cash = opt.capital, shares = 0, feesPaid = 0, slippagePaid = 0, barsInMarket = 0;
  const equity: { time: number; value: number }[] = [];
  const trades: TradeRecord[] = [];
  let open: TradeRecord | null = null;

  for (let i = 0; i < bars.length; i++) {
    // 1) Execute yesterday's decision at today's open (no look-ahead).
    if (i > 0) {
      const target = want[i - 1];
      const px = bars[i].open;
      if (target && shares === 0) {
        const fillPx = px * (1 + opt.costs.slippageBps / 10_000);
        let n = Math.floor((cash * opt.allocation) / fillPx);
        while (n > 0 && n * fillPx + fee(n) > cash) n--;
        if (n > 0) {
          const f = fee(n);
          cash -= n * fillPx + f; shares = n; feesPaid += f; slippagePaid += n * (fillPx - px);
          open = { entryTime: bars[i].time, exitTime: null, entryPrice: fillPx, exitPrice: null, shares: n, pnl: null, returnPct: null, fees: f };
        }
      } else if (!target && shares > 0) {
        const fillPx = px * (1 - opt.costs.slippageBps / 10_000);
        const f = fee(shares);
        cash += shares * fillPx - f; feesPaid += f; slippagePaid += shares * (px - fillPx);
        if (open) { open.exitTime = bars[i].time; open.exitPrice = fillPx; open.fees += f; open.pnl = (fillPx - open.entryPrice) * open.shares - open.fees; open.returnPct = (open.pnl / (open.entryPrice * open.shares)) * 100; trades.push(open); open = null; }
        shares = 0;
      }
    }
    if (shares > 0) barsInMarket++;
    // 2) Mark to market at the close.
    equity.push({ time: bars[i].time, value: cash + shares * bars[i].close });
  }
  if (open) { const last = bars[bars.length - 1]; open.pnl = (last.close - open.entryPrice) * open.shares - open.fees; open.returnPct = (open.pnl / (open.entryPrice * open.shares)) * 100; trades.push(open); }

  return { spec, metrics: computeMetrics(equity, trades, opt.capital, bars, { feesPaid, slippagePaid, barsInMarket }), equity, trades, runtimeMs: +(performance.now() - started).toFixed(3) };
}

export function computeMetrics(equity: { time: number; value: number }[], trades: TradeRecord[], capital: number, bars: Bar[], x: { feesPaid: number; slippagePaid: number; barsInMarket: number }) {
  const v = equity.map((e) => e.value);
  const rets = v.slice(1).map((e, i) => e / v[i] - 1);
  const mean = rets.reduce((a, b) => a + b, 0) / (rets.length || 1);
  const sd = Math.sqrt(rets.reduce((a, r) => a + (r - mean) ** 2, 0) / Math.max(1, rets.length - 1));
  const downside = Math.sqrt(rets.reduce((a, r) => a + Math.min(0, r) ** 2, 0) / Math.max(1, rets.length - 1));
  // Annualise using the actual bar spacing (daily ≈ 252/yr, weekly ≈ 52/yr).
  const spanDays = (bars[bars.length - 1].time - bars[0].time) / 86400;
  const barsPerYear = spanDays > 0 ? (bars.length / spanDays) * 365.25 : 252;
  let peak = -Infinity, mdd = 0;
  for (const e of v) { peak = Math.max(peak, e); mdd = Math.max(mdd, (peak - e) / peak); }
  const closed = trades.filter((t) => t.exitTime !== null);
  const wins = closed.filter((t) => (t.pnl ?? 0) > 0);
  const grossWin = wins.reduce((a, t) => a + (t.pnl ?? 0), 0), grossLoss = -closed.filter((t) => (t.pnl ?? 0) <= 0).reduce((a, t) => a + (t.pnl ?? 0), 0);
  const final = v[v.length - 1];
  const years = spanDays / 365.25;
  const r = (n: number, d = 2) => (Number.isFinite(n) ? +n.toFixed(d) : null);
  return {
    finalEquity: r(final), totalReturnPct: r((final / capital - 1) * 100), cagrPct: years > 0.1 ? r((Math.pow(final / capital, 1 / years) - 1) * 100) : null,
    sharpe: sd > 0 ? r((mean / sd) * Math.sqrt(barsPerYear)) : null, sortino: downside > 0 ? r((mean / downside) * Math.sqrt(barsPerYear)) : null,
    maxDrawdownPct: r(mdd * 100), volatilityPct: r(sd * Math.sqrt(barsPerYear) * 100),
    totalTrades: trades.length, closedTrades: closed.length, winRatePct: closed.length ? r((wins.length / closed.length) * 100, 1) : null,
    profitFactor: grossLoss > 0 ? r(grossWin / grossLoss) : null, /* null when there were no losing trades */
    avgTradeReturnPct: closed.length ? r(closed.reduce((a, t) => a + (t.returnPct ?? 0), 0) / closed.length) : null,
    exposurePct: r((x.barsInMarket / bars.length) * 100, 1), feesPaid: r(x.feesPaid), slippagePaid: r(x.slippagePaid),
  };
}

// Small helpers the UI uses to describe what's being compared.
export const describe = (s: StrategySpec) => {
  const info = STRATEGY_INFO[s.type];
  const params = Object.entries(s).filter(([k]) => k !== "type").map(([k, v]) => `${k}=${v}`).join(", ");
  return params ? `${info.name} (${params})` : info.name;
};
