import type { Services } from "../services.js";
import { all } from "../db/db.js";
import { COURSES } from "../learn/content.js";
import { rsi, sma, macd } from "../lib/indicators.js";

/**
 * Tools the mentor may call. Every tool reads ONLY the requesting user's authorized data
 * (scoped by userId/accountId resolved server-side) or attributed market data.
 */
export interface ToolCtx { userId: string; accountId: string; svc: Services }

export const TOOL_DEFS = [
  { name: "get_portfolio", description: "The user's current simulated portfolio: totals, positions, allocation, risk stats.", input_schema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "get_recent_trades", description: "The user's most recent executed fills and closed round-trip trades with P&L.", input_schema: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 50 } }, additionalProperties: false } },
  { name: "get_trading_dna", description: "Behavioral analytics for the user: metrics (win rate, profit factor, drawdown, Sharpe...), detected patterns with evidence and confidence, and explainable scores.", input_schema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "get_portfolio_performance", description: "Equity history of the user's portfolio and daily change, plus each position's P&L contribution.", input_schema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "get_quote", description: "Latest quote for a symbol with source attribution and data type (realtime/delayed/simulated).", input_schema: { type: "object", properties: { symbol: { type: "string" } }, required: ["symbol"], additionalProperties: false } },
  { name: "get_fundamentals", description: "Company fundamentals and financial statements for a symbol, with attribution.", input_schema: { type: "object", properties: { symbol: { type: "string" } }, required: ["symbol"], additionalProperties: false } },
  { name: "get_technicals", description: "Technical summary for a symbol over a range: returns, volatility, SMA20/50, RSI14, MACD.", input_schema: { type: "object", properties: { symbol: { type: "string" }, range: { type: "string", enum: ["1M", "3M", "6M", "1Y"] } }, required: ["symbol"], additionalProperties: false } },
  { name: "get_market_overview", description: "Major index levels and today's top movers, with attribution.", input_schema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "get_watchlists", description: "The user's watchlists.", input_schema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "get_learning_progress", description: "The user's course progress, certificates and personalised course recommendations.", input_schema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "search_lessons", description: "Search VirtuaQuest lessons by keyword; returns lesson ids/titles to link (format links as /learn/lesson/<id>).", input_schema: { type: "object", properties: { query: { type: "string" } }, required: ["query"], additionalProperties: false } },
] as const;

export async function runTool(name: string, input: any, ctx: ToolCtx): Promise<unknown> {
  const { svc, accountId, userId } = ctx;
  switch (name) {
    case "get_portfolio": return svc.portfolio.summary(accountId);
    case "get_recent_trades": {
      const n = Math.min(50, Number(input?.limit ?? 10));
      const dna = await svc.behavior.analyze(accountId, false);
      return { fills: all(svc.db, "SELECT symbol, side, quantity, price, fee, realized_pnl, executed_at FROM fills WHERE account_id = ? ORDER BY executed_at DESC LIMIT ?", accountId, n), closedTrades: dna.recentTrips.slice(0, n) };
    }
    case "get_trading_dna": { const d = await svc.behavior.analyze(accountId, false); return { metrics: d.metrics, observations: d.observations, scores: d.scores, profile: d.profile }; }
    case "get_portfolio_performance": {
      const hist = svc.portfolio.history(accountId);
      const step = Math.max(1, Math.floor(hist.length / 40));
      return { equityHistory: hist.filter((_, i) => i % step === 0 || i === hist.length - 1), contributions: await svc.portfolio.contributions(accountId), today: (await svc.portfolio.summary(accountId)).totals };
    }
    case "get_quote": return (await svc.market.quote(String(input.symbol).toUpperCase())) ?? { error: "No data for symbol" };
    case "get_fundamentals": { const f = await svc.market.fundamentals(String(input.symbol).toUpperCase()); return f ? { ...f, earnings: f.earnings.slice(-4) } : { error: "No fundamentals for symbol" }; }
    case "get_technicals": {
      const sym = String(input.symbol).toUpperCase(); const h = await svc.market.history(sym, input.range ?? "6M");
      if (!h || h.bars.length < 30) return { error: "Insufficient history" };
      const c = h.bars.map((b) => b.close); const last = c[c.length - 1];
      const rets = c.slice(1).map((x, i) => Math.log(x / c[i])); const vol = Math.sqrt(rets.reduce((a, r) => a + r * r, 0) / rets.length) * Math.sqrt(252) * 100;
      const m = macd(c);
      return { symbol: sym, range: input.range ?? "6M", source: h.sourceLabel, dataType: h.dataType, asOf: h.asOf, last, periodReturnPct: ((last / c[0] - 1) * 100).toFixed(2), annualisedVolPct: vol.toFixed(1), sma20: sma(c, 20).at(-1)?.toFixed(2), sma50: sma(c, 50).at(-1)?.toFixed(2), rsi14: rsi(c).at(-1)?.toFixed(1), macd: m.line.at(-1)?.toFixed(3), macdSignal: m.signal.at(-1)?.toFixed(3), high: Math.max(...c).toFixed(2), low: Math.min(...c).toFixed(2) };
    }
    case "get_market_overview": {
      const f = svc.market.featured();
      const q = await svc.market.quotes([...f.indices, ...(f.volatility ? [f.volatility] : [])].map((x) => x.symbol));
      const mv = await svc.market.movers();
      const brief = (x: any) => ({ symbol: x.symbol, price: x.price, changePct: x.changePct, dataType: x.dataType });
      return { mode: svc.market.mode, indices: [...f.indices, ...(f.volatility ? [f.volatility] : [])].map((i) => q[i.symbol] && { ...brief(q[i.symbol]), name: i.proxyFor ?? i.name }).filter(Boolean), gainers: mv.gainers.slice(0, 5).map(brief), losers: mv.losers.slice(0, 5).map(brief), source: Object.values(q)[0]?.sourceLabel };
    }
    case "get_watchlists": return all(svc.db, "SELECT name, symbols FROM watchlists WHERE user_id = ?", userId).map((w) => ({ name: w.name, symbols: JSON.parse(w.symbols) }));
    case "get_learning_progress": {
      const obs = svc.behavior.latestObservations(accountId);
      return { summary: svc.learn.progressSummary(userId), certificates: svc.learn.certificates(userId).map((c) => c.courseTitle), recommendations: svc.learn.recommendations(userId, obs, LESSON_BY_PATTERN) };
    }
    case "search_lessons": return searchLessons(String(input.query));
  }
  return { error: `Unknown tool ${name}` };
}

export const LESSON_BY_PATTERN: Record<string, string> = {
  overtrading: "int-risk-management", chasing_momentum: "int-technical-analysis", panic_selling: "int-risk-management", excessive_concentration: "int-portfolio-construction",
  poor_diversification: "beg-risk-reward", inconsistent_sizing: "int-risk-management", holding_losers: "int-risk-management", oversized_after_loss: "int-risk-management",
  risk_driven_returns: "adv-portfolio-optimization", no_protective_orders: "beg-buy-sell",
};

export function searchLessons(query: string) {
  const terms = query.toLowerCase().split(/\W+/).filter((t) => t.length > 2);
  const scored = COURSES.flatMap((c) => c.lessons.map((l) => {
    const hay = `${c.title} ${c.tags.join(" ")} ${l.title} ${l.body}`.toLowerCase();
    return { lessonId: l.id, lessonTitle: l.title, course: c.title, level: c.level, link: `/learn/lesson/${l.id}`, score: terms.reduce((s, t) => s + (hay.split(t).length - 1), 0) };
  })).filter((x) => x.score > 0).sort((a, b) => b.score - a.score);
  return scored.slice(0, 5);
}
