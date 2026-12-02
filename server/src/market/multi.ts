import type { Bar, History, Quote } from "./types.js";
import { YahooClient, normaliseCurrency, type YahooMeta } from "./yahoo.js";
import { AlpacaCryptoClient, type AlpacaSnapshot, type AlpacaBar } from "./alpaca.js";
import { classify, exchangeOf, CRYPTO } from "./instruments.js";

const f = (n: number | undefined | null) => (n === undefined || n === null || !isFinite(n) ? "" : String(+n.toFixed(6)));

/** Converts any currency to USD using Yahoo FX rates (1 / "USDGBP=X"). Cached ~1 min. */
export class FxRates {
  private cache = new Map<string, { at: number; rate: number }>();
  constructor(private yahoo: YahooClient) {}
  async toUsd(currencies: string[]): Promise<Record<string, number>> {
    const out: Record<string, number> = { USD: 1 };
    const need = [...new Set(currencies.filter((c) => c && c !== "USD"))];
    const stale = need.filter((c) => { const x = this.cache.get(c); return !x || Date.now() - x.at > 60_000; });
    if (stale.length) {
      // Use USD→XXX and invert: Yahoo rounds to ~4 decimals, so "JPYUSD=X" (0.0063) would be ~0.5% off,
      // while "USDJPY=X" (158.73) keeps full precision.
      const metas = await this.yahoo.spark(stale.map((c) => `USD${c}=X`), 60_000).catch(() => ({} as Record<string, YahooMeta>));
      for (const c of stale) { const m = metas[`USD${c}=X`]; if (m?.regularMarketPrice) this.cache.set(c, { at: Date.now(), rate: 1 / m.regularMarketPrice }); }
    }
    for (const c of need) { const x = this.cache.get(c); if (x) out[c] = x.rate; }
    return out;
  }
}

const YAHOO_RANGE: Record<string, { range: string; interval: string; intraday?: boolean }> = {
  "1D": { range: "1d", interval: "5m", intraday: true }, "5D": { range: "5d", interval: "15m", intraday: true },
  "1M": { range: "1mo", interval: "1d" }, "3M": { range: "3mo", interval: "1d" }, "6M": { range: "6mo", interval: "1d" }, YTD: { range: "ytd", interval: "1d" },
  "1Y": { range: "1y", interval: "1d" }, "2Y": { range: "2y", interval: "1d" }, "5Y": { range: "5y", interval: "1wk" }, MAX: { range: "max", interval: "1mo" },
};

/**
 * World stocks, real index levels and FX via Yahoo Finance. Prices are kept in the instrument's own
 * currency (pence → pounds), with `fxToUsd` so the trading engine can settle in the USD account.
 */
export class GlobalProvider {
  readonly label = "Yahoo Finance (unofficial endpoints · exchange data may be delayed ~15–20 min)";
  constructor(readonly yahoo: YahooClient, readonly fx: FxRates, private now: () => Date = () => new Date()) {}

  async quotes(symbols: string[]): Promise<Record<string, Quote>> {
    if (!symbols.length) return {};
    const metas = await this.yahoo.spark(symbols);
    const rates = await this.fx.toUsd(Object.values(metas).map((m) => normaliseCurrency(m.currency).currency));
    const out: Record<string, Quote> = {};
    for (const [sym, m] of Object.entries(metas)) {
      const q = this.toQuote(sym, m, rates);
      if (q) out[sym] = q;
    }
    return out;
  }

  toQuote(symbol: string, m: YahooMeta, rates: Record<string, number>): Quote | null {
    const { currency, divisor } = normaliseCurrency(m.currency);
    const cls = classify(symbol);
    const price = m.regularMarketPrice / divisor;
    const prev = (m.previousClose ?? m.chartPreviousClose ?? m.regularMarketPrice) / divisor;
    if (!(price > 0)) return null;
    const now = this.now().getTime() / 1000;
    const reg = m.currentTradingPeriod?.regular;
    const open = cls === "fx" ? true : !!reg && now >= reg.start && now < reg.end;
    const spread = cls === "fx" ? 0.0001 : 0.0005; // Yahoo's chart feed has no bid/ask: use a narrow synthetic spread
    const fxToUsd = rates[currency];
    return {
      source: "yahoo", sourceLabel: `Yahoo Finance · ${m.fullExchangeName ?? m.exchangeName}${open ? " · may be delayed" : " · last close"}`,
      dataType: open ? "delayed" : "official-close", asOf: new Date(m.regularMarketTime * 1000).toISOString(), symbol,
      price: f(price), prevClose: f(prev), open: "", high: f((m.regularMarketDayHigh ?? 0) / divisor || null), low: f((m.regularMarketDayLow ?? 0) / divisor || null),
      change: f(price - prev), changePct: f(prev ? ((price - prev) / prev) * 100 : 0), volume: m.regularMarketVolume ?? 0, avgVolume: 0,
      bid: f(price * (1 - spread)), ask: f(price * (1 + spread)), week52High: f((m.fiftyTwoWeekHigh ?? 0) / divisor || null), week52Low: f((m.fiftyTwoWeekLow ?? 0) / divisor || null),
      assetClass: cls === "us_equity" ? "global_equity" : cls, currency, fxToUsd: fxToUsd === undefined ? undefined : String(+fxToUsd.toPrecision(10)), multiplier: 1, marketOpen: open,
      exchange: exchangeOf(symbol)?.market ?? m.fullExchangeName ?? m.exchangeName, name: m.longName ?? m.shortName,
    };
  }

  async history(symbol: string, range: string): Promise<History | null> {
    const spec = YAHOO_RANGE[range] ?? YAHOO_RANGE["6M"];
    const c = await this.yahoo.chart(symbol, spec.range, spec.interval, spec.intraday ? 60_000 : 15 * 60_000);
    const q = c?.indicators?.quote?.[0];
    if (!c || !c.timestamp || !q) return null;
    const { divisor } = normaliseCurrency(c.meta.currency);
    const bars: Bar[] = [];
    c.timestamp.forEach((t, i) => {
      const o = q.open[i], h = q.high[i], l = q.low[i], cl = q.close[i];
      if (o == null || h == null || l == null || cl == null) return;
      bars.push({ time: t, open: o / divisor, high: h / divisor, low: l / divisor, close: cl / divisor, volume: q.volume[i] ?? 0 });
    });
    if (!bars.length) return null;
    return { source: "yahoo", sourceLabel: `Yahoo Finance · ${c.meta.fullExchangeName ?? c.meta.exchangeName} historical prices`, dataType: "historical", asOf: new Date().toISOString(), symbol, interval: spec.interval, bars };
  }
}

const CRYPTO_TF: Record<string, { tf: string; days: number }> = {
  "1D": { tf: "5Min", days: 1 }, "5D": { tf: "30Min", days: 5 }, "1M": { tf: "1Day", days: 31 }, "3M": { tf: "1Day", days: 92 }, "6M": { tf: "1Day", days: 183 },
  YTD: { tf: "1Day", days: 366 }, "1Y": { tf: "1Day", days: 366 }, "2Y": { tf: "1Day", days: 731 }, "5Y": { tf: "1Week", days: 1827 }, MAX: { tf: "1Week", days: 3650 },
};

/** Real-time crypto (24/7) from Alpaca's crypto feed. */
export class CryptoProvider {
  readonly label = "Alpaca Crypto (real-time, 24/7)";
  constructor(readonly client: AlpacaCryptoClient) {}
  static names = new Map(CRYPTO.map((c) => [c.symbol, c.name]));

  async quotes(symbols: string[]): Promise<Record<string, Quote>> {
    if (!symbols.length) return {};
    const snaps = await this.client.snapshots(symbols);
    const out: Record<string, Quote> = {};
    for (const [sym, s] of Object.entries(snaps)) { const q = CryptoProvider.toQuote(sym, s); if (q) out[sym] = q; }
    return out;
  }
  static toQuote(symbol: string, s: AlpacaSnapshot): Quote | null {
    const price = s.latestTrade?.p ?? s.minuteBar?.c ?? s.dailyBar?.c;
    if (!price) return null;
    const ref = s.prevDailyBar?.c ?? s.dailyBar?.o ?? price;
    return {
      source: "alpaca-crypto", sourceLabel: "Alpaca Crypto · real-time · change since 00:00 UTC", dataType: "realtime",
      asOf: s.latestTrade?.t ?? new Date().toISOString(), symbol, price: f(price), prevClose: f(ref), open: f(s.dailyBar?.o), high: f(s.dailyBar?.h), low: f(s.dailyBar?.l),
      change: f(price - ref), changePct: f(ref ? ((price - ref) / ref) * 100 : 0), volume: s.dailyBar?.v ?? 0, avgVolume: 0,
      bid: f(s.latestQuote?.bp || price), ask: f(s.latestQuote?.ap || price), week52High: "", week52Low: "", lastSize: s.latestTrade?.s,
      assetClass: "crypto", currency: "USD", fxToUsd: "1", multiplier: 1, marketOpen: true, exchange: "Crypto (24/7)", name: CryptoProvider.names.get(symbol),
    };
  }
  async history(symbol: string, range: string): Promise<History | null> {
    const spec = CRYPTO_TF[range] ?? CRYPTO_TF["6M"];
    const raw: AlpacaBar[] = await this.client.bars(symbol, spec.tf, new Date(Date.now() - spec.days * 864e5), spec.tf.endsWith("Min") ? 30_000 : 10 * 60_000);
    if (!raw.length) return null;
    return { source: "alpaca-crypto", sourceLabel: "Alpaca Crypto · historical bars", dataType: "historical", asOf: new Date().toISOString(), symbol, interval: spec.tf,
      bars: raw.map((b) => ({ time: Math.floor(Date.parse(b.t) / 1000), open: b.o, high: b.h, low: b.l, close: b.c, volume: b.v })) };
  }
}
