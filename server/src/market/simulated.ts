import { UNIVERSE, findDef, type SecurityDef } from "./universe.js";
import type { Bar, Fundamentals, History, MarketDataProvider, NewsItem, Quote } from "./types.js";
import { gaussian, hashSeed, mulberry32 } from "../lib/rng.js";
import { marketSession, nyParts, previousTradingDate, tradingDates } from "./calendar.js";
import { config } from "../config.js";

/**
 * SimulatedProvider — synthetic, explicitly-labelled market data.
 * Daily history is a deterministic factor model (market factor × beta + idiosyncratic noise)
 * seeded per symbol/date, so it is reproducible. Intraday prices evolve live in memory.
 * Every payload is tagged dataType "simulated" and must be displayed as such.
 */
const START = "2021-01-04";
/** Series are rescaled so the close on this fixed date equals the anchor price — keeps history stable across restarts. */
const ANCHOR_DATE = "2026-01-02";
/** Correlation to the market factor for index-tracking instruments. */
const CORR: Record<string, number> = { "^GSPC": 0.99, SPY: 0.99, "^DJI": 0.95, "^IXIC": 0.93, QQQ: 0.93, "^RUT": 0.86, IWM: 0.86 };
const sysWeight = (def: SecurityDef, beta: number) => CORR[def.symbol] ?? Math.min(0.85, Math.abs(beta) * 0.6);
const MIN_PER_DAY = 390;
const ATTR = { source: "simulated", sourceLabel: "VirtuaQuest Simulation Engine (synthetic data — not real market prices)", dataType: "simulated" as const };

interface Live { date: string; prevClose: number; open: number; high: number; low: number; price: number; volume: number; minute: number; minuteBars: Bar[]; lastSize?: number }

const round = (n: number, d = 4) => Math.round(n * 10 ** d) / 10 ** d;
const f = (n: number, d = 2) => n.toFixed(d);

export class SimulatedProvider implements MarketDataProvider {
  id = "simulated";
  label = ATTR.sourceLabel;
  private daily = new Map<string, Bar[]>();
  private dailyDates: string[] = [];
  private live = new Map<string, Live>();
  private liveDate = "";
  private marketShockRand = mulberry32(hashSeed("market-live"));
  /** External shocks (e.g. classroom scenario) as a per-tick drift multiplier, decays over time. */
  private shock = 0;

  constructor(private now: () => Date = () => new Date()) {
    this.ensureDay();
  }

  private dateRand(key: string) { return mulberry32(hashSeed(key)); }

  private ensureDay() {
    const { date } = nyParts(this.now());
    if (date === this.liveDate) return;
    // Day rolled: freeze the previous live bars into the daily cache so history stays consistent.
    if (this.liveDate) {
      for (const [sym, l] of this.live) {
        const bars = this.daily.get(sym);
        if (bars) bars.push({ time: toTime(l.date), open: l.open, high: l.high, low: l.low, close: l.price, volume: l.volume });
      }
    }
    this.liveDate = date;
    const histEnd = previousTradingDate(date);
    const n = countTradingDays(START, histEnd);
    this.dailyDates = tradingDates(n, histEnd);
    if (!this.daily.size || !this.live.size) {
      this.daily.clear();
      const market = this.dailyDates.map((d) => gaussian(this.dateRand("MKT" + d)));
      for (const def of UNIVERSE) this.daily.set(def.symbol, genDaily(def, this.dailyDates, market));
    }
    this.live.clear();
    for (const def of UNIVERSE) this.initLive(def);
  }

  private initLive(def: SecurityDef) {
    const bars = this.daily.get(def.symbol)!;
    const prevClose = bars[bars.length - 1].close;
    const r = this.dateRand(def.symbol + this.liveDate + "open");
    const open = round(prevClose * Math.exp(gaussian(r) * def.sim.vol * 0.004));
    const l: Live = { date: this.liveDate, prevClose, open, high: open, low: open, price: open, volume: 0, minute: 0, minuteBars: [] };
    this.live.set(def.symbol, l);
    // Backfill today's path up to the current minute of the session so charts are populated.
    const { minutes } = nyParts(this.now());
    const elapsed = Math.max(30, Math.min(MIN_PER_DAY, minutes - 570));
    const rr = this.dateRand(def.symbol + this.liveDate + "path");
    const mr = this.dateRand("MKT" + this.liveDate + "path");
    for (let i = 0; i < elapsed; i++) this.step(def, l, gaussian(mr), gaussian(rr), rr());
  }

  private step(def: SecurityDef, l: Live, mShock: number, iShock: number, u: number) {
    const sigma = def.sim.vol / Math.sqrt(252 * MIN_PER_DAY);
    const beta = def.assetType === "index" && def.symbol === "^VIX" ? -4 : def.sim.beta;
    const sysW = sysWeight(def, beta);
    const z = Math.sign(beta) * sysW * mShock + Math.sqrt(1 - sysW * sysW) * iShock;
    // Gentle mean reversion toward the open keeps intraday moves within plausible bands.
    const pull = -0.002 * Math.log(l.price / l.open);
    const ret = pull + sigma * z + this.shock * beta * 0.0005;
    l.price = round(Math.max(0.01, l.price * Math.exp(ret)));
    l.high = Math.max(l.high, l.price);
    l.low = Math.min(l.low, l.price);
    const v = def.assetType === "index" ? 0 : Math.round((avgVolume(def) / MIN_PER_DAY) * (0.4 + 1.2 * u));
    l.volume += v;
    if (v > 0) l.lastSize = Math.max(100, Math.round(v / 50 / 100) * 100); // a simulated print size
    const t = toTime(l.date) + 13.5 * 3600 + l.minute * 60; // 09:30 ET ≈ 13:30/14:30 UTC (approximate for charting)
    const last = l.minuteBars[l.minuteBars.length - 1];
    if (last && last.time === t) { last.close = l.price; last.high = Math.max(last.high, l.price); last.low = Math.min(last.low, l.price); last.volume += v; }
    else l.minuteBars.push({ time: t, open: l.price, high: l.price, low: l.price, close: l.price, volume: v });
    l.minute = Math.min(l.minute + 1, MIN_PER_DAY * 4);
  }

  /** Apply an exogenous scenario shock (positive = risk-on). Used by classroom scenarios. */
  applyShock(s: number) { this.shock += s; }

  tick() {
    if (config.enforceMarketHours === true && marketSession(this.now()).session !== "regular") return;
    this.ensureDay();
    const m = gaussian(this.marketShockRand);
    for (const def of UNIVERSE) {
      const l = this.live.get(def.symbol)!;
      this.step(def, l, m, gaussian(this.marketShockRand), this.marketShockRand());
    }
    this.shock *= 0.97;
  }

  /** Per-tick liquidity available for simulated fills (shares). */
  liquidity(symbol: string) { const d = findDef(symbol); return d ? Math.max(100, Math.round(avgVolume(d) / MIN_PER_DAY)) : 0; }

  async getQuote(symbol: string): Promise<Quote | null> {
    this.ensureDay();
    const def = findDef(symbol); const l = this.live.get(symbol);
    if (!def || !l) return null;
    const bars = this.daily.get(symbol)!;
    const yr = bars.slice(-251).concat([{ time: 0, open: l.open, high: l.high, low: l.low, close: l.price, volume: 0 }]);
    const spread = Math.max(0.01, l.price * (def.assetType === "index" ? 0 : 0.0002));
    const ch = l.price - l.prevClose;
    return {
      ...ATTR, asOf: this.now().toISOString(), symbol,
      price: f(l.price, 4), prevClose: f(l.prevClose, 4), open: f(l.open, 4), high: f(l.high, 4), low: f(l.low, 4),
      change: f(ch, 4), changePct: f((ch / l.prevClose) * 100, 4),
      volume: l.volume, avgVolume: avgVolume(def),
      bid: f(l.price - spread / 2, 4), ask: f(l.price + spread / 2, 4),
      week52High: f(Math.max(...yr.map((b) => b.high)), 4), week52Low: f(Math.min(...yr.map((b) => b.low)), 4), lastSize: l.lastSize,
    };
  }

  async getHistory(symbol: string, range: string): Promise<History | null> {
    this.ensureDay();
    const def = findDef(symbol); const l = this.live.get(symbol);
    if (!def || !l) return null;
    const daily = this.daily.get(symbol)!;
    const today: Bar = { time: toTime(l.date), open: l.open, high: l.high, low: l.low, close: l.price, volume: l.volume };
    let bars: Bar[]; let interval = "1d";
    switch (range) {
      case "1D": bars = aggregate(l.minuteBars, 5 * 60); interval = "5m"; break;
      case "5D": {
        interval = "15m";
        const past = daily.slice(-4).flatMap((b) => intradayBridge(def, b, 15));
        bars = past.concat(aggregate(l.minuteBars, 15 * 60));
        break;
      }
      default: {
        const n = ({ "1M": 21, "3M": 63, "6M": 126, "1Y": 252, "2Y": 504, "5Y": 1260 } as Record<string, number>)[range];
        let src = daily.concat([today]);
        if (range === "YTD") { const y = Date.UTC(new Date().getUTCFullYear(), 0, 1) / 1000; src = src.filter((b) => b.time >= y); }
        else if (range === "MAX") { /* all */ }
        else src = src.slice(-(n ?? 252));
        bars = range === "5Y" || range === "MAX" ? weekly(src) : src;
        if (range === "5Y" || range === "MAX") interval = "1wk";
      }
    }
    return { ...ATTR, asOf: this.now().toISOString(), symbol, interval, bars };
  }

  async getFundamentals(symbol: string): Promise<Fundamentals | null> {
    const def = findDef(symbol);
    const q = await this.getQuote(symbol);
    if (!def || !q || def.assetType === "index") return null;
    const r = this.dateRand(symbol + "fund");
    const price = Number(q.price);
    const shares = def.sim.sharesM * 1e6;
    const mcap = price * shares;
    const isEtf = def.assetType === "etf";
    // Revenue anchored to a plausible price/sales multiple for the sector.
    const ps = isEtf ? 0 : Math.max(0.6, (def.sim.margin * 25 * (1 + def.sim.growth * 3)) * (0.8 + 0.4 * r()));
    const revTTM = isEtf ? 0 : mcap / ps;
    const years = [3, 2, 1, 0].map((k) => new Date().getUTCFullYear() - 1 - k);
    const income = years.map((y, i) => {
      const rev = revTTM / Math.pow(1 + def.sim.growth, 3 - i) * (0.97 + 0.06 * r());
      const gm = Math.min(0.85, def.sim.margin + 0.25);
      const ni = rev * def.sim.margin * (0.9 + 0.2 * r());
      return { period: `FY${y}`, revenue: Math.round(rev), costOfRevenue: Math.round(rev * (1 - gm)), grossProfit: Math.round(rev * gm), operatingIncome: Math.round(rev * (def.sim.margin * 1.25)), netIncome: Math.round(ni), eps: round(ni / shares, 2) };
    });
    const balance = years.map((y, i) => {
      const assets = revTTM * (1.1 + 0.4 * r()) * (0.85 + 0.05 * i);
      const liab = assets * (0.45 + 0.25 * r());
      return { period: `FY${y}`, totalAssets: Math.round(assets), totalLiabilities: Math.round(liab), shareholdersEquity: Math.round(assets - liab), cash: Math.round(assets * 0.12), totalDebt: Math.round(liab * 0.45) };
    });
    const cash = income.map((row) => ({ period: row.period, operatingCashFlow: Math.round(Number(row.netIncome) * 1.25), capitalExpenditure: Math.round(-Number(row.revenue) * 0.06), freeCashFlow: Math.round(Number(row.netIncome) * 1.25 - Number(row.revenue) * 0.06), dividendsPaid: Math.round(-mcap * def.sim.divYield * (0.9 + 0.05 * r())) }));
    const ni = Number(income[3].netIncome);
    const eps = ni / shares;
    const earnings = Array.from({ length: 8 }, (_, k) => {
      const qd = new Date(); qd.setUTCMonth(qd.getUTCMonth() - 3 * (8 - k));
      const qn = Math.floor(qd.getUTCMonth() / 3) + 1;
      const est = (eps / 4) * (0.92 + 0.02 * k);
      const act = est * (1 + (r() - 0.4) * 0.15);
      return { quarter: `Q${qn} ${qd.getUTCFullYear()}`, reportDate: qd.toISOString().slice(0, 10), epsEstimate: f(est), epsActual: f(act), surprisePct: f(((act - est) / Math.abs(est || 1)) * 100), revenue: String(Math.round(revTTM / 4 * (0.95 + 0.1 * r()))) };
    });
    return {
      ...ATTR, asOf: q.asOf, symbol,
      marketCap: String(Math.round(mcap)), sharesOutstanding: shares,
      peRatio: isEtf || eps <= 0 ? null : f(price / eps), eps: f(eps), dividendYield: f(def.sim.divYield * 100, 2), dividendPerShare: f(price * def.sim.divYield, 4),
      beta: f(def.sim.beta), revenueTTM: String(Math.round(revTTM)), netIncomeTTM: String(Math.round(ni)),
      revenueGrowthYoY: f(def.sim.growth * 100, 2), profitMargin: f(def.sim.margin * 100, 2),
      incomeStatement: isEtf ? [] : income, balanceSheet: isEtf ? [] : balance, cashFlow: isEtf ? [] : cash, earnings: isEtf ? [] : earnings,
      analyst: null, // Analyst estimates require a licensed data source; never synthesized.
      description: `${def.name} (${def.symbol}) — ${def.industry ?? def.assetType} company in the ${def.sector ?? "broad"} sector, listed on ${def.exchange}. Financial figures shown here are generated by the simulation engine for educational use and are not the company's reported financials.`,
    };
  }

  async getNews(symbol?: string, limit = 20): Promise<NewsItem[]> {
    const syms = symbol ? [symbol] : UNIVERSE.filter((u) => u.assetType === "equity").map((u) => u.symbol);
    const out: NewsItem[] = [];
    for (const s of syms) {
      const q = await this.getQuote(s); const def = findDef(s);
      if (!q || !def) continue;
      const pct = Number(q.changePct);
      if (!symbol && Math.abs(pct) < 1.2) continue;
      const pos = pct >= 0;
      const tmpl = pos ? [`${def.name} shares climb ${pct.toFixed(1)}% in simulated session`, `${s} extends gains as ${def.sector} names rally (simulated)`] : [`${def.name} slides ${Math.abs(pct).toFixed(1)}% in simulated trading`, `${s} under pressure as ${def.sector} sector weakens (simulated)`];
      out.push({ ...ATTR, asOf: q.asOf, id: `sim-${s}-${this.liveDate}`, headline: tmpl[hashSeed(s) % 2], summary: `Auto-generated market-move summary from the simulation engine. ${s} last at ${Number(q.price).toFixed(2)}, ${pos ? "up" : "down"} ${Math.abs(pct).toFixed(2)}% vs prior close. Volume ${q.volume.toLocaleString()} vs ${q.avgVolume.toLocaleString()} average.`, symbols: [s], sentiment: Math.abs(pct) < 0.3 ? "neutral" : pos ? "positive" : "negative", publishedAt: q.asOf });
    }
    return out.sort((a, b) => Math.abs(Number(b.summary.match(/(up|down) ([\d.]+)/)?.[2] ?? 0)) - Math.abs(Number(a.summary.match(/(up|down) ([\d.]+)/)?.[2] ?? 0))).slice(0, limit);
  }
}

function avgVolume(def: SecurityDef) { return def.assetType === "index" ? 0 : Math.round(def.sim.sharesM * 1e6 * (def.assetType === "etf" ? 0.08 : 0.005)); }
const toTime = (date: string) => Math.floor(Date.parse(date + "T00:00:00Z") / 1000);
function countTradingDays(start: string, end: string) {
  let n = 0; const d = new Date(start + "T12:00:00Z"); const e = new Date(end + "T12:00:00Z");
  for (; d <= e; d.setUTCDate(d.getUTCDate() + 1)) { const wd = d.getUTCDay(); if (wd !== 0 && wd !== 6) n++; }
  return Math.max(10, n - Math.floor(n / 26)); // approximate holiday adjustment; tradingDates() does the exact walk
}

function genDaily(def: SecurityDef, dates: string[], market: number[]): Bar[] {
  const sd = def.sim.vol / Math.sqrt(252);
  const mu = def.sim.drift / 252 - (sd * sd) / 2;
  // Start such that the series ends near the anchor price, using a fixed seed so it's stable.
  let price = def.sim.basePrice * Math.exp(-def.sim.drift * (dates.length / 252)) * 0.9;
  const out: Bar[] = [];
  const beta = def.symbol === "^VIX" ? -4 : def.sim.beta;
  const sysW = sysWeight(def, beta);
  dates.forEach((d, i) => {
    const r = mulberry32(hashSeed(def.symbol + d));
    const z = Math.sign(beta) * sysW * market[i] + Math.sqrt(1 - sysW * sysW) * gaussian(r);
    const open = price * Math.exp(gaussian(r) * sd * 0.2);
    let close = Math.max(0.5, price * Math.exp(mu + sd * z));
    if (def.symbol === "^VIX") close = Math.min(80, Math.max(9, close * Math.exp(-0.03 * Math.log(close / 17))));
    const hi = Math.max(open, close) * (1 + Math.abs(gaussian(r)) * sd * 0.4);
    const lo = Math.min(open, close) * (1 - Math.abs(gaussian(r)) * sd * 0.4);
    const vol = avgVolume(def) * (0.6 + 0.8 * r() + Math.abs(z) * 0.3);
    out.push({ time: toTime(d), open: round(open), high: round(hi), low: round(lo), close: round(close), volume: Math.round(vol) });
    price = close;
  });
  const ai = dates.indexOf(ANCHOR_DATE);
  const k = def.sim.basePrice / out[ai >= 0 ? ai : out.length - 1].close;
  return out.map((b) => ({ ...b, open: round(b.open * k), high: round(b.high * k), low: round(b.low * k), close: round(b.close * k) }));
}

function intradayBridge(def: SecurityDef, day: Bar, mins: number): Bar[] {
  const n = MIN_PER_DAY / mins; const r = mulberry32(hashSeed(def.symbol + day.time + "intra"));
  const out: Bar[] = []; let p = day.open;
  for (let i = 0; i < n; i++) {
    const target = day.open + ((day.close - day.open) * (i + 1)) / n;
    const next = Math.min(day.high, Math.max(day.low, target + gaussian(r) * (day.high - day.low) * 0.12));
    const t = day.time + 13.5 * 3600 + i * mins * 60;
    out.push({ time: t, open: round(p), high: round(Math.max(p, next)), low: round(Math.min(p, next)), close: round(next), volume: Math.round(day.volume / n) });
    p = next;
  }
  return out;
}

function aggregate(bars: Bar[], secs: number): Bar[] {
  const out: Bar[] = [];
  for (const b of bars) {
    const t = b.time - (b.time % secs);
    const last = out[out.length - 1];
    if (last && last.time === t) { last.high = Math.max(last.high, b.high); last.low = Math.min(last.low, b.low); last.close = b.close; last.volume += b.volume; }
    else out.push({ ...b, time: t });
  }
  return out;
}
function weekly(bars: Bar[]): Bar[] {
  const out: Bar[] = [];
  for (const b of bars) {
    const monday = b.time - ((new Date(b.time * 1000).getUTCDay() + 6) % 7) * 86400;
    const last = out[out.length - 1];
    if (last && last.time === monday) { last.high = Math.max(last.high, b.high); last.low = Math.min(last.low, b.low); last.close = b.close; last.volume += b.volume; }
    else out.push({ ...b, time: monday });
  }
  return out;
}
