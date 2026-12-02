/**
 * Market data provider abstraction. Business logic (trading engine, screener, analytics) only
 * talks to this interface, so real licensed feeds can be plugged in without changing callers.
 */
export type DataType = "realtime" | "delayed" | "historical" | "simulated" | "official-close";

export interface Attribution {
  source: string; // provider id, e.g. "simulated", "finnhub"
  sourceLabel: string; // human-readable label shown in UI
  dataType: DataType;
  asOf: string; // ISO timestamp of the data point
  delayMinutes?: number;
}

export interface Quote extends Attribution {
  symbol: string;
  price: string; // decimal string
  prevClose: string;
  open: string;
  high: string;
  low: string;
  change: string;
  changePct: string;
  volume: number;
  avgVolume: number;
  bid: string;
  ask: string;
  week52High: string;
  /** Size (shares) of the last trade, when the provider reports it. */
  lastSize?: number;
  week52Low: string;
  // ── Multi-asset fields (absent = a US stock/ETF priced in USD, 1 share per unit) ──
  /** us_equity | global_equity | crypto | option | index | fx */
  assetClass?: AssetClass;
  /** Currency the price is quoted in (after pence→pounds etc. normalisation). */
  currency?: string;
  /** USD value of 1 unit of `currency` at quote time (1 for USD). */
  fxToUsd?: string;
  /** Units of the underlying per contract (100 for US equity options). */
  multiplier?: number;
  /** Whether this instrument's own market is open right now (crypto: always). */
  marketOpen?: boolean;
  exchange?: string;
  name?: string;
  option?: { underlying: string; expiration: string; right: "call" | "put"; strike: number; iv: number | null; greeks: { delta: number; gamma: number; theta: number; vega: number } | null };
}
export type AssetClass = "us_equity" | "global_equity" | "crypto" | "option" | "index" | "fx";

/** USD value of `qty` units at `price` (local currency), e.g. 2 contracts × $3.10 premium × 100 = $620. */
export function usdValue(q: Pick<Quote, "fxToUsd" | "multiplier">, price: string | number, qty: string | number = 1): number {
  return Number(price) * Number(qty) * Number(q.fxToUsd ?? 1) * (q.multiplier ?? 1);
}

export interface Bar { time: number; open: number; high: number; low: number; close: number; volume: number }
export interface History extends Attribution { symbol: string; interval: string; bars: Bar[] }

export interface StatementRow { period: string; [k: string]: string | number }
export interface Fundamentals extends Attribution {
  symbol: string;
  /** Market capitalisation, always converted to USD ("" if no FX rate was available). */
  marketCap: string;
  /**
   * Currency of EPS, revenue, net income, dividends, statements and earnings. Foreign companies listed in the US
   * (ADRs such as HDB, TM, TSM) report in their home currency (INR, JPY, TWD…) and per HOME share.
   */
  currency?: string;
  /** True when per-share figures refer to home-market shares, not the US listing (ADR). */
  perHomeShare?: boolean;
  /** True when the quarterly earnings table is per US share (ADS) rather than per home share. */
  earningsPerAds?: boolean;
  sharesOutstanding: number;
  peRatio: string | null;
  eps: string;
  dividendYield: string;
  dividendPerShare: string;
  beta: string;
  revenueTTM: string;
  netIncomeTTM: string;
  revenueGrowthYoY: string;
  profitMargin: string;
  incomeStatement: StatementRow[];
  balanceSheet: StatementRow[];
  cashFlow: StatementRow[];
  earnings: { quarter: string; reportDate: string; epsEstimate: string; epsActual: string; surprisePct: string; revenue: string }[];
  analyst: null | { rating: string; period: string; strongBuy: number; buy: number; hold: number; sell: number; strongSell: number };
  logo?: string;
  website?: string;
  industry?: string;
  description: string;
}

export interface NewsItem extends Attribution { id: string; headline: string; summary: string; symbols: string[]; sentiment: "positive" | "negative" | "neutral"; publishedAt: string; url?: string; image?: string; publisher?: string }

export interface MarketDataProvider {
  id: string;
  label: string;
  /** Live tick hook (simulated providers advance prices; real ones may poll). */
  tick?(): void | Promise<void>;
  getQuote(symbol: string): Promise<Quote | null>;
  getHistory(symbol: string, range: string): Promise<History | null>;
  getFundamentals(symbol: string): Promise<Fundamentals | null>;
  getNews(symbol?: string, limit?: number): Promise<NewsItem[]>;
  /** Optional batch quote (preferred when available). */
  getQuotes?(symbols: string[]): Promise<Record<string, Quote>>;
  /** Estimated shares tradable per engine tick (drives partial fills). */
  liquidity?(symbol: string): number;
}
