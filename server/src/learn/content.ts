/**
 * Curriculum. Lessons are short, practical, and link to interactive exercises (rendered client-side)
 * and simulated trading challenges (evaluated server-side against the learner's real simulated account).
 */
export type Level = "beginner" | "intermediate" | "advanced";
export interface Question { q: string; options: string[]; answer: number; explain: string }
export interface Lesson { id: string; title: string; minutes: number; body: string; exercise?: "market-cap" | "position-size" | "compound" | "pe-ratio" | "indicator-lab" | "diversification" | "sharpe" }
export interface Course { id: string; level: Level; title: string; summary: string; tags: string[]; lessons: Lesson[]; quiz: { id: string; passPct: number; questions: Question[] }; challengeIds?: string[] }
export interface Challenge { id: string; title: string; description: string; level: Level; check: string }

const L = (id: string, title: string, minutes: number, body: string, exercise?: Lesson["exercise"]): Lesson => ({ id, title, minutes, body: body.trim(), exercise });
const Q = (q: string, options: string[], answer: number, explain: string): Question => ({ q, options, answer, explain });

export const COURSES: Course[] = [
  // ───────── BEGINNER ─────────
  {
    id: "beg-fundamentals", level: "beginner", title: "Stock Market Fundamentals", summary: "What a share is, why companies issue stock, and how prices move.", tags: ["stocks", "basics"],
    lessons: [
      L("beg-fundamentals-1", "What is a stock?", 6, `
A **share of stock** is a fractional ownership claim on a company. If a company has 1,000,000 shares outstanding and you own 1,000, you own 0.1% of it — a proportional claim on its future profits and assets after debts.

Companies issue shares to raise capital without borrowing. Once listed, shares trade between investors on the **secondary market**; the company doesn't receive money from those trades.

**Why prices move:** a price is simply the last level at which a buyer and seller agreed to trade. It moves as investors update their expectations of future cash flows, as interest rates change (which changes what future cash is worth today), and as supply and demand for the shares shift.

Key idea: *price is not value*. Price is what you pay; value is an estimate of what the business is worth.`),
      L("beg-fundamentals-2", "Returns: price change + dividends", 5, `
Your **total return** has two parts:

1. **Capital gain/loss** — change in share price.
2. **Income** — dividends paid in cash.

Total return = (End price − Start price + Dividends) ÷ Start price.

Example: buy at $50, receive $1 in dividends, sell at $54 → (54 − 50 + 1) / 50 = **10%**.

Over long periods, reinvested dividends have historically been a large part of equity returns. In VirtuaQuest, dividends credit your cash automatically and appear in your ledger.`, "compound"),
    ],
    quiz: { id: "q-beg-fundamentals", passPct: 70, questions: [
      Q("Owning a share of stock means you own…", ["A loan to the company", "A fractional ownership claim on the company", "A guaranteed dividend", "A promise of a fixed price"], 1, "Shares are equity — ownership — not debt."),
      Q("When you buy shares from another investor on an exchange, the company receives…", ["The full purchase price", "Nothing from that trade", "Half the price", "Only the commission"], 1, "Secondary-market trades are between investors."),
      Q("Buy at $40, receive $2 dividends, sell at $42. Total return?", ["5%", "10%", "2%", "15%"], 1, "(42 − 40 + 2)/40 = 10%."),
    ] },
  },
  {
    id: "beg-exchanges", level: "beginner", title: "Understanding Exchanges", summary: "How exchanges, brokers, order books and market hours work.", tags: ["exchanges", "market structure"],
    lessons: [
      L("beg-exchanges-1", "Exchanges and the order book", 7, `
An **exchange** (NYSE, NASDAQ, LSE, NSE…) is a venue that matches buy and sell orders under common rules.

Each security has an **order book**: resting buy orders (**bids**) and sell orders (**asks/offers**). The highest bid and lowest ask form the **spread**. A trade happens when a buyer and seller agree on price.

Liquid securities (large caps, major ETFs) have tight spreads and deep books; illiquid ones have wide spreads, so trading them costs more.

You can see a live order book in **Virtual Markets**, where VirtuaQuest runs a real matching engine with price-time priority.`),
      L("beg-exchanges-2", "Market hours, holidays and sessions", 4, `
US equity exchanges run regular hours **09:30–16:00 ET**, Monday–Friday, closed on exchange holidays (e.g., Thanksgiving, Christmas) with some early closes at 13:00.

Orders placed while the market is closed **queue** until the next session. "Day" orders expire at the end of the session; "GTC" (good-'til-cancelled) orders persist.

VirtuaQuest implements the NYSE calendar. Administrators can enable or relax hour enforcement for classrooms in other time zones.`),
    ],
    quiz: { id: "q-beg-exchanges", passPct: 70, questions: [
      Q("The bid-ask spread is…", ["The daily price range", "The difference between the best ask and best bid", "The broker's fee", "The dividend yield"], 1, "Spread = best ask − best bid."),
      Q("A 'day' order placed and not filled by the close will…", ["Fill at the close", "Expire", "Become a market order", "Stay open forever"], 1, "Day orders expire at session end."),
      Q("Which typically has the tightest spread?", ["A tiny illiquid stock", "A major index ETF", "A newly listed micro-cap", "A delisted stock"], 1, "Liquidity narrows spreads."),
    ] },
  },
  {
    id: "beg-buy-sell", level: "beginner", title: "Buying and Selling", summary: "Order types, fills, slippage and fees — and when to use each.", tags: ["orders", "execution"], challengeIds: ["ch-first-trade", "ch-limit-order"],
    lessons: [
      L("beg-buy-sell-1", "Market vs limit orders", 6, `
- **Market order** — execute now at the best available price. Certainty of execution, *not* of price.
- **Limit order** — execute only at your price or better. Certainty of price, *not* of execution.

Large market orders can "walk the book", producing **slippage**: the difference between the quoted price and your average fill. VirtuaQuest models slippage from order size relative to liquidity, and may **partially fill** large orders across several ticks.`),
      L("beg-buy-sell-2", "Stops, trailing stops and take-profits", 7, `
- **Stop (stop-loss)** — becomes a market order once the price crosses your stop. A sell stop sits *below* the current price.
- **Stop-limit** — becomes a *limit* order at the stop. Protects price, but may not fill in a fast drop.
- **Trailing stop** — the stop follows the price up by a fixed % or $ amount and never moves down (for sells).
- **Take-profit** — sells when price reaches a target above the current price.

Protective orders are part of a plan: decide *before* entering how much you're willing to lose.`),
    ],
    quiz: { id: "q-beg-buy-sell", passPct: 70, questions: [
      Q("Which order guarantees price but not execution?", ["Market", "Limit", "Stop", "Trailing stop"], 1, "Limit orders only fill at your price or better."),
      Q("A 10% trailing stop on a stock that rises from $100 to $130 now triggers at…", ["$90", "$117", "$120", "$130"], 1, "Highest price $130 × 0.9 = $117."),
      Q("Slippage is most likely when…", ["Trading small orders in liquid stocks", "Placing large market orders in illiquid stocks", "Using limit orders", "The market is closed"], 1, "Size relative to liquidity drives market impact."),
    ] },
  },
  {
    id: "beg-market-cap", level: "beginner", title: "Market Capitalization", summary: "Size, valuation, and why market cap ≠ company value.", tags: ["valuation"],
    lessons: [
      L("beg-market-cap-1", "Calculating market cap", 5, `
**Market capitalization = share price × shares outstanding.**

Common buckets: mega-cap (>$200B), large-cap ($10–200B), mid-cap ($2–10B), small-cap ($300M–2B), micro-cap (<$300M).

A $10 stock isn't "cheaper" than a $500 stock — what matters is the price relative to the business's earnings and assets. **Enterprise value** (market cap + debt − cash) is a better gauge of what an acquirer would pay.`, "market-cap"),
    ],
    quiz: { id: "q-beg-market-cap", passPct: 70, questions: [
      Q("A company with 2B shares at $50 has a market cap of…", ["$25B", "$100B", "$52B", "$2.5B"], 1, "2B × $50 = $100B."),
      Q("Is a $10 stock cheaper than a $500 stock?", ["Always", "Not necessarily — compare valuation multiples", "Never", "Only if it pays dividends"], 1, "Share price alone says nothing about valuation."),
    ] },
  },
  {
    id: "beg-risk-reward", level: "beginner", title: "Risk and Reward", summary: "Volatility, drawdowns, diversification and the risk–return tradeoff.", tags: ["risk", "diversification"], challengeIds: ["ch-diversify-5"],
    lessons: [
      L("beg-risk-reward-1", "What is risk?", 6, `
In finance, risk usually means **uncertainty of outcomes**, often measured by **volatility** (standard deviation of returns) and **drawdown** (peak-to-trough decline).

A 50% loss needs a **100% gain** to recover. Avoiding large drawdowns matters more than catching every rally.

Higher expected returns generally require accepting more risk — but more risk doesn't *guarantee* more return.`),
      L("beg-risk-reward-2", "Diversification", 6, `
Combining assets that don't move perfectly together reduces portfolio volatility without necessarily reducing expected return — often called *the only free lunch in investing*.

Diversify across: **number of holdings**, **sectors**, **asset classes** (stocks, bonds, commodities), and **geographies**. Owning 10 semiconductor stocks is not diversified.

VirtuaQuest measures **effective number of positions** (1 ÷ Σ weight²) — it accounts for weights, so one 80% position plus nine tiny ones counts as ≈1.5.`, "diversification"),
    ],
    quiz: { id: "q-beg-risk-reward", passPct: 70, questions: [
      Q("After a 50% loss, what gain is required to break even?", ["50%", "75%", "100%", "200%"], 2, "0.5 × 2 = 1."),
      Q("Which portfolio is most diversified?", ["5 bank stocks", "1 stock at 90% + 4 others", "Stocks across 5 sectors plus a bond ETF, similar weights", "10 chip makers"], 2, "Different sectors and asset classes, balanced weights."),
      Q("Effective positions for weights 50%/50%?", ["1", "2", "4", "0.5"], 1, "1/(0.25+0.25)=2."),
    ] },
  },
  {
    id: "beg-investing", level: "beginner", title: "Basic Investing", summary: "Index funds, compounding, time horizon and costs.", tags: ["investing", "etf"], challengeIds: ["ch-etf-core"],
    lessons: [
      L("beg-investing-1", "Compounding and time", 5, `
Compounding means earning returns on prior returns. $10,000 at 7%/year becomes ~$19,700 in 10 years and ~$76,000 in 30.

Small costs compound too: a 1% annual fee on that 30-year example costs tens of thousands of dollars.`, "compound"),
      L("beg-investing-2", "Index funds and ETFs", 5, `
An **index fund/ETF** holds a basket tracking an index (e.g., S&P 500). Benefits: instant diversification, low costs, transparency.

Many professional managers fail to beat their benchmark after fees over long periods. Compare your VirtuaQuest portfolio against SPY on the **Portfolio** page to see how your active choices are doing.`),
    ],
    quiz: { id: "q-beg-investing", passPct: 70, questions: [
      Q("An ETF tracking the S&P 500 primarily offers…", ["Guaranteed returns", "Broad diversification at low cost", "Leverage", "Fixed income"], 1, "Index ETFs give low-cost diversification."),
      Q("Why do small annual fees matter?", ["They don't", "They compound over time", "They are tax-deductible", "They increase returns"], 1, "Costs compound just like returns."),
    ] },
  },

  // ───────── INTERMEDIATE ─────────
  {
    id: "int-technical-analysis", level: "intermediate", title: "Technical Analysis", summary: "Trends, moving averages, RSI, MACD and Bollinger Bands — and their limits.", tags: ["charts", "indicators"],
    lessons: [
      L("int-technical-analysis-1", "Trends and moving averages", 7, `
A **simple moving average (SMA)** averages the last *n* closes; an **exponential moving average (EMA)** weights recent closes more. Traders use them to identify trend direction (price above a rising 50/200-day average = uptrend) and crossovers.

Moving averages *lag* by construction — they describe what has happened, not what will.`, "indicator-lab"),
      L("int-technical-analysis-2", "RSI, MACD and Bollinger Bands", 9, `
- **RSI(14)** — momentum oscillator 0–100. Above 70 is often called "overbought", below 30 "oversold". In strong trends RSI can stay extreme for a long time.
- **MACD** — EMA(12) − EMA(26), with a 9-period signal line. Crossovers indicate momentum shifts; the histogram shows the gap.
- **Bollinger Bands** — SMA(20) ± 2 standard deviations. Bands widen in volatile periods and contract in quiet ones.

**Chasing momentum** — buying after a large run-up — is a common pattern VirtuaQuest's analytics detects. Indicators should support a plan, not trigger impulsive entries.`, "indicator-lab"),
    ],
    quiz: { id: "q-int-technical-analysis", passPct: 70, questions: [
      Q("MACD line is computed as…", ["SMA(50) − SMA(200)", "EMA(12) − EMA(26)", "RSI − 50", "Price − SMA(20)"], 1, "Standard MACD definition."),
      Q("An RSI reading of 82 means…", ["The stock will fall", "Recent gains have strongly outweighed losses", "The company is overvalued", "Volume is high"], 1, "RSI measures momentum, not value or the future."),
      Q("Bollinger Bands widen when…", ["Volatility rises", "Volume falls", "Dividends are paid", "Price is flat"], 0, "Bands are ±2σ."),
    ] },
  },
  {
    id: "int-fundamental-analysis", level: "intermediate", title: "Fundamental Analysis", summary: "Valuation multiples, growth, margins and quality.", tags: ["valuation", "fundamentals"],
    lessons: [
      L("int-fundamental-analysis-1", "Valuation multiples", 8, `
- **P/E** = price ÷ earnings per share. A P/E of 25 means investors pay $25 for each $1 of annual earnings.
- **P/S** = market cap ÷ revenue — useful for unprofitable companies.
- **EV/EBITDA** — accounts for debt, popular for comparing across capital structures.
- **Dividend yield** = annual dividend ÷ price.

A high multiple may reflect high expected growth; a low one may reflect risk or decline. Always compare within an industry.`, "pe-ratio"),
      L("int-fundamental-analysis-2", "Growth, margins and quality", 7, `
Look at **revenue growth**, **profit margin** (net income ÷ revenue), **return on equity**, **free cash flow** and **debt levels**. Consistent cash generation and manageable debt indicate resilience.

On each **Terminal** page, VirtuaQuest shows income statement, balance sheet, cash flow and earnings surprises (simulated figures in demo mode — clearly labelled).`),
    ],
    quiz: { id: "q-int-fundamental-analysis", passPct: 70, questions: [
      Q("Price $60, EPS $3. P/E?", ["18", "20", "30", "3"], 1, "60/3 = 20."),
      Q("For an unprofitable growth company, which multiple is often more useful?", ["P/E", "P/S", "Dividend yield", "Payout ratio"], 1, "P/E is undefined with negative earnings."),
    ] },
  },
  {
    id: "int-financial-statements", level: "intermediate", title: "Financial Statements", summary: "Reading the income statement, balance sheet and cash flow statement.", tags: ["accounting"],
    lessons: [
      L("int-financial-statements-1", "The three statements", 9, `
- **Income statement** — revenue, costs and profit over a period. Revenue − COGS = gross profit; − operating expenses = operating income; − interest & taxes = net income.
- **Balance sheet** — a snapshot: Assets = Liabilities + Shareholders' equity.
- **Cash flow statement** — cash from operations, investing (e.g., capex) and financing (debt, buybacks, dividends). **Free cash flow** = operating cash flow − capex.

Profits can be shaped by accounting choices; cash flow is harder to manipulate. Compare net income with operating cash flow.`),
    ],
    quiz: { id: "q-int-financial-statements", passPct: 70, questions: [
      Q("The balance sheet identity is…", ["Revenue − Costs = Profit", "Assets = Liabilities + Equity", "FCF = OCF + Capex", "EPS = Price / PE"], 1, "Fundamental accounting identity."),
      Q("Free cash flow is commonly…", ["Revenue − COGS", "Operating cash flow − capital expenditure", "Net income + dividends", "Cash on the balance sheet"], 1, "FCF = OCF − capex."),
    ] },
  },
  {
    id: "int-portfolio-construction", level: "intermediate", title: "Portfolio Construction", summary: "Allocation, position sizing, rebalancing and benchmarks.", tags: ["portfolio"], challengeIds: ["ch-max-weight", "ch-diversify-5"],
    lessons: [
      L("int-portfolio-construction-1", "Asset allocation and sizing", 8, `
Asset allocation (stocks/bonds/cash/commodities) drives most of a portfolio's risk. Within equities, cap any single position (e.g., ≤ 10–20%) to limit idiosyncratic risk.

**Rebalancing** periodically returns weights to targets, systematically trimming winners and adding to laggards.

Measure yourself against a **benchmark** that matches your risk — e.g., a 60/40 portfolio vs. 100% S&P 500 is apples to oranges.`, "diversification"),
    ],
    quiz: { id: "q-int-portfolio-construction", passPct: 70, questions: [
      Q("Rebalancing typically means…", ["Buying more of your biggest winner", "Restoring target weights", "Selling everything annually", "Only holding cash"], 1, "Return to target allocation."),
      Q("A concentrated 70% position mainly increases…", ["Diversification", "Idiosyncratic risk", "Dividend income", "Liquidity"], 1, "Single-name risk dominates."),
    ] },
  },
  {
    id: "int-risk-management", level: "intermediate", title: "Risk Management", summary: "Position sizing by risk, stop placement, drawdown control and behavioural pitfalls.", tags: ["risk", "behaviour"], challengeIds: ["ch-protective-stop", "ch-max-weight"],
    lessons: [
      L("int-risk-management-1", "Risk-based position sizing", 8, `
Decide how much of your account you're willing to lose on one idea (often 0.5–2%). Then:

**Shares = (Account × Risk %) ÷ (Entry − Stop)**

$100,000 account, 1% risk, entry $50, stop $46 → $1,000 ÷ $4 = **250 shares**.

This makes every trade's downside comparable, which also makes your results easier to evaluate.`, "position-size"),
      L("int-risk-management-2", "Behavioural pitfalls", 8, `
Common patterns (observable in trading records — not personality judgements):

- **Overtrading** — frequent trades accumulate fees and slippage.
- **Disposition effect** — selling winners too early and holding losers too long.
- **Oversizing after losses** — trying to "win it back".
- **Panic exits** — selling into sharp drops without a plan.

VirtuaQuest's **Trading DNA** detects these from your fills and shows the evidence.`),
    ],
    quiz: { id: "q-int-risk-management", passPct: 70, questions: [
      Q("$50,000 account, 2% risk, entry $40, stop $38. Shares?", ["250", "500", "1,000", "50"], 1, "$1,000 ÷ $2 = 500."),
      Q("Holding losers longer than winners is called…", ["Momentum", "The disposition effect", "Mean reversion", "Diversification"], 1, "Classic behavioural finance finding."),
      Q("Profitable results with very high concentration indicate…", ["Proven skill", "Returns that may be driven by risk-taking", "Low risk", "Diversification"], 1, "Profit ≠ skill; consider risk taken."),
    ] },
  },
  {
    id: "int-strategies", level: "intermediate", title: "Trading Strategies", summary: "Trend following, mean reversion, value and dividend strategies.", tags: ["strategy"],
    lessons: [
      L("int-strategies-1", "Strategy archetypes", 8, `
- **Trend following** — buy strength, cut losers quickly; win rate often < 50% but large winners.
- **Mean reversion** — buy temporary weakness expecting a return to average; higher win rate, smaller wins.
- **Value** — buy below estimated intrinsic value; requires patience.
- **Dividend/income** — focus on sustainable cash payouts.

Every strategy has regimes where it struggles. Define rules for entries, exits and sizing, then evaluate with enough trades to be meaningful.`),
    ],
    quiz: { id: "q-int-strategies", passPct: 70, questions: [
      Q("Trend-following strategies often have…", ["Very high win rates", "Lower win rates with larger average wins", "No losses", "Guaranteed returns"], 1, "Asymmetric payoff profile."),
      Q("Why do you need many trades to evaluate a strategy?", ["Brokers require it", "Small samples are dominated by luck", "Fees are lower", "It's not necessary"], 1, "Statistical significance."),
    ] },
  },

  // ───────── ADVANCED ─────────
  {
    id: "adv-quant-finance", level: "advanced", title: "Quantitative Finance", summary: "Returns distributions, volatility, correlation, Sharpe and drawdown statistics.", tags: ["quant", "statistics"],
    lessons: [
      L("adv-quant-finance-1", "Risk-adjusted performance", 9, `
- **Sharpe ratio** = (mean return − risk-free) ÷ std dev, annualised (× √252 for daily). Compares return per unit of total volatility.
- **Sortino** — like Sharpe but penalises only downside volatility.
- **Max drawdown** — worst peak-to-trough decline.
- **Beta** — sensitivity to the market; **alpha** — return unexplained by beta.

Returns are fat-tailed: extreme moves happen more often than a normal distribution predicts.`, "sharpe"),
    ],
    quiz: { id: "q-adv-quant-finance", passPct: 70, questions: [
      Q("Daily mean 0.05%, daily σ 1%. Approx annualised Sharpe (rf=0)?", ["0.05", "0.79", "5", "12.6"], 1, "0.0005/0.01 × √252 ≈ 0.79."),
      Q("Beta of 1.5 means the stock historically moved…", ["50% less than the market", "About 1.5× the market", "Opposite the market", "Independently"], 1, "Sensitivity to market moves."),
    ] },
  },
  {
    id: "adv-algo-trading", level: "advanced", title: "Algorithmic Trading", summary: "Systematic rules, backtesting pitfalls and execution.", tags: ["algo", "backtesting"],
    lessons: [
      L("adv-algo-trading-1", "Designing and testing rules", 10, `
An algorithm is a precise rule set: signal → sizing → execution → exit. Backtests are only as good as their assumptions.

Pitfalls: **look-ahead bias** (using data not available at the time), **survivorship bias** (testing only today's surviving companies), **overfitting** (too many parameters tuned to noise), and **ignoring costs** (fees, slippage, market impact).

Walk-forward and out-of-sample testing reduce overfitting.`),
    ],
    quiz: { id: "q-adv-algo-trading", passPct: 70, questions: [
      Q("Testing only on stocks that exist today introduces…", ["Look-ahead bias", "Survivorship bias", "Slippage", "Leverage"], 1, "Failed companies are excluded."),
      Q("Which best guards against overfitting?", ["Adding parameters", "Out-of-sample testing", "Ignoring costs", "Using fewer trades"], 1, "Validate on data not used to tune."),
    ] },
  },
  {
    id: "adv-portfolio-optimization", level: "advanced", title: "Portfolio Optimization", summary: "Mean-variance, efficient frontier, risk parity and their limitations.", tags: ["optimization"],
    lessons: [
      L("adv-portfolio-optimization-1", "Mean-variance and beyond", 10, `
Markowitz mean-variance optimisation finds weights that maximise expected return for a given variance; the set of such portfolios is the **efficient frontier**.

Problem: optimisers amplify estimation error in expected returns, producing extreme weights. Practitioners use constraints, shrinkage estimators, **minimum-variance** or **risk-parity** (equalising risk contributions) approaches.

Risk contribution of asset *i* = wᵢ × (Σw)ᵢ ÷ σₚ.`),
    ],
    quiz: { id: "q-adv-portfolio-optimization", passPct: 70, questions: [
      Q("A major weakness of unconstrained mean-variance optimisation is…", ["It ignores variance", "Sensitivity to expected-return estimation error", "It requires options", "It only works for bonds"], 1, "Small input changes → big weight changes."),
      Q("Risk parity aims to…", ["Equalise dollar weights", "Equalise risk contributions", "Maximise return", "Hold only low-volatility assets"], 1, "Each asset contributes equal risk."),
    ] },
  },
  {
    id: "adv-options", level: "advanced", title: "Options Fundamentals", summary: "Calls, puts, payoff diagrams, and the Greeks.", tags: ["options", "derivatives"],
    lessons: [
      L("adv-options-1", "Calls, puts and payoffs", 10, `
- A **call** gives the right to buy at the strike; a **put** the right to sell.
- Buyer's max loss = premium paid. Seller (writer) may face large losses.
- Value = intrinsic value + time value. Time value decays toward expiry (**theta**).
- **Delta** ≈ sensitivity to the underlying; **gamma** = change in delta; **vega** = sensitivity to volatility.

VirtuaQuest lets you trade US equity options with virtual money on the **Options** page (buying calls and puts; contracts cash-settle at expiry). This course builds the foundations.`),
    ],
    quiz: { id: "q-adv-options", passPct: 70, questions: [
      Q("Max loss for a call buyer is…", ["Unlimited", "The premium paid", "The strike price", "Zero"], 1, "You can only lose what you paid."),
      Q("Theta measures…", ["Sensitivity to volatility", "Time decay", "Sensitivity to rates", "Delta's change"], 1, "Time value erodes."),
    ] },
  },
  {
    id: "adv-macro", level: "advanced", title: "Macroeconomic Analysis", summary: "Rates, inflation, growth cycles and their effect on asset prices.", tags: ["macro", "rates", "inflation"],
    lessons: [
      L("adv-macro-1", "Rates, inflation and equities", 9, `
Higher interest rates raise the discount rate applied to future cash flows, which hits long-duration assets (high-growth tech, long bonds) hardest. Rates also raise borrowing costs for companies and consumers.

**Inflation** erodes the real value of fixed cash flows. Moderate inflation with pricing power can be tolerable for equities; high, unexpected inflation typically pressures valuations as central banks tighten.

In **Virtual Markets**, rate-change events transparently shift fair values by sector sensitivity — try one and watch prices adjust.`),
    ],
    quiz: { id: "q-adv-macro", passPct: 70, questions: [
      Q("Rising rates tend to hurt which most?", ["Short-duration value stocks", "Long-duration growth stocks", "Cash", "Short-term T-bills"], 1, "Distant cash flows are discounted more."),
      Q("Inflation primarily erodes…", ["Nominal prices", "The real value of fixed future cash flows", "Trading volume", "Exchange hours"], 1, "Purchasing power declines."),
    ] },
  },
  {
    id: "adv-modeling", level: "advanced", title: "Financial Modeling", summary: "Discounted cash flow models, assumptions and sensitivity analysis.", tags: ["dcf", "valuation"],
    lessons: [
      L("adv-modeling-1", "DCF basics", 10, `
A **discounted cash flow** model values a company as the present value of future free cash flows:

Value = Σ FCFₜ ÷ (1+r)ᵗ + Terminal value ÷ (1+r)ᴺ

Terminal value (often Gordon growth: FCFₙ₊₁ ÷ (r − g)) usually dominates. Small changes in r or g swing the result enormously — always run a **sensitivity table** and treat outputs as ranges, not precise answers.`),
    ],
    quiz: { id: "q-adv-modeling", passPct: 70, questions: [
      Q("In most DCFs the largest share of value comes from…", ["Year 1 cash flow", "The terminal value", "Dividends", "Cash on hand"], 1, "Terminal value typically dominates."),
      Q("Gordon growth terminal value requires…", ["g > r", "r > g", "r = g", "No discount rate"], 1, "Otherwise the formula breaks."),
    ] },
  },
];

export const CHALLENGES: Challenge[] = [
  { id: "ch-first-trade", title: "Your first trade", description: "Execute any buy order in your main account.", level: "beginner", check: "anyFill" },
  { id: "ch-limit-order", title: "Patience pays", description: "Get a limit order filled.", level: "beginner", check: "limitFill" },
  { id: "ch-etf-core", title: "Build a core", description: "Hold at least one broad-market ETF (SPY, QQQ, IWM or VEA) worth ≥ 20% of equity.", level: "beginner", check: "etfCore" },
  { id: "ch-diversify-5", title: "Diversify", description: "Hold ≥ 5 positions across ≥ 3 sectors with no position above 30%.", level: "beginner", check: "diversified" },
  { id: "ch-protective-stop", title: "Plan your exit", description: "Have an open stop or trailing-stop order protecting an existing position.", level: "intermediate", check: "protectiveStop" },
  { id: "ch-max-weight", title: "Size with discipline", description: "Invest ≥ 70% of equity while keeping every position ≤ 15%.", level: "intermediate", check: "maxWeight" },
];

export const findLesson = (id: string) => { for (const c of COURSES) { const l = c.lessons.find((x) => x.id === id); if (l) return { course: c, lesson: l }; } return null; };
export const findCourse = (id: string) => COURSES.find((c) => c.id === id);
export const findQuiz = (id: string) => COURSES.find((c) => c.quiz.id === id);
