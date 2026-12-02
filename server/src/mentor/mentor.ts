import Anthropic from "@anthropic-ai/sdk";
import type { Services } from "../services.js";
import { all, run } from "../db/db.js";
import { uid, nowIso } from "../lib/ids.js";
import { config } from "../config.js";
import { TOOL_DEFS, runTool, searchLessons, type ToolCtx } from "./tools.js";
import { UNIVERSE } from "../market/universe.js";

const SYSTEM = `You are the VirtuaQuest Trading Mentor — an educational coach inside a SIMULATED trading platform. Users trade with virtual money.

How you work:
1. Understand the question. 2. Retrieve the user's data and market data with tools — never answer data questions from memory. 3. Analyse it. 4. Explain your reasoning. 5. Give educational recommendations. 6. Link relevant lessons (use search_lessons; format links as markdown [title](/learn/lesson/<id>)). 7. Suggest a concrete practice exercise inside VirtuaQuest (e.g., a specific order type to practise, a challenge, a diversification target).

Hard rules:
- Never invent prices, fundamentals, trades or statistics. If a tool didn't return it, say you don't have it.
- Every market data payload has a dataType. When it is "simulated", say the figures are simulated, not real market prices.
- Clearly separate: **What the data shows** (facts from tools), **Interpretation** (your analysis), **Assumptions & uncertainty**, and anything forward-looking (label as speculation, never as fact).
- Never guarantee returns, never give personalised investment advice for real money, never tell the user to buy/sell a specific real security with real money. You coach process, risk management and understanding.
- Describe behaviour patterns in trading terms (e.g. "entries after large run-ups"); do not make psychological or clinical diagnoses.
- Profitability is not the same as skill: comment on the risk taken to achieve results.
- Be concise and structured. Use short headings and bullet points. Quote specific numbers from tool results.`;

const hasLLM = () => !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN || process.env.ANTHROPIC_PROFILE);

export class Mentor {
  private client: Anthropic | null = null;
  constructor(private svc: Services) {
    if (hasLLM()) this.client = new Anthropic();
  }
  get mode() { return this.client ? "llm" : "rules"; }

  history(userId: string, limit = 50) { return all(this.svc.db, "SELECT * FROM mentor_messages WHERE user_id = ? ORDER BY created_at DESC LIMIT ?", userId, limit).reverse().map((m) => ({ ...m, meta: m.meta ? JSON.parse(m.meta) : null })); }
  clear(userId: string) { run(this.svc.db, "DELETE FROM mentor_messages WHERE user_id = ?", userId); }

  async ask(userId: string, accountId: string, question: string) {
    const ctx: ToolCtx = { userId, accountId, svc: this.svc };
    run(this.svc.db, "INSERT INTO mentor_messages(id,user_id,role,content,created_at) VALUES (?,?,?,?,?)", uid(), userId, "user", question, nowIso());
    let result: { content: string; toolsUsed: string[]; mode: string; note?: string };
    if (this.client) {
      try { result = await this.askLLM(ctx, question); }
      catch (e) {
        const msg = e instanceof Anthropic.APIError ? `AI service error ${e.status}` : (e as Error).message;
        result = { ...(await this.askRules(ctx, question)), note: `${msg} — answered with the built-in analytics mentor instead.` };
      }
    } else result = await this.askRules(ctx, question);
    run(this.svc.db, "INSERT INTO mentor_messages(id,user_id,role,content,meta,created_at) VALUES (?,?,?,?,?,?)", uid(), userId, "assistant", result.content, JSON.stringify({ toolsUsed: result.toolsUsed, mode: result.mode, note: result.note }), nowIso());
    return result;
  }

  // ─────────── LLM tool-use loop ───────────
  private async askLLM(ctx: ToolCtx, question: string) {
    const prior = this.history(ctx.userId, 13).slice(0, -1); // exclude the just-inserted question
    const messages: Anthropic.Beta.BetaMessageParam[] = prior.map((m) => ({ role: m.role as "user" | "assistant", content: m.content }));
    // The API requires alternating roles beginning with a user turn.
    while (messages.length && messages[0].role !== "user") messages.shift();
    const merged: Anthropic.Beta.BetaMessageParam[] = [];
    for (const m of messages) { const last = merged[merged.length - 1]; if (last && last.role === m.role) last.content = `${last.content}\n\n${m.content}`; else merged.push({ ...m }); }
    if (merged.length && merged[merged.length - 1].role === "user") merged.pop();
    merged.push({ role: "user", content: question });

    const toolsUsed: string[] = [];
    for (let i = 0; i < 8; i++) {
      const response = await this.client!.beta.messages.create({
        model: config.anthropicModel,
        max_tokens: 16000,
        system: SYSTEM,
        output_config: { effort: "medium" },
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        tools: TOOL_DEFS as any,
        messages: merged,
      } as any) as Anthropic.Beta.BetaMessage;

      if (response.stop_reason === "refusal") return { content: "I can't help with that request. I can help you analyse your simulated trading, explain financial concepts, or point you to lessons.", toolsUsed, mode: "llm" };
      if (response.stop_reason === "pause_turn") { merged.push({ role: "assistant", content: response.content }); continue; }
      const toolUses = response.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
      if (response.stop_reason !== "tool_use" || !toolUses.length) {
        const text = response.content.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text").map((b) => b.text).join("\n").trim();
        return { content: text || "I wasn't able to produce an answer.", toolsUsed, mode: "llm" };
      }
      merged.push({ role: "assistant", content: response.content });
      const results = await Promise.all(toolUses.map(async (t) => {
        toolsUsed.push(t.name);
        try { return { type: "tool_result" as const, tool_use_id: t.id, content: JSON.stringify(await runTool(t.name, t.input, ctx)).slice(0, 60000) }; }
        catch (e) { return { type: "tool_result" as const, tool_use_id: t.id, content: `Error: ${(e as Error).message}`, is_error: true }; }
      }));
      merged.push({ role: "user", content: results });
    }
    return { content: "I ran out of analysis steps for this question — try asking something more specific.", toolsUsed, mode: "llm" };
  }

  // ─────────── Deterministic, data-grounded fallback ───────────
  private async askRules(ctx: ToolCtx, question: string): Promise<{ content: string; toolsUsed: string[]; mode: string }> {
    const q = question.toLowerCase();
    const used: string[] = [];
    const tool = async (n: string, i: any = {}) => { used.push(n); return runTool(n, i, ctx) as Promise<any>; };
    // Ticker detection: explicit uppercase tickers that exist in the security master, then well-known company names.
    const STOP = new Set(["I", "A", "AN", "MY", "ME", "IT", "IS", "OR", "AND", "THE", "TO", "OF", "IN", "ON", "DO", "AM", "BE", "WHY", "HOW", "WHAT", "RSI", "MACD", "ETF", "PE", "EPS", "AI", "US", "CEO", "IPO"]);
    const sym = (question.match(/\$?\b[A-Z]{1,5}(?:\.[A-Z])?\b/g) ?? []).map((t) => t.replace("$", "")).find((t) => !STOP.has(t) && !!this.svc.market.security(t))
      ?? UNIVERSE.find((u) => u.assetType !== "index" && q.includes(u.name.toLowerCase().split(/[ ,.]/)[0]) && u.name.split(" ")[0].length > 3)?.symbol;
    const lessons = (query: string) => searchLessons(query).slice(0, 3).map((l) => `- [${l.lessonTitle}](${l.link}) — ${l.course} (${l.level})`).join("\n");
    const sec = (facts: string[], interp: string[], assumptions: string[], learnQuery: string, practice: string) =>
      `**What the data shows**\n${facts.map((f) => `- ${f}`).join("\n")}\n\n**Interpretation**\n${interp.map((f) => `- ${f}`).join("\n")}\n\n**Assumptions & uncertainty**\n${assumptions.map((f) => `- ${f}`).join("\n")}\n\n**Learn next**\n${lessons(learnQuery) || "- Browse the Learn section"}\n\n**Practice**\n- ${practice}`;
    const simNote = this.svc.market.isReal ? "Prices are live market data (Alpaca, IEX real-time feed); all trading in VirtuaQuest uses virtual money." : "Prices in this deployment come from the VirtuaQuest simulation engine (no live data keys configured).";

    const concepts: Record<string, { k: RegExp; text: string; learn: string; practice: string }> = {
      macd: { k: /\bmacd\b/, text: "MACD = EMA(12) − EMA(26) of closing prices; the signal line is a 9-period EMA of MACD, and the histogram is their difference. A MACD crossing above its signal shows strengthening upward momentum; crossing below shows weakening. It lags price and generates false signals in sideways markets.", learn: "macd technical", practice: "Open any security in Terminal, enable MACD and find two crossovers — note what price did over the next 10 bars." },
      rsi: { k: /\brsi\b/, text: "RSI(14) compares average gains to average losses over 14 periods on a 0–100 scale. Readings above 70 are often called overbought and below 30 oversold — but in strong trends RSI can stay extreme for long periods. It measures momentum, not value.", learn: "rsi momentum", practice: "In Terminal enable RSI on a volatile name (e.g. TSLA) and check how often >70 readings were followed by declines." },
      diversification: { k: /diversif/, text: "Diversification combines assets that don't move in lockstep, reducing portfolio volatility without necessarily reducing expected return. It works across holdings, sectors, asset classes and geographies. VirtuaQuest measures 'effective positions' = 1 / Σ(weight²), which accounts for position sizes.", learn: "diversification risk", practice: "Complete the 'Diversify' challenge: ≥5 positions, ≥3 sectors, none above 30%." },
      inflation: { k: /inflation/, text: "Inflation erodes the real value of future cash flows. Central banks typically respond with higher rates, which raise discount rates and weigh most on long-duration assets such as high-growth stocks; companies with pricing power can pass costs through. Moderate, expected inflation tends to matter less than sudden surprises.", learn: "inflation rates macro", practice: "In Virtual Markets, trigger a 'Rate hike' event and compare how Technology vs Banking companies' fair values change (each event shows the exact rule applied)." },
      technical: { k: /technical analysis/, text: "Technical analysis studies price and volume to identify trends, momentum and support/resistance. Core tools: moving averages (trend), RSI/MACD (momentum), Bollinger Bands (volatility), and volume. It describes probabilities, not certainties, and works best combined with risk management.", learn: "technical analysis moving averages", practice: "Use the Indicator Lab exercise in the Technical Analysis course, then draw a trendline on a Terminal chart." },
      pe: { k: /\bp\/?e\b|price.to.earnings/, text: "P/E = share price ÷ earnings per share. It tells you how much investors pay per $1 of annual earnings. Compare within an industry — high-growth companies often carry higher P/Es, and P/E is undefined when earnings are negative.", learn: "valuation multiples pe", practice: "Use the Screener to filter P/E < 20 and dividend yield > 2%, then compare results' revenue growth." },
      stops: { k: /stop.?loss|trailing|stop order/, text: "A stop order becomes a market order once price crosses the stop; a stop-limit becomes a limit order (may not fill in fast markets); a trailing stop follows the price up by a fixed % or $ and never moves down. Protective stops define your maximum planned loss before you enter.", learn: "stops trailing", practice: "Place a 8% trailing stop on one of your positions and watch its stop price ratchet in Order History." },
    };

    // 1) Portfolio decline / performance
    if (/(why|what).*(portfolio|account).*(declin|down|drop|fall|lose|lost)|why.*(i|my).*(lose|losing|lost)/.test(q)) {
      const perf = await tool("get_portfolio_performance"); const p = await tool("get_portfolio");
      const t = perf.today; const losers = p.positions.filter((x: any) => Number(x.dayChange) < 0).sort((a: any, b: any) => Number(a.dayChange) - Number(b.dayChange));
      const worst = perf.contributions.filter((c: any) => Number(c.pnl) < 0).slice(-3).reverse();
      return { mode: "rules", toolsUsed: used, content: sec(
        [`Equity $${t.equity} (total return ${t.totalReturnPct}%, today ${t.dayChange} / ${t.dayChangePct}%).`, losers.length ? `Biggest drags today: ${losers.slice(0, 3).map((x: any) => `${x.symbol} ${x.dayChange} (${Number(x.dayChangePct).toFixed(2)}%)`).join(", ")}.` : "No position is down today.", worst.length ? `Largest cumulative P&L detractors: ${worst.map((c: any) => `${c.symbol} ${c.pnl}`).join(", ")}.` : "No position has a negative cumulative P&L.", `Fees paid so far: $${t.feesPaid}.`],
        [losers.length && Number(p.risk.largestWeightPct) > 30 ? `Your largest position is ${p.risk.largestWeightPct}% of equity, so its moves dominate your results.` : "Declines are spread across holdings rather than driven by one name.", `Cash is ${p.risk.cashPct}% of equity — cash cushions declines but also gains.`],
        [simNote, "Daily change for positions opened today is measured from your cost basis rather than the previous close."],
        "risk diversification drawdown", "Open Portfolio → Contributions and identify whether one position explains most of the decline; then review its sizing against the risk-based sizing lesson.") };
    }
    // 2) Trades analysis
    const mTrades = q.match(/last\s+(\d+)\s+trades?/) ?? (/(analy[sz]e|review).*(trades?)/.test(q) ? [null, "10"] : null);
    if (mTrades) {
      const n = Number(mTrades[1] ?? 10); const t = await tool("get_recent_trades", { limit: n });
      const ct = t.closedTrades as any[]; const wins = ct.filter((x) => x.pnl > 0);
      if (!t.fills.length) return { mode: "rules", toolsUsed: used, content: sec(["You don't have any executed trades yet."], ["There's nothing to analyse yet."], ["Analysis needs at least a few closed trades to be meaningful."], "buying selling market limit", "Place your first limit order in Trading and complete the 'Your first trade' challenge.") };
      return { mode: "rules", toolsUsed: used, content: sec(
        [`Last ${t.fills.length} fills: ${t.fills.filter((f: any) => f.side === "buy").length} buys, ${t.fills.filter((f: any) => f.side === "sell").length} sells.`, ct.length ? `${ct.length} closed round trips: ${wins.length} winners (${((wins.length / ct.length) * 100).toFixed(0)}%), average return ${(ct.reduce((s, x) => s + x.returnPct, 0) / ct.length).toFixed(2)}%, average hold ${(ct.reduce((s, x) => s + x.holdHours, 0) / ct.length).toFixed(1)}h.` : "No closed round trips yet — all recent trades are still open positions.", ...ct.slice(0, 5).map((x) => `${x.symbol}: ${x.returnPct.toFixed(2)}% over ${x.holdHours.toFixed(1)}h (P&L ${x.pnl.toFixed(2)})`)],
        [ct.length >= 3 ? (wins.length / ct.length < 0.4 ? "Win rate is low; that's fine only if winners are much larger than losers — check your average win vs loss on Trading DNA." : "Win rate is healthy; check whether losses are kept small relative to wins.") : "With fewer than 3 closed trades, any statistic is mostly noise."],
        ["Small samples are dominated by luck; patterns become reliable after roughly 20+ trades.", simNote],
        "risk management position sizing", "Before your next trade, write down entry, stop and target, size it with the Position Size calculator, then compare the outcome to your plan.") };
    }
    // 3) Repeated mistakes / patterns / DNA
    if (/mistake|repeat|pattern|habit|weakness|improve|dna|behavio/.test(q)) {
      const d = await tool("get_trading_dna");
      const issues = d.observations.filter((o: any) => o.severity !== "info");
      return { mode: "rules", toolsUsed: used, content: sec(
        issues.length ? issues.map((o: any) => `**${o.title}** (confidence ${Math.round(o.confidence * 100)}%): ${o.summary}`) : [`No problematic patterns detected across ${d.metrics.fills} fills.`],
        [`Trading style: ${d.profile.tradingStyle}; risk profile: ${d.profile.riskProfile}.`, ...Object.entries(d.scores).filter(([, v]: any) => v.score !== null).map(([k, v]: any) => `${k}: ${v.score}/100 — ${v.explanation}`)],
        ["Patterns describe observable trading behaviour, not personality.", "Confidence reflects sample size; small samples give low confidence."],
        issues[0]?.pattern?.replace(/_/g, " ") ?? "risk management", "Pick the top pattern above and set one rule to counter it for your next 10 trades (e.g. 'no new position within 1h of closing a loss').") };
    }
    // 4) Risk exposure
    if (/risk|exposure|concentrat|beta|volatil/.test(q) && !/reward/.test(q)) {
      const p = await tool("get_portfolio"); const d = await tool("get_trading_dna");
      return { mode: "rules", toolsUsed: used, content: sec(
        [`${p.risk.positions} positions; effective positions ${p.risk.effectivePositions}; largest weight ${p.risk.largestWeightPct}%; cash ${p.risk.cashPct}%.`, `Sector exposure: ${Object.entries(p.allocation.sectors).map(([k, v]) => `${k} $${v}`).join(", ") || "none"}.`, `Estimated portfolio beta ≈ ${d.metrics.portfolioBeta.toFixed(2)}; max drawdown ${d.metrics.maxDrawdownPct.toFixed(1)}%.`, `${d.metrics.protectiveOrderUsage.positionsProtectedNow} positions currently protected by stop orders.`],
        [Number(p.risk.largestWeightPct) > 30 ? "Single-name risk is high: one adverse move in your largest holding would dominate results." : "No single position dominates.", d.metrics.portfolioBeta > 1.2 ? "Beta above 1.2 means the portfolio tends to amplify market moves." : "Market sensitivity is moderate."],
        ["Beta uses each holding's simulated beta, weighted by position size.", simNote],
        "diversification portfolio construction risk", "Rebalance so no position exceeds 15% and complete the 'Size with discipline' challenge.") };
    }
    // 5) Financial statements for a symbol
    if (sym && /financial|statement|balance|income|cash flow|earnings|fundamental/.test(q)) {
      const f = await tool("get_fundamentals", { symbol: sym });
      if (f.error) return { mode: "rules", toolsUsed: used, content: `I don't have fundamentals for ${sym}.` };
      const is = f.incomeStatement.at(-1), bs = f.balanceSheet.at(-1), cf = f.cashFlow.at(-1);
      const B = (x: any) => `$${(Number(x) / 1e9).toFixed(2)}B`;
      return { mode: "rules", toolsUsed: used, content: sec(
        [`Source: ${f.sourceLabel} (${f.dataType}).`, is ? `Income statement (${is.period}): revenue ${B(is.revenue)}, gross profit ${B(is.grossProfit)}, net income ${B(is.netIncome)} → net margin ${((is.netIncome / is.revenue) * 100).toFixed(1)}%.` : "No income statement (ETF).", bs ? `Balance sheet: assets ${B(bs.totalAssets)}, liabilities ${B(bs.totalLiabilities)}, equity ${B(bs.shareholdersEquity)}, debt ${B(bs.totalDebt)}.` : "", cf ? `Cash flow: operating ${B(cf.operatingCashFlow)}, capex ${B(cf.capitalExpenditure)}, free cash flow ${B(cf.freeCashFlow)}.` : "", `Valuation: P/E ${f.peRatio ?? "n/a"}, EPS ${f.eps}, dividend yield ${f.dividendYield}%.`].filter(Boolean),
        [is && cf ? (Number(cf.operatingCashFlow) > Number(is.netIncome) ? "Operating cash flow exceeds net income — earnings are backed by cash." : "Net income exceeds operating cash flow — check working capital or non-cash gains.") : "", bs ? `Liabilities are ${((bs.totalLiabilities / bs.totalAssets) * 100).toFixed(0)}% of assets.` : ""].filter(Boolean),
        [f.dataType === "simulated" ? "These figures are generated by the simulation engine for teaching and are NOT the company's reported financials." : "Figures as provided by the data source."],
        "financial statements balance sheet cash flow", `Open ${sym} in Terminal → Financials and compute its free-cash-flow margin for each year.`) };
    }
    // 6) Concepts
    for (const c of Object.values(concepts)) if (c.k.test(q)) return { mode: "rules", toolsUsed: used, content: sec([c.text], ["This is a general explanation, not a recommendation about any specific security."], ["Indicators and models describe the past; none reliably predicts future prices."], c.learn, c.practice) };
    // 7) A symbol question
    if (sym) {
      const qt = await tool("get_quote", { symbol: sym }); const t = await tool("get_technicals", { symbol: sym, range: "6M" });
      return { mode: "rules", toolsUsed: used, content: sec(
        [`${sym} last ${Number(qt.price).toFixed(2)} (${Number(qt.changePct).toFixed(2)}% today) — ${qt.sourceLabel}, ${qt.dataType}, as of ${qt.asOf}.`, t.error ? "" : `6M return ${t.periodReturnPct}%, annualised volatility ${t.annualisedVolPct}%, SMA20 ${t.sma20}, SMA50 ${t.sma50}, RSI14 ${t.rsi14}, MACD ${t.macd} vs signal ${t.macdSignal}.`].filter(Boolean),
        [!t.error ? `${Number(t.last) > Number(t.sma50) ? "Price is above its 50-day average (uptrend by that measure)." : "Price is below its 50-day average (downtrend by that measure)."} ${Number(t.rsi14) > 70 ? "RSI above 70 shows strong recent momentum." : Number(t.rsi14) < 30 ? "RSI below 30 shows strong recent selling." : "RSI is in a neutral range."}` : "Not enough history for technicals."],
        ["None of this is a forecast. Technical states can persist or reverse.", simNote],
        "technical analysis moving averages", `Open ${sym} in Terminal, add SMA 20/50 and RSI, and write down what would invalidate your view before placing any trade.`) };
    }
    // 8) Default overview
    const p = await tool("get_portfolio"); const lp = await tool("get_learning_progress");
    return { mode: "rules", toolsUsed: used, content: sec(
      [`Portfolio equity $${p.totals.equity}, total return ${p.totals.totalReturnPct}%, ${p.positions.length} open positions, cash ${p.risk.cashPct}%.`, `Learning: ${lp.summary.coursesCompleted}/${lp.summary.totalCourses} courses, ${lp.summary.lessonsCompleted}/${lp.summary.totalLessons} lessons completed.`],
      ["I can analyse your trades, explain your risk exposure, review a company's financials, or teach a concept.", ...lp.recommendations.slice(0, 2).map((r: any) => `Recommended: ${r.title} — ${r.reason}`)],
      ["The built-in mentor answers from your data using rules."],
      q || "basics", "Try asking: “Analyze my last ten trades”, “What mistakes am I repeating?”, or “Explain AAPL's financial statements”.") };
  }
}
