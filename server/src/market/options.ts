import type { Quote } from "./types.js";
import type { AlpacaClient, AlpacaOptionSnapshot } from "./alpaca.js";
import { parseOcc, occSymbol } from "./instruments.js";
import { marketSession, nyParts, isTradingDate } from "./calendar.js";

/**
 * US equity options.
 *  • Real mode: Alpaca's free "indicative" options feed — chain snapshots with bid/ask, last trade,
 *    implied volatility and greeks. Indicative quotes are derived from the real market (not exact
 *    exchange quotes) and trades are 15 minutes delayed; full real-time OPRA data is a paid plan.
 *  • Simulated mode: contracts priced with Black–Scholes from the simulated underlying (labelled).
 * One contract = 100 shares; premiums are quoted per share, exactly like a real broker.
 */
export interface ChainSide { symbol: string; bid: number; ask: number; last: number | null; mid: number; iv: number | null; delta: number | null; gamma: number | null; theta: number | null; vega: number | null; volume: number; openInterest: number | null }
export interface OptionChain {
  underlying: string; underlyingPrice: number; expiration: string; expirations: string[]; daysToExpiry: number;
  rows: { strike: number; call: ChainSide | null; put: ChainSide | null }[];
  source: string; sourceLabel: string; dataType: Quote["dataType"]; asOf: string;
}

// ── Black–Scholes (used for the simulated chain and for greeks when a feed omits them) ──
const N = (x: number) => { // standard normal CDF (Abramowitz–Stegun 7.1.26, |error| < 7.5e-8)
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989422804014327 * Math.exp((-x * x) / 2);
  const p = d * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return x >= 0 ? 1 - p : p;
};
const npdf = (x: number) => 0.3989422804014327 * Math.exp((-x * x) / 2);
export function blackScholes(right: "call" | "put", S: number, K: number, T: number, sigma: number, r = 0.04) {
  if (T <= 0 || sigma <= 0) { const intrinsic = right === "call" ? Math.max(0, S - K) : Math.max(0, K - S); return { price: intrinsic, delta: right === "call" ? (S > K ? 1 : 0) : (S < K ? -1 : 0), gamma: 0, theta: 0, vega: 0 }; }
  const sq = Math.sqrt(T);
  const d1 = (Math.log(S / K) + (r + (sigma * sigma) / 2) * T) / (sigma * sq);
  const d2 = d1 - sigma * sq;
  const disc = Math.exp(-r * T);
  const price = right === "call" ? S * N(d1) - K * disc * N(d2) : K * disc * N(-d2) - S * N(-d1);
  const delta = right === "call" ? N(d1) : N(d1) - 1;
  const gamma = npdf(d1) / (S * sigma * sq);
  const thetaYr = -(S * npdf(d1) * sigma) / (2 * sq) + (right === "call" ? -r * K * disc * N(d2) : r * K * disc * N(-d2));
  return { price, delta, gamma, theta: thetaYr / 365, vega: (S * npdf(d1) * sq) / 100 };
}

/** Year fraction until 4:00 PM ET on the expiration date. */
export function yearsToExpiry(expiration: string, now: Date) {
  // 16:00 New York time is 20:00 UTC in summer (EDT) and 21:00 UTC in winter (EST).
  const edt = nyParts(new Date(`${expiration}T20:00:00Z`)).minutes === 16 * 60;
  const close = Date.parse(`${expiration}T${edt ? "20" : "21"}:00:00Z`);
  return Math.max(0, (close - now.getTime()) / (365 * 864e5));
}

const strikeStep = (p: number) => (p < 25 ? 0.5 : p < 100 ? 1 : p < 250 ? 2.5 : p < 1000 ? 5 : 10);
const round2 = (n: number) => Math.round(n * 100) / 100;

/** Weekly Fridays for 8 weeks + the monthly (3rd Friday) expirations for the next 6 months. */
export function simulatedExpirations(now: Date): string[] {
  const out = new Set<string>();
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  for (let i = 0; i < 200 && out.size < 14; i++) {
    const day = new Date(d.getTime() + i * 864e5);
    if (day.getUTCDay() !== 5) continue;
    const weekly = i <= 56; const third = day.getUTCDate() >= 15 && day.getUTCDate() <= 21;
    if (!weekly && !third) continue;
    // Exchange holiday on the Friday (e.g. Christmas) → contracts expire the previous trading day.
    let exp = day; while (!isTradingDate(exp.toISOString().slice(0, 10))) exp = new Date(exp.getTime() - 864e5);
    const iso = exp.toISOString().slice(0, 10);
    if (iso >= nyParts(now).date) out.add(iso);
  }
  return [...out].sort();
}

export class OptionsProvider {
  constructor(
    private alpaca: AlpacaClient | null,
    private underlyingQuote: (s: string) => Promise<Quote | null>,
    private simVol: (s: string) => number,
    private now: () => Date = () => new Date(),
  ) {}
  get isReal() { return !!this.alpaca; }

  async expirations(underlying: string): Promise<string[]> {
    if (!this.alpaca) return simulatedExpirations(this.now());
    // Equity options stop trading at 16:00 New York time on expiry day: after that, today's expiry is gone.
    const ny = nyParts(this.now());
    const today = ny.minutes >= 16 * 60 ? new Date(Date.parse(`${ny.date}T12:00:00Z`) + 864e5).toISOString().slice(0, 10) : ny.date;
    try {
      const cs = await this.alpaca.optionContracts(underlying);
      const ex = [...new Set(cs.map((c) => c.expiration_date))].filter((d) => d >= today).sort();
      if (ex.length) return ex;
    } catch { /* fall back to the chain itself */ }
    const snaps = await this.alpaca.optionChain(underlying, { expirationLte: new Date(this.now().getTime() + 60 * 864e5).toISOString().slice(0, 10) });
    return [...new Set(Object.keys(snaps).map((s) => parseOcc(s)?.expiration).filter((d): d is string => !!d && d >= today))].sort();
  }

  async chain(underlying: string, expiration?: string): Promise<OptionChain | null> {
    const uq = await this.underlyingQuote(underlying);
    if (!uq) return null;
    const S = Number(uq.price);
    const expirations = await this.expirations(underlying);
    if (!expirations.length) return null;
    const exp = expiration && expirations.includes(expiration) ? expiration : expirations[0];
    const T = yearsToExpiry(exp, this.now());
    const byStrike = new Map<number, { call: ChainSide | null; put: ChainSide | null }>();
    const put = (strike: number, right: "call" | "put", side: ChainSide) => { const row = byStrike.get(strike) ?? { call: null, put: null }; row[right] = side; byStrike.set(strike, row); };

    if (this.alpaca) {
      const snaps = await this.alpaca.optionChain(underlying, { expiration: exp });
      for (const [sym, s] of Object.entries(snaps)) { const p = parseOcc(sym); if (p) put(p.strike, p.right, this.side(sym, s, S, p.strike, p.right, T)); }
    } else {
      const sigma = this.simVol(underlying); const step = strikeStep(S); const atm = Math.round(S / step) * step;
      for (let i = -15; i <= 15; i++) {
        const K = round2(atm + i * step); if (K <= 0) continue;
        for (const right of ["call", "put"] as const) put(K, right, this.simSide(occSymbol(underlying, exp, right, K), right, S, K, T, sigma));
      }
    }
    const rows = [...byStrike.entries()].sort((a, b) => a[0] - b[0]).map(([strike, r]) => ({ strike, ...r }));
    return {
      underlying, underlyingPrice: S, expiration: exp, expirations, daysToExpiry: Math.max(0, Math.ceil(T * 365)), rows,
      source: this.alpaca ? "alpaca-options" : "simulated",
      sourceLabel: this.alpaca ? "Alpaca options · indicative feed (free plan: quotes indicative, trades 15 min delayed)" : "Simulated option chain · Black–Scholes on simulated prices",
      dataType: this.alpaca ? "delayed" : "simulated", asOf: new Date().toISOString(),
    };
  }

  private side(sym: string, s: AlpacaOptionSnapshot, S: number, K: number, right: "call" | "put", T: number): ChainSide {
    const bid = s.latestQuote?.bp ?? 0, ask = s.latestQuote?.ap ?? 0, last = s.latestTrade?.p ?? null;
    const mid = bid && ask ? round2((bid + ask) / 2) : last ?? 0;
    const g = s.greeks ?? null;
    return { symbol: sym, bid, ask, last, mid, iv: s.impliedVolatility ?? null, delta: g?.delta ?? null, gamma: g?.gamma ?? null, theta: g?.theta ?? null, vega: g?.vega ?? null, volume: s.dailyBar?.v ?? 0, openInterest: null };
    void S; void K; void right; void T;
  }
  private simSide(sym: string, right: "call" | "put", S: number, K: number, T: number, sigma: number): ChainSide {
    const bs = blackScholes(right, S, K, T, sigma);
    const mid = Math.max(0.01, round2(bs.price)); const half = Math.max(0.01, round2(mid * 0.02));
    return { symbol: sym, bid: round2(Math.max(0, mid - half)), ask: round2(mid + half), last: mid, mid, iv: sigma, delta: bs.delta, gamma: bs.gamma, theta: bs.theta, vega: bs.vega, volume: 0, openInterest: null };
  }

  /** Quotes for individual contracts (used by the trading engine and portfolio). */
  async quotes(symbols: string[]): Promise<Record<string, Quote>> {
    const out: Record<string, Quote> = {};
    const parsed = symbols.map((s) => [s, parseOcc(s)] as const).filter((x): x is readonly [string, NonNullable<ReturnType<typeof parseOcc>>] => !!x[1]);
    if (!parsed.length) return out;
    const open = marketSession(this.now()).session === "regular";
    const snaps = this.alpaca ? await this.alpaca.optionSnapshots(parsed.map((p) => p[0])) : {};
    for (const [sym, p] of parsed) {
      const uq = await this.underlyingQuote(p.underlying);
      const S = uq ? Number(uq.price) : NaN;
      const T = yearsToExpiry(p.expiration, this.now());
      let side: ChainSide | null = null; let prev: number | null = null; let asOf = new Date().toISOString();
      if (this.alpaca) {
        const s = snaps[sym]; if (!s) continue;
        side = this.side(sym, s, S, p.strike, p.right, T); prev = s.prevDailyBar?.c ?? null; asOf = s.latestQuote?.t ?? s.latestTrade?.t ?? asOf;
      } else if (isFinite(S)) side = this.simSide(sym, p.right, S, p.strike, T, this.simVol(p.underlying));
      if (!side) continue;
      const price = side.mid || side.last || 0;
      const bid = side.bid || price, ask = side.ask || price;
      const ref = prev ?? price;
      out[sym] = {
        source: this.alpaca ? "alpaca-options" : "simulated", sourceLabel: this.alpaca ? "Alpaca options · indicative (quotes indicative, trades 15 min delayed)" : "Simulated option (Black–Scholes)",
        dataType: this.alpaca ? "delayed" : "simulated", asOf, symbol: sym, price: String(price), prevClose: String(ref), open: "", high: "", low: "",
        change: String(round2(price - ref)), changePct: String(ref ? round2(((price - ref) / ref) * 100) : 0), volume: side.volume, avgVolume: 0,
        bid: String(bid), ask: String(ask), week52High: "", week52Low: "",
        assetClass: "option", currency: "USD", fxToUsd: "1", multiplier: 100, marketOpen: this.alpaca ? open : undefined, exchange: "US options (OPRA)",
        name: `${p.underlying} ${p.expiration} ${p.strike} ${p.right === "call" ? "Call" : "Put"}`,
        option: { underlying: p.underlying, expiration: p.expiration, right: p.right, strike: p.strike, iv: side.iv, greeks: side.delta === null ? null : { delta: side.delta, gamma: side.gamma ?? 0, theta: side.theta ?? 0, vega: side.vega ?? 0 } },
      };
    }
    return out;
  }
}
