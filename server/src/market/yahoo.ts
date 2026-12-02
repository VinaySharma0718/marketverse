import { makeFetcher, RateLimiter } from "./http.js";

/**
 * Yahoo Finance client for world markets (London, Bombay/NSE, Tokyo, Hong Kong, Frankfurt, …), real index
 * levels and FX rates.
 *
 * IMPORTANT — read before relying on it:
 *  • Yahoo has NO official public API. These are the endpoints its own website uses. They need no key,
 *    but they can change or be blocked without notice, and Yahoo's terms only allow personal use.
 *    That is why it is a separate, switchable source (YAHOO_ENABLED) and every payload says "Yahoo Finance".
 *  • Many exchanges are delayed (typically ~15–20 min, depending on the exchange's licensing).
 *  • Only the /v8 chart, /v7 spark and /v1 search endpoints are used: they work without a cookie "crumb";
 *    /v7 quote and the options endpoint do not.
 */
export interface YahooMeta {
  symbol: string; currency: string | null; exchangeName: string; fullExchangeName?: string; instrumentType: string;
  regularMarketTime: number; regularMarketPrice: number; chartPreviousClose?: number; previousClose?: number;
  regularMarketDayHigh?: number; regularMarketDayLow?: number; regularMarketVolume?: number;
  fiftyTwoWeekHigh?: number; fiftyTwoWeekLow?: number; longName?: string; shortName?: string;
  exchangeTimezoneName?: string; gmtoffset?: number;
  currentTradingPeriod?: { regular?: { start: number; end: number } };
}
export interface YahooChart {
  meta: YahooMeta;
  timestamp?: number[];
  indicators?: { quote?: { open: (number | null)[]; high: (number | null)[]; low: (number | null)[]; close: (number | null)[]; volume: (number | null)[] }[] };
}
export interface YahooSearchHit { symbol: string; shortname?: string; longname?: string; exchange?: string; exchDisp?: string; quoteType?: string; typeDisp?: string; sector?: string; industry?: string }

export class YahooClient {
  private get: ReturnType<typeof makeFetcher>;
  constructor() {
    // A browser-like User-Agent is required; ~100 req/min stays well under what the site tolerates.
    this.get = makeFetcher({ base: "https://query1.finance.yahoo.com", headers: { "User-Agent": "Mozilla/5.0 (VirtuaQuest market simulator)", Accept: "application/json" }, limiter: new RateLimiter(100), timeoutMs: 10000 });
  }

  async chart(symbol: string, range: string, interval: string, ttlMs = 60_000): Promise<YahooChart | null> {
    const r = await this.get<{ chart: { result: YahooChart[] | null; error: unknown } }>(`/v8/finance/chart/${encodeURIComponent(symbol)}?range=${range}&interval=${interval}&includePrePost=false`, ttlMs);
    return r.chart?.result?.[0] ?? null;
  }

  /** Latest metadata (price, previous close, trading period) for up to 20 symbols per request. */
  async spark(symbols: string[], ttlMs = 15_000): Promise<Record<string, YahooMeta>> {
    const out: Record<string, YahooMeta> = {};
    for (let i = 0; i < symbols.length; i += 20) {
      const chunk = symbols.slice(i, i + 20);
      const r = await this.get<{ spark: { result: { symbol: string; response: { meta: YahooMeta }[] }[] | null } }>(`/v7/finance/spark?symbols=${chunk.map(encodeURIComponent).join(",")}&range=1d&interval=1d`, ttlMs);
      for (const x of r.spark?.result ?? []) { const m = x.response?.[0]?.meta; if (m?.regularMarketPrice) out[x.symbol] = m; }
    }
    return out;
  }

  async search(q: string): Promise<YahooSearchHit[]> {
    const r = await this.get<{ quotes: YahooSearchHit[] }>(`/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=10&newsCount=0&listsCount=0`, 3600_000);
    return (r.quotes ?? []).filter((x) => x.symbol && (x.quoteType === "EQUITY" || x.quoteType === "ETF" || x.quoteType === "INDEX"));
  }
}

/** London quotes many shares in pence ("GBp"), Johannesburg in cents ("ZAc"), Tel Aviv in agorot ("ILA"). */
export function normaliseCurrency(currency: string | null | undefined): { currency: string; divisor: number } {
  if (currency === "GBp" || currency === "GBX") return { currency: "GBP", divisor: 100 };
  if (currency === "ZAc") return { currency: "ZAR", divisor: 100 };
  if (currency === "ILA") return { currency: "ILS", divisor: 100 };
  return { currency: (currency ?? "USD").toUpperCase(), divisor: 1 };
}
