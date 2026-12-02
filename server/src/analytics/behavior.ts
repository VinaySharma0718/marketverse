import type { DB } from "../db/db.js";
import { all, run, get } from "../db/db.js";
import { uid } from "../lib/ids.js";
import type { MarketService } from "../market/service.js";
import type { PortfolioService } from "../engine/portfolio.js";

/**
 * Behavioral analytics engine. Works purely from the user's recorded fills, orders and equity
 * snapshots — no LLM involved. Produces metrics, evidence-backed observations and explainable
 * scores. Observations describe *trading behaviour*, never psychological diagnoses.
 */

export interface RoundTrip { symbol: string; qty: number; entryTime: string; exitTime: string; entryPrice: number; exitPrice: number; pnl: number; returnPct: number; holdHours: number }
export interface Observation { pattern: string; title: string; severity: "info" | "low" | "medium" | "high"; confidence: number; summary: string; evidence: Record<string, unknown>; lesson?: string }
export interface ScoreComponent { label: string; value: string; impact: number; note: string }
export interface Score { score: number | null; components: ScoreComponent[]; explanation: string }

const mean = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
const std = (a: number[]) => { if (a.length < 2) return 0; const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)); };
const clamp = (x: number, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, x));
/** Confidence grows with sample size; never claims certainty from a handful of trades. */
const conf = (n: number, k = 10) => Math.round((n / (n + k)) * 100) / 100;

export function buildRoundTrips(fills: any[]): RoundTrip[] {
  const lots: Record<string, { qty: number; price: number; time: string }[]> = {};
  const trips: RoundTrip[] = [];
  for (const f of fills) {
    const q = Number(f.quantity), p = Number(f.price), fee = Number(f.fee);
    lots[f.symbol] ??= [];
    if (f.side === "buy") { lots[f.symbol].push({ qty: q, price: p + fee / q, time: f.executed_at }); continue; }
    let rem = q; const exitPx = p - fee / q;
    while (rem > 1e-9 && lots[f.symbol].length) {
      const lot = lots[f.symbol][0]; const take = Math.min(rem, lot.qty);
      const pnl = (exitPx - lot.price) * take;
      trips.push({ symbol: f.symbol, qty: take, entryTime: lot.time, exitTime: f.executed_at, entryPrice: lot.price, exitPrice: exitPx, pnl, returnPct: ((exitPx - lot.price) / lot.price) * 100, holdHours: (Date.parse(f.executed_at) - Date.parse(lot.time)) / 36e5 });
      lot.qty -= take; rem -= take; if (lot.qty <= 1e-9) lots[f.symbol].shift();
    }
  }
  return trips;
}

export function maxDrawdown(equity: number[]) {
  let peak = -Infinity, mdd = 0;
  for (const e of equity) { peak = Math.max(peak, e); if (peak > 0) mdd = Math.max(mdd, (peak - e) / peak); }
  return mdd * 100;
}

export class BehaviorService {
  constructor(private db: DB, private market: MarketService, private portfolio: PortfolioService) {}

  async analyze(accountId: string, persist = true) {
    const fills = all(this.db, "SELECT * FROM fills WHERE account_id = ? ORDER BY executed_at", accountId);
    const orders = all(this.db, "SELECT * FROM orders WHERE account_id = ? ORDER BY created_at", accountId);
    const snaps = all(this.db, "SELECT ts, equity FROM equity_snapshots WHERE account_id = ? ORDER BY ts", accountId);
    const summary = await this.portfolio.summary(accountId);
    const trips = buildRoundTrips(fills);
    const buys = fills.filter((f) => f.side === "buy");
    const wins = trips.filter((t) => t.pnl > 0), losses = trips.filter((t) => t.pnl <= 0);
    const grossWin = wins.reduce((s, t) => s + t.pnl, 0), grossLoss = -losses.reduce((s, t) => s + t.pnl, 0);
    const avgWin = mean(wins.map((t) => t.returnPct)), avgLoss = mean(losses.map((t) => t.returnPct));
    const firstTs = fills[0] ? Date.parse(fills[0].executed_at) : Date.now();
    const weeks = Math.max(1 / 7, (Date.now() - firstTs) / (7 * 864e5));
    const equity = snaps.map((s) => Number(s.equity)).concat([Number(summary.totals.equity)]);
    const rets = equity.slice(1).map((e, i) => (equity[i] > 0 ? e / equity[i] - 1 : 0)).filter((r) => isFinite(r));
    // Snapshots are periodic; annualise using the observed sampling interval.
    const spanDays = snaps.length > 1 ? (Date.parse(snaps[snaps.length - 1].ts) - Date.parse(snaps[0].ts)) / 864e5 : 0;
    const perYear = spanDays > 0 ? (rets.length / spanDays) * 252 : 252;
    const sharpe = std(rets) > 0 ? (mean(rets) / std(rets)) * Math.sqrt(perYear) : null;
    const notionals = buys.map((b) => Number(b.quantity) * Number(b.price));
    const sizingCV = notionals.length > 1 && mean(notionals) > 0 ? std(notionals) / mean(notionals) : 0;

    // Entry timing: how far had the price already run in the 5 sessions before each buy?
    const entryRuns: { symbol: string; at: string; priorRunPct: number }[] = [];
    for (const b of buys.slice(-40)) {
      const h = await this.market.history(b.symbol, "3M");
      if (!h) continue;
      const t = Date.parse(b.executed_at) / 1000;
      const prior = h.bars.filter((x) => x.time < t - 3600);
      if (prior.length < 6) continue;
      const ref = prior[prior.length - 6].close;
      entryRuns.push({ symbol: b.symbol, at: b.executed_at, priorRunPct: ((Number(b.price) - ref) / ref) * 100 });
    }
    const chasing = entryRuns.filter((e) => e.priorRunPct > 5);

    // Loss recovery: what happens after a losing round trip?
    const afterLoss: { lossAt: string; nextBuyAt: string; minutesLater: number; sizeRatio: number }[] = [];
    for (const l of losses) {
      const next = buys.find((b) => Date.parse(b.executed_at) > Date.parse(l.exitTime));
      if (!next) continue;
      const typical = mean(notionals) || 1;
      afterLoss.push({ lossAt: l.exitTime, nextBuyAt: next.executed_at, minutesLater: (Date.parse(next.executed_at) - Date.parse(l.exitTime)) / 6e4, sizeRatio: (Number(next.quantity) * Number(next.price)) / typical });
    }
    const revenge = afterLoss.filter((a) => a.minutesLater < 60 && a.sizeRatio > 1.5);

    // Performance during volatile periods (benchmark moved > 1.5% that session).
    const spx = await this.market.history(this.market.benchmark(), "1Y");
    const volDays = new Set<string>();
    if (spx) spx.bars.forEach((b, i) => { if (i && Math.abs(b.close / spx.bars[i - 1].close - 1) > 0.015) volDays.add(new Date(b.time * 1000).toISOString().slice(0, 10)); });
    const volTrips = trips.filter((t) => volDays.has(t.exitTime.slice(0, 10)) || volDays.has(t.entryTime.slice(0, 10)));

    const protectiveOrders = orders.filter((o) => o.side === "sell" && ["stop", "stop_limit", "trailing_stop"].includes(o.type));
    const heldSymbols = summary.positions.map((p) => p.symbol);
    const protectedNow = heldSymbols.filter((s) => orders.some((o) => o.symbol === s && o.side === "sell" && ["stop", "stop_limit", "trailing_stop"].includes(o.type) && ["open", "partially_filled"].includes(o.status)));
    const sectors = new Set(summary.positions.map((p) => p.sector));
    const largestW = Number(summary.risk.largestWeightPct);
    const investedPct = 100 - Number(summary.risk.cashPct);
    const winnersHold = mean(wins.map((t) => t.holdHours)), losersHold = mean(losses.map((t) => t.holdHours));
    const openLosers = summary.positions.filter((p) => Number(p.unrealizedPct) < -15);
    const panic = trips.filter((t) => t.pnl < 0 && t.holdHours < 48 && t.returnPct < -4);
    const panicRecovered: { symbol: string; exit: number; now: number }[] = [];
    for (const t of panic.slice(-10)) { const q = await this.market.quote(t.symbol); if (q && Number(q.price) > t.exitPrice * 1.03) panicRecovered.push({ symbol: t.symbol, exit: +t.exitPrice.toFixed(2), now: +Number(q.price).toFixed(2) }); }
    const portfolioBeta = summary.positions.reduce((s, p) => s + (Number((p as any).weight) / 100) * this.market.beta(p.symbol), 0);

    const metrics = {
      fills: fills.length, roundTrips: trips.length, openPositions: summary.positions.length,
      winRate: trips.length ? (wins.length / trips.length) * 100 : null,
      profitFactor: grossLoss > 0 ? grossWin / grossLoss : wins.length ? Infinity : null,
      riskReward: avgLoss < 0 ? avgWin / Math.abs(avgLoss) : null,
      avgTradeReturnPct: trips.length ? mean(trips.map((t) => t.returnPct)) : null,
      tradeReturnStd: trips.length > 1 ? std(trips.map((t) => t.returnPct)) : null,
      expectancyPct: trips.length ? (wins.length / trips.length) * avgWin + (losses.length / trips.length) * avgLoss : null,
      maxDrawdownPct: maxDrawdown(equity), sharpe,
      avgHoldingHours: trips.length ? mean(trips.map((t) => t.holdHours)) : null,
      tradesPerWeek: fills.length / weeks,
      effectivePositions: Number(summary.risk.effectivePositions), sectorCount: sectors.size, largestPositionPct: largestW,
      sizingCV, avgPriorRunPct: entryRuns.length ? mean(entryRuns.map((e) => e.priorRunPct)) : null,
      lossRecovery: { lossesFollowedByTrade: afterLoss.length, medianMinutesToNextTrade: afterLoss.length ? afterLoss.map((a) => a.minutesLater).sort((a, b) => a - b)[Math.floor(afterLoss.length / 2)] : null, oversizedRebounds: revenge.length },
      volatilePeriods: { trips: volTrips.length, winRate: volTrips.length ? (volTrips.filter((t) => t.pnl > 0).length / volTrips.length) * 100 : null, avgReturnPct: volTrips.length ? mean(volTrips.map((t) => t.returnPct)) : null },
      protectiveOrderUsage: { placed: protectiveOrders.length, positionsProtectedNow: protectedNow.length },
      portfolioBeta, totalReturnPct: Number(summary.totals.totalReturnPct),
    };

    // ── Observations (pattern detection with evidence & confidence) ──
    const obs: Observation[] = [];
    if (metrics.tradesPerWeek > 15 && fills.length >= 10)
      obs.push({ pattern: "overtrading", title: "High trading frequency", severity: metrics.tradesPerWeek > 40 ? "high" : "medium", confidence: conf(fills.length), summary: `You executed ${fills.length} fills (~${metrics.tradesPerWeek.toFixed(1)}/week). Frequent trading increases cumulative fees and slippage ($${summary.totals.feesPaid} in fees so far).`, evidence: { fills: fills.length, tradesPerWeek: +metrics.tradesPerWeek.toFixed(1), feesPaid: summary.totals.feesPaid }, lesson: "int-risk-management" });
    if (entryRuns.length >= 3 && chasing.length / entryRuns.length >= 0.5)
      obs.push({ pattern: "chasing_momentum", title: "Entering after large run-ups", severity: "medium", confidence: conf(entryRuns.length, 6), summary: `${chasing.length} of ${entryRuns.length} recent buys came after the price had already risen more than 5% over the prior 5 sessions (average prior run ${metrics.avgPriorRunPct!.toFixed(1)}%).`, evidence: { examples: chasing.slice(-5).map((c) => ({ ...c, priorRunPct: +c.priorRunPct.toFixed(1) })) }, lesson: "int-technical-analysis" });
    if (panic.length >= 2)
      obs.push({ pattern: "panic_selling", title: "Quick exits after sharp drops", severity: panicRecovered.length >= 2 ? "medium" : "low", confidence: conf(panic.length, 5), summary: `${panic.length} positions were sold within 48h at a loss worse than -4%. ${panicRecovered.length ? `${panicRecovered.length} of those are now trading >3% above your exit price.` : "None have recovered meaningfully yet."} This is a pattern in timing, not a judgement — sometimes cutting losses quickly is correct.`, evidence: { trades: panic.slice(-5).map((t) => ({ symbol: t.symbol, returnPct: +t.returnPct.toFixed(1), holdHours: +t.holdHours.toFixed(1) })), recoveredAfterExit: panicRecovered }, lesson: "int-risk-management" });
    if (largestW > 40 && summary.positions.length > 0)
      obs.push({ pattern: "excessive_concentration", title: "Concentrated position", severity: largestW > 60 ? "high" : "medium", confidence: 0.95, summary: `${summary.positions[0].symbol} is ${largestW.toFixed(1)}% of your portfolio. A single adverse move in this name would dominate your results.`, evidence: { symbol: summary.positions[0].symbol, weightPct: largestW }, lesson: "int-portfolio-construction" });
    if (investedPct > 50 && (summary.positions.length < 4 || sectors.size < 2))
      obs.push({ pattern: "poor_diversification", title: "Limited diversification", severity: "medium", confidence: 0.9, summary: `${investedPct.toFixed(0)}% of capital is invested across only ${summary.positions.length} position(s) in ${sectors.size} sector(s). Effective number of positions: ${summary.risk.effectivePositions}.`, evidence: { positions: summary.positions.length, sectors: [...sectors], effectivePositions: summary.risk.effectivePositions }, lesson: "beg-risk-reward" });
    if (buys.length >= 5 && sizingCV > 0.75)
      obs.push({ pattern: "inconsistent_sizing", title: "Inconsistent position sizing", severity: "low", confidence: conf(buys.length, 8), summary: `Buy order sizes vary widely (coefficient of variation ${sizingCV.toFixed(2)}; smallest $${Math.min(...notionals).toFixed(0)}, largest $${Math.max(...notionals).toFixed(0)}). A sizing rule (e.g. fixed % risk per trade) makes results easier to evaluate.`, evidence: { cv: +sizingCV.toFixed(2), min: +Math.min(...notionals).toFixed(2), max: +Math.max(...notionals).toFixed(2), n: buys.length }, lesson: "int-risk-management" });
    if ((wins.length >= 3 && losses.length >= 3 && losersHold > winnersHold * 1.5) || openLosers.length >= 2)
      obs.push({ pattern: "holding_losers", title: "Holding losing positions longer than winners", severity: "medium", confidence: conf(trips.length + openLosers.length, 8), summary: `${losses.length >= 3 ? `Losing trades were held ${losersHold.toFixed(1)}h on average vs ${winnersHold.toFixed(1)}h for winners. ` : ""}${openLosers.length ? `${openLosers.length} open position(s) are down more than 15%.` : ""} Letting losers run while cutting winners early is known as the disposition effect.`, evidence: { avgWinnerHoldHours: +winnersHold.toFixed(1), avgLoserHoldHours: +losersHold.toFixed(1), openLosers: openLosers.map((p) => ({ symbol: p.symbol, unrealizedPct: p.unrealizedPct })) }, lesson: "int-risk-management" });
    if (revenge.length >= 2)
      obs.push({ pattern: "oversized_after_loss", title: "Larger trades shortly after losses", severity: "medium", confidence: conf(afterLoss.length, 5), summary: `${revenge.length} times you opened a position more than 1.5× your typical size within an hour of closing a loss.`, evidence: { instances: revenge.slice(-5) }, lesson: "int-risk-management" });
    if (metrics.totalReturnPct > 3 && (largestW > 50 || metrics.maxDrawdownPct > 15 || portfolioBeta > 1.5))
      obs.push({ pattern: "risk_driven_returns", title: "Profits came with elevated risk", severity: "medium", confidence: 0.8, summary: `Your +${metrics.totalReturnPct.toFixed(1)}% return was achieved with ${largestW > 50 ? `a ${largestW.toFixed(0)}% single-position weight` : metrics.maxDrawdownPct > 15 ? `a ${metrics.maxDrawdownPct.toFixed(1)}% max drawdown` : `portfolio beta ≈ ${portfolioBeta.toFixed(2)}`}. Profitability alone doesn't show skill — the same bets could have produced large losses.`, evidence: { totalReturnPct: metrics.totalReturnPct, largestPositionPct: largestW, maxDrawdownPct: +metrics.maxDrawdownPct.toFixed(2), portfolioBeta: +portfolioBeta.toFixed(2) }, lesson: "adv-portfolio-optimization" });
    if (summary.positions.length >= 2 && protectedNow.length === 0 && investedPct > 60)
      obs.push({ pattern: "no_protective_orders", title: "No protective exits", severity: "low", confidence: 0.85, summary: `None of your ${summary.positions.length} open positions has a stop or trailing-stop order. That's a valid choice for long-term investing, but you should know your planned exit.`, evidence: { openPositions: heldSymbols }, lesson: "int-risk-management" });
    if (trips.length >= 5 && metrics.profitFactor !== null && metrics.profitFactor > 1.5 && metrics.maxDrawdownPct < 10)
      obs.push({ pattern: "strength_risk_adjusted", title: "Positive risk-adjusted results", severity: "info", confidence: conf(trips.length), summary: `Profit factor ${metrics.profitFactor === Infinity ? "∞" : metrics.profitFactor.toFixed(2)} with max drawdown ${metrics.maxDrawdownPct.toFixed(1)}%.`, evidence: { profitFactor: metrics.profitFactor, maxDrawdownPct: metrics.maxDrawdownPct } });

    const scores = this.score(metrics, summary, obs);
    const profile = this.profile(metrics, summary, obs, scores);

    if (persist) {
      const ts = new Date().toISOString();
      run(this.db, "DELETE FROM behavior_observations WHERE account_id = ? AND observed_at < ?", accountId, new Date(Date.now() - 90 * 864e5).toISOString());
      for (const o of obs) run(this.db, "INSERT INTO behavior_observations(id,account_id,pattern,severity,confidence,summary,evidence,observed_at) VALUES (?,?,?,?,?,?,?,?)", uid(), accountId, o.pattern, o.severity, o.confidence, o.summary, JSON.stringify(o.evidence), ts);
      const day = ts.slice(0, 13) + ":00:00.000Z";
      run(this.db, "INSERT OR REPLACE INTO dna_history(account_id, ts, scores) VALUES (?,?,?)", accountId, day, JSON.stringify(Object.fromEntries(Object.entries(scores).map(([k, v]) => [k, v.score]))));
    }
    const history = all(this.db, "SELECT ts, scores FROM dna_history WHERE account_id = ? ORDER BY ts", accountId).map((r) => ({ ts: r.ts, ...JSON.parse(r.scores) }));
    return { generatedAt: new Date().toISOString(), metrics, observations: obs, scores, profile, history, recentTrips: trips.slice(-10).reverse(), dataNote: "Computed from your simulated trading records. Scores are rule-based and explainable; see components for exactly how each was derived." };
  }

  private score(m: any, s: any, obs: Observation[]): Record<string, Score> {
    const has = (p: string) => obs.some((o) => o.pattern === p);
    const enough = m.roundTrips >= 3;
    // Consistency: sizing discipline + dispersion of trade outcomes + absence of reactive behaviour.
    const cons: ScoreComponent[] = [];
    let c = 70;
    if (m.fills >= 3) { const d = -Math.min(30, m.sizingCV * 25); c += d; cons.push({ label: "Position sizing variation (CV)", value: m.sizingCV.toFixed(2), impact: Math.round(d), note: "Lower variation = more consistent sizing" }); }
    if (has("oversized_after_loss")) { c -= 15; cons.push({ label: "Oversized trades after losses", value: "detected", impact: -15, note: "Reactive sizing reduces consistency" }); }
    if (has("overtrading")) { c -= 10; cons.push({ label: "Trading frequency", value: `${m.tradesPerWeek.toFixed(1)}/wk`, impact: -10, note: "Very high frequency" }); }
    if (enough) { const d = -Math.min(15, (m.tradeReturnStd ?? 0) * 1.5); c += d; cons.push({ label: "Dispersion of trade returns", value: `${(m.tradeReturnStd ?? 0).toFixed(1)}% σ over ${m.roundTrips} trades`, impact: Math.round(d), note: "Wildly varying outcomes suggest an inconsistent process" }); }
    // Risk management
    const riskC: ScoreComponent[] = []; let r = 75;
    const dd = -Math.min(35, m.maxDrawdownPct * 1.5); r += dd; riskC.push({ label: "Max drawdown", value: `${m.maxDrawdownPct.toFixed(1)}%`, impact: Math.round(dd), note: "Peak-to-trough equity decline" });
    if (m.largestPositionPct > 25) { const d = -Math.min(25, (m.largestPositionPct - 25) * 0.6); r += d; riskC.push({ label: "Largest position", value: `${m.largestPositionPct.toFixed(1)}%`, impact: Math.round(d), note: "Above 25% of equity" }); }
    if (m.protectiveOrderUsage.placed > 0) { r += 10; riskC.push({ label: "Protective orders used", value: String(m.protectiveOrderUsage.placed), impact: 10, note: "Stops / trailing stops placed" }); }
    if (m.riskReward !== null) { const d = m.riskReward >= 1.5 ? 10 : m.riskReward < 0.8 ? -10 : 0; r += d; riskC.push({ label: "Avg win / avg loss", value: m.riskReward.toFixed(2), impact: d, note: "Reward relative to risk on closed trades" }); }
    if (has("holding_losers")) { r -= 10; riskC.push({ label: "Holding losers", value: "detected", impact: -10, note: "Losses allowed to grow" }); }
    // Diversification
    const divC: ScoreComponent[] = []; let dv: number | null = null;
    if (s.positions.length) {
      dv = clamp(m.effectivePositions * 9 + m.sectorCount * 6);
      divC.push({ label: "Effective # of positions (1/HHI)", value: m.effectivePositions.toFixed(1), impact: Math.round(m.effectivePositions * 9), note: "Accounts for weights, not just count" });
      divC.push({ label: "Sectors held", value: String(m.sectorCount), impact: m.sectorCount * 6, note: "Distinct sectors in open positions" });
    }
    // Decision-making: expectancy (sample-size-shrunk) + entry timing + disposition effect. Not raw P&L.
    const decC: ScoreComponent[] = []; let dm: number | null = null;
    if (enough) {
      const shrink = m.roundTrips / (m.roundTrips + 10);
      const e = clamp(50 + (m.expectancyPct ?? 0) * 6 * shrink, 10, 90);
      dm = e; decC.push({ label: "Expectancy per trade", value: `${(m.expectancyPct ?? 0).toFixed(2)}%`, impact: Math.round(e - 50), note: `Shrunk toward neutral for small samples (n=${m.roundTrips})` });
      if (has("chasing_momentum")) { dm -= 10; decC.push({ label: "Entries after large run-ups", value: `${(m.avgPriorRunPct ?? 0).toFixed(1)}% avg prior run`, impact: -10, note: "Buying after the move" }); }
      if (has("panic_selling")) { dm -= 8; decC.push({ label: "Quick loss exits", value: "detected", impact: -8, note: "Reactive exits after drops" }); }
      if (has("risk_driven_returns")) { dm -= 5; decC.push({ label: "Risk-driven returns", value: "detected", impact: -5, note: "Profit attributable to elevated risk" }); }
      dm = clamp(dm);
    }
    const mk = (score: number | null, components: ScoreComponent[], explanation: string): Score => ({ score: score === null ? null : Math.round(clamp(score)), components, explanation });
    return {
      consistency: mk(m.fills >= 3 ? c : null, cons, "Starts at 70; adjusted for sizing variation, reactive sizing after losses, and over-trading."),
      riskManagement: mk(m.fills ? r : null, riskC, "Starts at 75; penalises drawdown and concentration, rewards protective orders and favourable win/loss ratios."),
      diversification: mk(dv, divC, "Effective positions × 9 + sectors × 6, capped at 100."),
      decisionMaking: mk(dm, decC, "Based on per-trade expectancy (shrunk toward 50 for small samples) minus timing-pattern penalties. Raw profit is deliberately not used."),
    };
  }

  private profile(m: any, s: any, obs: Observation[], scores: Record<string, Score>) {
    const h = m.avgHoldingHours;
    const style = m.fills === 0 ? "Not enough data" : h === null ? (m.tradesPerWeek < 3 ? "Buy & hold investor" : "Accumulator (no closed trades yet)") : h < 2 ? "Intraday scalper" : h < 24 ? "Day trader" : h < 24 * 20 ? "Swing trader" : "Position trader";
    const riskPts = (m.largestPositionPct > 35 ? 2 : m.largestPositionPct > 20 ? 1 : 0) + (m.portfolioBeta > 1.4 ? 2 : m.portfolioBeta > 1.1 ? 1 : 0) + (m.maxDrawdownPct > 15 ? 2 : m.maxDrawdownPct > 7 ? 1 : 0) + (Number(s.risk.cashPct) < 10 ? 1 : 0);
    const risk = m.fills === 0 ? "Unknown" : riskPts >= 4 ? "Aggressive" : riskPts >= 2 ? "Moderate" : "Conservative";
    const strengths: string[] = []; const improve: string[] = [];
    for (const [k, v] of Object.entries(scores)) { if (v.score === null) continue; if (v.score >= 70) strengths.push(`${labelOf(k)} (${v.score})`); if (v.score < 50) improve.push(`${labelOf(k)} (${v.score})`); }
    for (const o of obs) { if (o.severity === "info") strengths.push(o.title); else improve.push(o.title); }
    return { tradingStyle: style, riskProfile: risk, riskInputs: { largestPositionPct: m.largestPositionPct, portfolioBeta: +m.portfolioBeta.toFixed(2), maxDrawdownPct: +m.maxDrawdownPct.toFixed(2), cashPct: s.risk.cashPct }, strengths, areasForImprovement: improve };
  }

  latestObservations(accountId: string) {
    const last = get(this.db, "SELECT MAX(observed_at) AS t FROM behavior_observations WHERE account_id = ?", accountId)?.t;
    return last ? all(this.db, "SELECT * FROM behavior_observations WHERE account_id = ? AND observed_at = ?", accountId, last).map((o) => ({ ...o, evidence: JSON.parse(o.evidence) })) : [];
  }
}
const labelOf = (k: string) => ({ consistency: "Consistency", riskManagement: "Risk management", diversification: "Diversification", decisionMaking: "Decision-making" } as Record<string, string>)[k] ?? k;
