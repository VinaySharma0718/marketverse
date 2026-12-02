import { makeFetcher, RateLimiter } from "./http.js";

/**
 * Alpaca Market Data API client (https://docs.alpaca.markets/docs/about-market-data-api).
 * Free plan: real-time IEX feed; consolidated (SIP) history except the most recent 15 minutes.
 * Only data endpoints and the read-only assets list are used — no orders are ever sent to Alpaca.
 */
export interface AlpacaBar { t: string; o: number; h: number; l: number; c: number; v: number }
export interface AlpacaSnapshot {
  latestTrade?: { t: string; p: number; s: number };
  latestQuote?: { t: string; ap: number; bp: number; as: number; bs: number };
  minuteBar?: AlpacaBar; dailyBar?: AlpacaBar; prevDailyBar?: AlpacaBar;
}
export interface AlpacaOptionSnapshot {
  latestTrade?: { t: string; p: number; s: number };
  latestQuote?: { t: string; ap: number; bp: number; as: number; bs: number };
  dailyBar?: AlpacaBar; prevDailyBar?: AlpacaBar;
  greeks?: { delta: number; gamma: number; theta: number; vega: number; rho: number } | null;
  impliedVolatility?: number | null;
}
export interface AlpacaNews { id: number; headline: string; summary: string; author: string; created_at: string; updated_at: string; url: string; source: string; symbols: string[]; images?: { size: string; url: string }[] }
export interface AlpacaAsset { symbol: string; name: string; exchange: string; status: string; tradable: boolean; class: string; fractionable?: boolean; attributes?: string[] }

export class AlpacaClient {
  readonly feed: string;
  readonly histFeed: string;
  private data: ReturnType<typeof makeFetcher>;
  private trading: ReturnType<typeof makeFetcher>;
  constructor(keyId: string, secret: string, opts: { feed?: string; histFeed?: string; tradingBase?: string } = {}) {
    const headers = { "APCA-API-KEY-ID": keyId, "APCA-API-SECRET-KEY": secret, Accept: "application/json" };
    const limiter = new RateLimiter(190); // free plan allows 200 requests/minute
    this.data = makeFetcher({ base: "https://data.alpaca.markets", headers, limiter, timeoutMs: 10000 });
    this.trading = makeFetcher({ base: opts.tradingBase ?? "https://paper-api.alpaca.markets", headers, limiter, timeoutMs: 20000 });
    this.feed = opts.feed ?? "iex";
    this.histFeed = opts.histFeed ?? "sip";
  }

  async snapshots(symbols: string[]): Promise<Record<string, AlpacaSnapshot>> {
    const out: Record<string, AlpacaSnapshot> = {};
    for (let i = 0; i < symbols.length; i += 200) {
      const chunk = symbols.slice(i, i + 200);
      const r = await this.data<Record<string, AlpacaSnapshot>>(`/v2/stocks/snapshots?symbols=${chunk.map(encodeURIComponent).join(",")}&feed=${this.feed}`, 4000);
      Object.assign(out, r);
    }
    return out;
  }

  /** Bars between start and end. Uses consolidated SIP history when allowed, falling back to IEX. */
  async bars(symbol: string, timeframe: string, start: Date, end?: Date, ttlMs = 60_000): Promise<AlpacaBar[]> {
    const fetchFeed = async (feed: string, endAt?: Date) => {
      const bars: AlpacaBar[] = []; let token = "";
      for (let page = 0; page < 10; page++) {
        const q = `/v2/stocks/${encodeURIComponent(symbol)}/bars?timeframe=${timeframe}&start=${start.toISOString()}${endAt ? `&end=${endAt.toISOString()}` : ""}&limit=10000&adjustment=all&feed=${feed}${token ? `&page_token=${token}` : ""}`;
        const r = await this.data<{ bars: AlpacaBar[] | null; next_page_token: string | null }>(q, ttlMs);
        bars.push(...(r.bars ?? []));
        if (!r.next_page_token) break; token = r.next_page_token;
      }
      return bars;
    };
    if (this.histFeed === "sip") {
      // Free plans may not query SIP data from the last 15 minutes.
      const safeEnd = new Date(Math.min((end ?? new Date()).getTime(), Date.now() - 16 * 60_000));
      try { return await fetchFeed("sip", safeEnd); } catch { /* fall through to IEX */ }
    }
    return fetchFeed(this.feed, end);
  }

  /**
   * Official consolidated (SIP) daily bars for many symbols in one request. On the free plan SIP data
   * must be at least 15 minutes old, so `end` is clamped accordingly.
   */
  async dailyBarsMulti(symbols: string[], days = 10, adjustment: "raw" | "split" = "raw"): Promise<Record<string, AlpacaBar[]>> {
    const out: Record<string, AlpacaBar[]> = {};
    const start = new Date(Date.now() - days * 864e5).toISOString();
    const end = new Date(Date.now() - 16 * 60_000).toISOString();
    for (let i = 0; i < symbols.length; i += 100) {
      const chunk = symbols.slice(i, i + 100);
      let token = "";
      for (let page = 0; page < 5; page++) {
        const r = await this.data<{ bars: Record<string, AlpacaBar[]> | null; next_page_token: string | null }>(
          `/v2/stocks/bars?symbols=${chunk.map(encodeURIComponent).join(",")}&timeframe=1Day&start=${start}&end=${end}&limit=10000&adjustment=${adjustment}&feed=sip${token ? `&page_token=${token}` : ""}`, adjustment === "raw" ? 5 * 60_000 : 6 * 3600_000);
        for (const [s, bars] of Object.entries(r.bars ?? {})) (out[s] ??= []).push(...bars);
        if (!r.next_page_token) break; token = r.next_page_token;
      }
    }
    return out;
  }

  async news(symbols?: string[], limit = 30): Promise<AlpacaNews[]> {
    const q = `/v1beta1/news?limit=${Math.min(50, limit)}&sort=desc${symbols?.length ? `&symbols=${symbols.map(encodeURIComponent).join(",")}` : ""}`;
    const r = await this.data<{ news: AlpacaNews[] }>(q, 120_000);
    return r.news ?? [];
  }

  async movers(top = 20) {
    return this.data<{ gainers: { symbol: string; percent_change: number; change: number; price: number }[]; losers: { symbol: string; percent_change: number; change: number; price: number }[]; last_updated: string }>(`/v1beta1/screener/stocks/movers?top=${top}`, 60_000);
  }
  async mostActive(top = 20) {
    return this.data<{ most_actives: { symbol: string; volume: number; trade_count: number }[]; last_updated: string }>(`/v1beta1/screener/stocks/most-actives?by=volume&top=${top}`, 60_000);
  }

  /** All active US equities/ETFs (read-only reference data). */
  async assets(): Promise<AlpacaAsset[]> {
    return this.trading<AlpacaAsset[]>("/v2/assets?status=active&asset_class=us_equity", 6 * 3600_000);
  }

  /**
   * US option chain snapshots for one underlying (free plan: the "indicative" feed — quotes are
   * indicative, trades 15 min delayed; greeks + implied volatility included).
   */
  async optionChain(underlying: string, opts: { expiration?: string; expirationGte?: string; expirationLte?: string; feed?: string } = {}): Promise<Record<string, AlpacaOptionSnapshot>> {
    const out: Record<string, AlpacaOptionSnapshot> = {}; let token = "";
    const f = opts.feed ?? "indicative";
    for (let page = 0; page < 10; page++) {
      const q = `/v1beta1/options/snapshots/${encodeURIComponent(underlying)}?feed=${f}&limit=1000${opts.expiration ? `&expiration_date=${opts.expiration}` : ""}${opts.expirationGte ? `&expiration_date_gte=${opts.expirationGte}` : ""}${opts.expirationLte ? `&expiration_date_lte=${opts.expirationLte}` : ""}${token ? `&page_token=${token}` : ""}`;
      const r = await this.data<{ snapshots: Record<string, AlpacaOptionSnapshot> | null; next_page_token: string | null }>(q, 15_000);
      Object.assign(out, r.snapshots ?? {});
      if (!r.next_page_token) break; token = r.next_page_token;
    }
    return out;
  }
  /** Active option contracts for an underlying (reference data). Alpaca defaults to "expiring by next weekend", so ask for 2 years. */
  async optionContracts(underlying: string): Promise<{ symbol: string; expiration_date: string; strike_price: string; type: "call" | "put"; open_interest?: string }[]> {
    const out: any[] = []; let token = "";
    for (let page = 0; page < 5; page++) {
      const r = await this.trading<{ option_contracts: any[]; next_page_token: string | null }>(`/v2/options/contracts?underlying_symbols=${encodeURIComponent(underlying)}&status=active&expiration_date_lte=${new Date(Date.now() + 2 * 365 * 864e5).toISOString().slice(0, 10)}&limit=10000${token ? `&page_token=${token}` : ""}`, 3600_000);
      out.push(...(r.option_contracts ?? []));
      if (!r.next_page_token) break; token = r.next_page_token;
    }
    return out;
  }
  /** Snapshots for specific option contracts (OCC symbols). */
  async optionSnapshots(symbols: string[], feed = "indicative"): Promise<Record<string, AlpacaOptionSnapshot>> {
    const out: Record<string, AlpacaOptionSnapshot> = {};
    for (let i = 0; i < symbols.length; i += 100) {
      const r = await this.data<{ snapshots: Record<string, AlpacaOptionSnapshot> | null }>(`/v1beta1/options/snapshots?symbols=${symbols.slice(i, i + 100).join(",")}&feed=${feed}`, 5_000);
      Object.assign(out, r.snapshots ?? {});
    }
    return out;
  }

  async clock() { return this.trading<{ timestamp: string; is_open: boolean; next_open: string; next_close: string }>("/v2/clock", 30_000); }
}

/**
 * Alpaca crypto market data (https://docs.alpaca.markets/docs/crypto-pricing-data). Real-time, 24/7,
 * and free — the crypto endpoints work even without API keys (keys only raise the rate limit).
 * App symbols use "BTC-USD"; Alpaca uses "BTC/USD".
 */
export class AlpacaCryptoClient {
  private data: ReturnType<typeof makeFetcher>;
  constructor(keyId?: string, secret?: string) {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (keyId && secret) { headers["APCA-API-KEY-ID"] = keyId; headers["APCA-API-SECRET-KEY"] = secret; }
    this.data = makeFetcher({ base: "https://data.alpaca.markets", headers, limiter: new RateLimiter(keyId ? 150 : 50), timeoutMs: 10000 });
  }
  static toAlpaca(s: string) { return s.replace("-", "/"); }
  static fromAlpaca(s: string) { return s.replace("/", "-"); }
  async snapshots(symbols: string[]): Promise<Record<string, AlpacaSnapshot>> {
    if (!symbols.length) return {};
    const r = await this.data<{ snapshots: Record<string, AlpacaSnapshot> }>(`/v1beta3/crypto/us/snapshots?symbols=${symbols.map((s) => encodeURIComponent(AlpacaCryptoClient.toAlpaca(s))).join(",")}`, 3000);
    return Object.fromEntries(Object.entries(r.snapshots ?? {}).map(([k, v]) => [AlpacaCryptoClient.fromAlpaca(k), v]));
  }
  async bars(symbol: string, timeframe: string, start: Date, ttlMs = 60_000): Promise<AlpacaBar[]> {
    const out: AlpacaBar[] = []; let token = ""; const sym = AlpacaCryptoClient.toAlpaca(symbol);
    for (let page = 0; page < 10; page++) {
      const r = await this.data<{ bars: Record<string, AlpacaBar[]>; next_page_token: string | null }>(`/v1beta3/crypto/us/bars?symbols=${encodeURIComponent(sym)}&timeframe=${timeframe}&start=${start.toISOString()}&limit=10000${token ? `&page_token=${token}` : ""}`, ttlMs);
      out.push(...(r.bars?.[sym] ?? []));
      if (!r.next_page_token) break; token = r.next_page_token;
    }
    return out;
  }
}
