import type { Bar, Fundamentals, History, MarketDataProvider, NewsItem, Quote } from "./types.js";
import { AlpacaClient, type AlpacaSnapshot, type AlpacaBar } from "./alpaca.js";
import { FinnhubClient, normaliseStatements } from "./finnhub.js";
import { nyParts, marketSession } from "./calendar.js";
import { findCrossListing } from "./instruments.js";

/**
 * RealProvider — live market data from licensed APIs.
 *  • Prices/quotes, history, news, movers: Alpaca Market Data (IEX real-time feed on the free plan;
 *    consolidated SIP history except the latest 15 minutes).
 *  • Fundamentals, financial statements, earnings, analyst recommendation trends: Finnhub.
 * Every payload is attributed. Nothing here is synthetic; if data is unavailable, callers get null.
 */
const TF: Record<string, { tf: string; days: number; intraday?: number }> = {
  "1D": { tf: "5Min", days: 5, intraday: 1 }, "5D": { tf: "15Min", days: 10, intraday: 5 },
  "1M": { tf: "1Day", days: 35 }, "3M": { tf: "1Day", days: 100 }, "6M": { tf: "1Day", days: 190 }, "1Y": { tf: "1Day", days: 370 },
  "2Y": { tf: "1Day", days: 740 }, "5Y": { tf: "1Week", days: 1860 }, MAX: { tf: "1Month", days: 3650 },
};

/** Reporting currency of as-reported filings: the unit of the revenue/EPS concepts (e.g. "INR", "INR/shares"). */
export function reportingCurrency(data: { year?: number; report?: { ic?: { unit?: string; concept?: string }[] } }[]): string | null {
  // Newest recent filing first; filings older than three years are ignored (they may predate a change of currency).
  const recent = data.filter((y) => !y.year || y.year >= new Date().getUTCFullYear() - 3).sort((a, b) => (b.year ?? 0) - (a.year ?? 0));
  for (const y of recent) for (const c of y.report?.ic ?? []) {
    const u = (c.unit ?? "").split("/")[0].toUpperCase();
    if (/^[A-Z]{3}$/.test(u) && u !== "PURE" && u !== "SHR") return u;
  }
  return null;
}

/** Verified reporting currencies for US-listed companies whose provider metadata is unreliable. */
export const REPORTING_CURRENCY: Record<string, string> = Object.fromEntries(
  ["BABA", "TCOM", "BIDU", "JD", "PDD", "NIO", "LI", "XPEV", "BILI", "NTES", "TME", "ZTO", "BEKE", "VIPS", "IQ", "HTHT"].map((s) => [s, "CNY"]));

/** Home currency by country, used when the provider reports the currency of a secondary listing. */
export const COUNTRY_CURRENCY: Record<string, string> = { CN: "CNY", HK: "HKD", IN: "INR", JP: "JPY", TW: "TWD", KR: "KRW", BR: "BRL", MX: "MXN", ZA: "ZAR", ID: "IDR", TH: "THB", PH: "PHP", CL: "CLP", AR: "ARS", CO: "COP", PE: "PEN", TR: "TRY", DK: "DKK", SE: "SEK", NO: "NOK", CH: "CHF", AU: "AUD", NZ: "NZD", SG: "SGD", IL: "ILS" };

/**
 * Market cap of a foreign company in USD. The provider's figure is normally in the listing currency but is sometimes
 * already in USD; the reading closest to an independent estimate (P/E × net income, or P/S × revenue) is used.
 */
export function pickForeignMarketCap(home: number | null, fxList: number | null, reference: number | null): number | null {
  if (home === null || home <= 0) return null;
  const converted = fxList ? home * fxList : null;
  if (converted === null) return reference !== null && Math.abs(Math.log(home / reference)) < Math.log(1.6) ? home : null;
  if (reference === null || reference <= 0 || fxList === 1) return converted;
  return Math.abs(Math.log(home / reference)) < Math.abs(Math.log(converted / reference)) ? home : converted;
}

export class RealProvider implements MarketDataProvider {
  id = "alpaca+finnhub";
  label: string;
  private metricCache = new Map<string, Record<string, any>>();
  private volCache = new Map<string, number>();
  private pending = new Map<string, ((q: Quote | null) => void)[]>();
  private batchTimer: NodeJS.Timeout | null = null;
  /** Converts a currency to USD (set by MarketService when the FX source is available). */
  fxToUsd?: (currency: string) => Promise<number | null>;
  /**
   * 52-week range and average volume from this listing's own split-adjusted daily bars, so they are always in
   * the currency the security trades in (provider metrics for ADRs describe the home-market share).
   */
  private stats = new Map<string, { at: number; hi: number; lo: number; avgVol: number }>();
  private statsPending = new Map<string, Promise<void>>();
  /** Starts (or joins) the 52-week/volume lookup; the returned promise never rejects. */
  private warmStats(symbols: string[]): Promise<void> {
    const joined = symbols.map((s) => this.statsPending.get(s)).filter((p): p is Promise<void> => !!p);
    const need = symbols.filter((s) => { const x = this.stats.get(s); return (!x || Date.now() - x.at > 6 * 3600_000) && !this.statsPending.has(s); });
    if (!need.length) return Promise.all(joined).then(() => {});
    // Optional enrichment: failures here must never affect the quote.
    const p = Promise.resolve().then(() => this.alpaca.dailyBarsMulti(need, 372, "split")).then((bars) => {
      for (const s of need) {
        const b = (bars[s] ?? []).sort((x, y) => x.t.localeCompare(y.t)).slice(-252);
        if (!b.length) continue;
        const last10 = b.slice(-10);
        // Ignore erroneous prints more than 25% beyond the day's open/close range.
        const hi = (x: AlpacaBar) => (x.h <= Math.max(x.o, x.c) * 1.25 ? x.h : Math.max(x.o, x.c));
        const lo = (x: AlpacaBar) => (x.l >= Math.min(x.o, x.c) * 0.75 ? x.l : Math.min(x.o, x.c));
        this.stats.set(s, { at: Date.now(), hi: Math.max(...b.map(hi)), lo: Math.min(...b.map(lo)), avgVol: Math.round(last10.reduce((a, x) => a + x.v, 0) / last10.length) });
      }
    }).catch(() => {}).finally(() => need.forEach((s) => this.statsPending.delete(s)));
    need.forEach((s) => this.statsPending.set(s, p));
    return Promise.all([p, ...joined]).then(() => {});
  }

  constructor(readonly alpaca: AlpacaClient, readonly finnhub: FinnhubClient | null, private onProfile?: (symbol: string, p: { sector?: string; name?: string; exchange?: string }) => void, private now: () => Date = () => new Date()) {
    this.label = `Alpaca Market Data (${alpaca.feed.toUpperCase()} real-time)${finnhub ? " · Finnhub fundamentals & news" : ""}`;
  }

  private toQuote(symbol: string, s: AlpacaSnapshot): Quote | null {
    const price = s.latestTrade?.p ?? s.minuteBar?.c ?? s.dailyBar?.c;
    if (!price) return null;
    const prev = s.prevDailyBar?.c ?? s.dailyBar?.o ?? price;
    // Before today's session opens, the "daily bar" is still yesterday's: compare against the bar before it.
    const sameDay = s.dailyBar && s.prevDailyBar && s.dailyBar.t.slice(0, 10) === s.prevDailyBar.t.slice(0, 10);
    const ref = sameDay ? s.dailyBar!.o : prev;
    const st = this.stats.get(symbol);
    if (s.prevDailyBar?.v) this.volCache.set(symbol, s.prevDailyBar.v);
    const f = (n: number | undefined) => (n === undefined || n === null ? "" : String(n));
    return {
      source: "alpaca", sourceLabel: `Alpaca · ${this.alpaca.feed.toUpperCase()} real-time (volume is ${this.alpaca.feed.toUpperCase()} venue only)`, dataType: "realtime",
      asOf: s.latestTrade?.t ?? s.minuteBar?.t ?? new Date().toISOString(), symbol,
      price: String(price), prevClose: String(ref), open: f(s.dailyBar?.o), high: f(s.dailyBar?.h), low: f(s.dailyBar?.l),
      change: String(+(price - ref).toFixed(4)), changePct: String(ref ? +(((price - ref) / ref) * 100).toFixed(4) : 0),
      volume: s.dailyBar?.v ?? 0, avgVolume: st?.avgVol ?? 0,
      bid: f(s.latestQuote?.bp || price), ask: f(s.latestQuote?.ap || price),
      // The live price can sit outside a range computed up to yesterday's bar, so widen it to include today.
      week52High: st ? f(Math.max(st.hi, price)) : "", week52Low: st ? f(Math.min(st.lo, price)) : "", lastSize: s.latestTrade?.s, currency: "USD", fxToUsd: "1",
    };
  }

  async getQuotes(symbols: string[]): Promise<Record<string, Quote>> {
    const uniq = [...new Set(symbols.filter((s) => /^[A-Z][A-Z0-9.\-]{0,9}$/.test(s)))];
    if (!uniq.length) return {};
    const officialP = this.officialBars(uniq).catch(() => ({} as Record<string, AlpacaBar[]>));
    // Start the 52-week lookup now, in parallel. A single stock page waits briefly for it (so the first view
    // already shows the range); big batches (watchlists, feeds) never wait.
    const statsP = this.warmStats(uniq);
    // One retry: a single transient API error must not blank every price on the page.
    let snaps: Record<string, AlpacaSnapshot> | null = null;
    for (let attempt = 0; attempt < 2 && !snaps; attempt++) {
      try { snaps = await this.alpaca.snapshots(uniq); } catch (e) { if (attempt === 1) console.warn("[market] snapshots failed:", (e as Error).message); }
    }
    const official = await officialP;
    if (uniq.length <= 5 && uniq.some((s) => !this.stats.has(s))) await Promise.race([statsP, new Promise((r) => setTimeout(r, 2500))]);
    const out: Record<string, Quote> = {};
    if (snaps) for (const [sym, s] of Object.entries(snaps)) { const q = this.toQuote(sym, s); if (q) out[sym] = this.applyOfficial(q, official[sym]); }
    if (marketSession(this.now()).session === "regular" && uniq.length <= 3) await this.crossCheckLive(out);
    // Fall back to the last good quote (its asOf shows how old it is) rather than showing nothing.
    for (const sym of uniq) { if (out[sym]) this.lastGood.set(sym, out[sym]); else { const g = this.lastGood.get(sym); if (g) out[sym] = g; } }
    return out;
  }

  private lastGood = new Map<string, Quote>();
  /**
   * During the session the free IEX feed only sees trades on one venue, so its "last price" can lag the
   * consolidated tape for a few seconds (or minutes on thinly traded stocks). For the 1–3 symbols a user is
   * looking at, cross-check with Finnhub's real-time quote and keep whichever last trade is newer.
   * Skipped whenever Finnhub's free 60/min budget is busy, so fundamentals never starve.
   */
  private async crossCheckLive(out: Record<string, Quote>) {
    if (!this.finnhub) return;
    await Promise.all(Object.entries(out).map(async ([sym, q]) => {
      if (this.finnhub!.limiter.available < 5) return; // keep headroom for fundamentals
      const fq = await Promise.race([this.finnhub!.quote(sym).catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), 1500))]);
      if (!fq || !(fq.c > 0) || !fq.t) return;
      const fAt = fq.t * 1000;
      if (fAt <= Date.parse(q.asOf) + 2000) return; // IEX print is as fresh or fresher
      const ref = Number(q.prevClose); const price = fq.c;
      out[sym] = { ...q, price: String(price), asOf: new Date(fAt).toISOString(),
        change: String(+(price - ref).toFixed(4)), changePct: String(ref ? +(((price - ref) / ref) * 100).toFixed(4) : 0),
        high: q.high && price > Number(q.high) ? String(price) : q.high, low: q.low && price < Number(q.low) ? String(price) : q.low,
        sourceLabel: `Finnhub real-time last price (newer than IEX) · ${q.sourceLabel}` };
    }));
  }

  /** Official consolidated daily bars (all US exchanges), cached per symbol. */
  private officialCache = new Map<string, { at: number; bars: AlpacaBar[] }>();
  private async officialBars(symbols: string[]): Promise<Record<string, AlpacaBar[]>> {
    const ttl = marketSession(this.now()).session === "regular" ? 10 * 60_000 : 30 * 60_000;
    const stale = symbols.filter((s) => { const c = this.officialCache.get(s); return !c || Date.now() - c.at > ttl; });
    if (stale.length) {
      const fresh = await this.alpaca.dailyBarsMulti(stale);
      for (const s of stale) this.officialCache.set(s, { at: Date.now(), bars: (fresh[s] ?? []).sort((a, b) => a.t.localeCompare(b.t)) });
    }
    return Object.fromEntries(symbols.map((s) => [s, this.officialCache.get(s)?.bars ?? []]));
  }

  /**
   * Align quotes with official consolidated figures:
   *  • market closed → price, open/high/low/volume and change are the official close (exactly what
   *    Google/Yahoo show after hours);
   *  • market open → live IEX price, but the daily change is measured from the official previous close.
   */
  private applyOfficial(q: Quote, bars: AlpacaBar[] | undefined): Quote {
    if (!bars?.length) return q;
    const now = this.now();
    const s = marketSession(now);
    const { date: today, minutes } = nyParts(now);
    const dateOf = (b: AlpacaBar) => nyParts(new Date(b.t)).date;
    const last = bars[bars.length - 1];
    // Close time of the bar's own trading day (e.g. 1:00 PM ET on the day after Thanksgiving), not today's.
    const closeMin = marketSession(new Date(Date.parse(last.t) + 15 * 3600_000)).closesAt.startsWith("13") ? 13 * 60 : 16 * 60;
    // Right after the bell the consolidated daily bar isn't final yet (SIP data is 15 minutes delayed on free plans).
    const settled = !(dateOf(last) === today && minutes < closeMin + 20);
    const fmt = (n: number) => String(n);
    if (s.session !== "regular" && settled) {
      const prev = bars.length > 1 ? bars[bars.length - 2].c : last.o;
      return { ...q, source: "alpaca-sip", sourceLabel: "Official close · consolidated, all US exchanges (Alpaca SIP)", dataType: "official-close", asOf: new Date(Date.parse(last.t) + closeMin * 60_000).toISOString(), // bar timestamps are midnight ET
        price: fmt(last.c), prevClose: fmt(prev), open: fmt(last.o), high: fmt(last.h), low: fmt(last.l), volume: last.v,
        change: fmt(+(last.c - prev).toFixed(4)), changePct: fmt(prev ? +(((last.c - prev) / prev) * 100).toFixed(4) : 0) };
    }
    // Live session: official previous close is the last completed bar before today.
    const prevBar = [...bars].reverse().find((b) => dateOf(b) < today);
    if (!prevBar) return q;
    const price = Number(q.price);
    return { ...q, prevClose: fmt(prevBar.c), change: fmt(+(price - prevBar.c).toFixed(4)), changePct: fmt(+(((price - prevBar.c) / prevBar.c) * 100).toFixed(4)), sourceLabel: `${q.sourceLabel} · change vs official previous close` };
  }

  /** Single quotes are micro-batched into one snapshot request (keeps us well inside rate limits). */
  getQuote(symbol: string): Promise<Quote | null> {
    return new Promise((resolve) => {
      const list = this.pending.get(symbol) ?? []; list.push(resolve); this.pending.set(symbol, list);
      if (!this.batchTimer) this.batchTimer = setTimeout(() => this.flush(), 25);
    });
  }
  private async flush() {
    this.batchTimer = null;
    const waiting = new Map(this.pending); this.pending.clear();
    let res: Record<string, Quote> = {};
    try { res = await this.getQuotes([...waiting.keys()]); } catch { /* resolve null below */ }
    for (const [sym, cbs] of waiting) cbs.forEach((cb) => cb(res[sym] ?? null));
  }

  async getHistory(symbol: string, range: string): Promise<History | null> {
    const spec = range === "YTD" ? { tf: "1Day", days: Math.ceil((Date.now() - Date.UTC(new Date().getUTCFullYear(), 0, 1)) / 864e5) + 1 } : TF[range] ?? TF["6M"];
    const start = new Date(Date.now() - spec.days * 864e5);
    const raw = await this.alpaca.bars(symbol, spec.tf, start, undefined, spec.tf.endsWith("Min") ? 30_000 : 15 * 60_000);
    let bars: Bar[] = raw.map((b) => ({ time: Math.floor(Date.parse(b.t) / 1000), open: b.o, high: b.h, low: b.l, close: b.c, volume: b.v }));
    if (spec.intraday) {
      // Keep only regular-session bars of the most recent N trading dates.
      bars = bars.filter((b) => { const m = nyParts(new Date(b.time * 1000)).minutes; return m >= 570 && m < 960; });
      const dates = [...new Set(bars.map((b) => nyParts(new Date(b.time * 1000)).date))].slice(-spec.intraday);
      bars = bars.filter((b) => dates.includes(nyParts(new Date(b.time * 1000)).date));
    }
    if (!bars.length) return null;
    // Append the live price to daily charts so the last bar is current.
    if (spec.tf === "1Day") {
      const q = await this.getQuote(symbol).catch(() => null);
      const last = bars[bars.length - 1];
      if (q && Date.parse(q.asOf) / 1000 > last.time + 86400 && q.open) bars.push({ time: Math.floor(Date.parse(q.asOf.slice(0, 10)) / 1000), open: +q.open, high: +q.high, low: +q.low, close: +q.price, volume: q.volume });
      else if (q && Date.parse(q.asOf) / 1000 >= last.time) { last.close = +q.price; last.high = Math.max(last.high, +q.price); last.low = Math.min(last.low, +q.price); }
    }
    return { source: "alpaca", sourceLabel: `Alpaca · ${this.alpaca.histFeed.toUpperCase()} historical bars`, dataType: "historical", asOf: new Date().toISOString(), symbol, interval: spec.tf, bars };
  }

  async metrics(symbol: string) {
    if (!this.finnhub) return null;
    const m = (await this.finnhub.metrics(symbol)).metric ?? null;
    if (m) this.metricCache.set(symbol, m);
    return m;
  }
  /** Screener data from cache; missing entries are fetched in the background (Finnhub is rate limited). */
  private warming = new Set<string>();
  private profiles = new Map<string, any>();
  screenData(symbol: string): { metric: Record<string, any> | null; profile: any } {
    const metric = this.metricCache.get(symbol) ?? null; const profile = this.profiles.get(symbol) ?? null;
    if (this.finnhub && (!metric || !profile) && !this.warming.has(symbol)) {
      this.warming.add(symbol);
      Promise.all([this.metrics(symbol), this.finnhub.profile(symbol).then((p) => { this.profiles.set(symbol, p); if (p?.finnhubIndustry) this.onProfile?.(symbol, { sector: p.finnhubIndustry }); })]).catch(() => {}).finally(() => this.warming.delete(symbol));
    }
    return { metric, profile };
  }
  get warmingCount() { return this.warming.size; }
  /** Cached beta for analytics (never blocks). */
  beta(symbol: string): number | null { const b = this.metricCache.get(symbol)?.beta; return typeof b === "number" ? b : null; }

  async getFundamentals(symbol: string): Promise<Fundamentals | null> {
    if (!this.finnhub) return null;
    const [profile, m, earnings, rec, fin, q] = await Promise.all([
      this.finnhub.profile(symbol).catch(() => ({} as any)), this.metrics(symbol).catch(() => null), this.finnhub.earnings(symbol).catch(() => []),
      this.finnhub.recommendation(symbol).catch(() => []), this.finnhub.financialsReported(symbol).catch(() => ({ data: [] })), this.getQuote(symbol),
    ]);
    if (!profile?.name && !m) return null;
    this.onProfile?.(symbol, { sector: profile.finnhubIndustry, name: profile.name, exchange: profile.exchange });
    const num = (v: any) => (typeof v === "number" && isFinite(v) ? v : null);
    const s2 = (v: number | null, d = 2) => (v === null ? "" : v.toFixed(d));
    const shares = (num(profile.shareOutstanding) ?? 0) * 1e6;
    const price = q ? Number(q.price) : null;
    // For ADRs the provider's figures describe the home company (home currency, home share count), so market cap
    // is derived from the home figure converted to USD rather than US price × home shares.
    const listCur = (profile.currency ?? "USD").toUpperCase();
    const countryCur = COUNTRY_CURRENCY[String(profile.country ?? "").toUpperCase()];
    const repCur = REPORTING_CURRENCY[symbol] ?? reportingCurrency(fin.data ?? []) ?? (listCur !== "USD" && countryCur ? countryCur : listCur);
    const foreign = listCur !== "USD" || repCur !== "USD";
    let mcap: number | null;
    if (!foreign) mcap = price && shares ? price * shares : (num(profile.marketCapitalization) ?? 0) * 1e6;
    else {
      const rate = async (c: string) => (c === "USD" ? 1 : (await this.fxToUsd?.(c).catch(() => null)) ?? null);
      const [fxList, fxRep] = await Promise.all([rate(listCur), rate(repCur)]);
      const home = num(profile.marketCapitalization);
      const rev = num(m?.revenuePerShareTTM) !== null && shares ? num(m?.revenuePerShareTTM)! * shares : null;
      const pe = num(m?.peTTM) ?? num(m?.peBasicExclExtraTTM); const marg = num(m?.netProfitMarginTTM); const ps = num(m?.psTTM);
      const ref = !fxRep || rev === null ? null : pe && pe > 0 && marg && marg > 0 ? pe * rev * (marg / 100) * fxRep : ps && ps > 0 ? ps * rev * fxRep : null;
      mcap = pickForeignMarketCap(home === null ? null : home * 1e6, fxList, ref);
      // Cross-check against the verified ADR ratio (US price × home shares ÷ shares per ADR).
      const cl = findCrossListing(symbol);
      if (cl && cl.us === symbol && price && shares) { const viaAdr = (price * shares) / cl.ratio; if (mcap === null || Math.abs(mcap / viaAdr - 1) > 0.25) mcap = viaAdr; }
    }
    const revPerShare = num(m?.revenuePerShareTTM);
    const revenue = revPerShare !== null && shares ? revPerShare * shares : null;
    const margin = num(m?.netProfitMarginTTM);
    const st = normaliseStatements(fin.data ?? []);
    const latest = rec[0];
    let analyst: Fundamentals["analyst"] = null;
    if (latest) {
      const total = latest.strongBuy + latest.buy + latest.hold + latest.sell + latest.strongSell;
      if (total > 0) {
        const score = (5 * latest.strongBuy + 4 * latest.buy + 3 * latest.hold + 2 * latest.sell + latest.strongSell) / total;
        analyst = { rating: score >= 4.2 ? "Strong Buy" : score >= 3.5 ? "Buy" : score >= 2.5 ? "Hold" : score >= 1.8 ? "Sell" : "Strong Sell", period: latest.period, strongBuy: latest.strongBuy, buy: latest.buy, hold: latest.hold, sell: latest.sell, strongSell: latest.strongSell };
      }
    }
    const eps = num(m?.epsTTM) ?? num(m?.epsBasicExclExtraItemsTTM);
    // Ignore quarterly earnings older than three years.
    const cutoff = new Date(Date.now() - 3 * 365 * 86400_000).toISOString().slice(0, 10);
    const recentEarnings = earnings.filter((e) => (e.period ?? "") >= cutoff);
    // ADR quarterly EPS may be per US share while TTM EPS is per home share.
    const last4 = recentEarnings.slice(0, 4).map((e) => e.actual).filter((v): v is number => typeof v === "number");
    const earningsPerAds = foreign && eps && last4.length === 4 ? last4.reduce((a, b) => a + b, 0) / eps > 1.6 : false;
    return {
      source: "finnhub", sourceLabel: "Finnhub (company filings, consensus estimates)", dataType: "historical", asOf: new Date().toISOString(), symbol,
      marketCap: mcap === null ? "" : String(Math.round(mcap)), sharesOutstanding: Math.round(shares), currency: repCur, perHomeShare: foreign,
      peRatio: num(m?.peTTM) ?? num(m?.peBasicExclExtraTTM) ? s2(num(m?.peTTM) ?? num(m?.peBasicExclExtraTTM)) : null,
      eps: s2(eps), dividendYield: s2(num(m?.dividendYieldIndicatedAnnual) ?? 0), dividendPerShare: s2(num(m?.dividendPerShareAnnual) ?? 0, 4),
      beta: s2(num(m?.beta)), revenueTTM: revenue === null ? "" : String(Math.round(revenue)), netIncomeTTM: revenue !== null && margin !== null ? String(Math.round((revenue * margin) / 100)) : "",
      revenueGrowthYoY: s2(num(m?.revenueGrowthTTMYoy)), profitMargin: s2(margin),
      incomeStatement: st.income as any, balanceSheet: st.balance as any, cashFlow: st.cash as any,
      earningsPerAds, earnings: [...recentEarnings].reverse().map((e) => ({ quarter: `Q${e.quarter} ${e.year}`, reportDate: e.period, epsEstimate: e.estimate === null ? "" : String(e.estimate), epsActual: e.actual === null ? "" : String(e.actual), surprisePct: e.surprisePercent === null ? "" : e.surprisePercent.toFixed(2), revenue: "" })),
      analyst, logo: profile.logo || undefined, website: profile.weburl || undefined, industry: profile.finnhubIndustry,
      description: `${profile.name ?? symbol} (${symbol}) — ${profile.finnhubIndustry ?? "company"} listed on ${profile.exchange ?? "a US exchange"}${profile.country ? `, ${profile.country}` : ""}${profile.ipo ? `. IPO ${profile.ipo}` : ""}.`,
    };
  }

  async getNews(symbol?: string, limit = 20): Promise<NewsItem[]> {
    const items: NewsItem[] = [];
    try {
      for (const n of await this.alpaca.news(symbol ? [symbol] : undefined, limit))
        items.push({ source: "alpaca-news", sourceLabel: `${n.source === "benzinga" ? "Benzinga" : n.source} via Alpaca`, dataType: "realtime", asOf: n.updated_at, id: `a-${n.id}`, headline: n.headline, summary: n.summary, symbols: n.symbols ?? [], sentiment: "neutral", publishedAt: n.created_at, url: n.url, image: n.images?.find((i) => i.size === "thumb")?.url ?? n.images?.[0]?.url, publisher: n.author });
    } catch { /* fall back to Finnhub */ }
    if (items.length < limit && this.finnhub) {
      try {
        const f = symbol ? await this.finnhub.companyNews(symbol) : await this.finnhub.marketNews();
        for (const n of f.slice(0, limit - items.length))
          items.push({ source: "finnhub-news", sourceLabel: `${n.source} via Finnhub`, dataType: "realtime", asOf: new Date(n.datetime * 1000).toISOString(), id: `f-${n.id}`, headline: n.headline, summary: n.summary, symbols: n.related ? n.related.split(",").filter(Boolean) : symbol ? [symbol] : [], sentiment: "neutral", publishedAt: new Date(n.datetime * 1000).toISOString(), url: n.url, image: n.image || undefined, publisher: n.source });
      } catch { /* none */ }
    }
    return items.sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt)).slice(0, limit);
  }

  async movers() {
    const [mv, act] = await Promise.all([this.alpaca.movers(30).catch(() => null), this.alpaca.mostActive(20).catch(() => null)]);
    // Screener lists include penny stocks; keep listings priced >= $2 for a cleaner view.
    const clean = (xs: { symbol: string; percent_change: number; change: number; price: number }[] = []) => xs.filter((x) => x.price >= 2).slice(0, 10);
    return { gainers: clean(mv?.gainers), losers: clean(mv?.losers), mostActive: act?.most_actives?.slice(0, 10) ?? [], asOf: mv?.last_updated ?? act?.last_updated };
  }

  /** Shares available per engine tick for partial-fill modelling (≈ 1 minute of average consolidated volume). */
  liquidity(symbol: string) {
    const avg = this.metricCache.get(symbol)?.["10DayAverageTradingVolume"];
    if (typeof avg === "number" && avg > 0) return Math.max(100, Math.round((avg * 1e6) / 390));
    const iexDaily = this.volCache.get(symbol);
    // IEX handles roughly 2–3% of US volume; scale up conservatively when only IEX volume is known.
    if (iexDaily) return Math.max(100, Math.round((iexDaily * 25) / 390));
    return 2000;
  }
}
