import type { DB } from "../db/db.js";
import { all, get, run, tx } from "../db/db.js";
import { UNIVERSE, findDef } from "./universe.js";
import { SimulatedProvider } from "./simulated.js";
import { RealProvider } from "./real.js";
import { AlpacaClient, AlpacaCryptoClient } from "./alpaca.js";
import { YahooClient } from "./yahoo.js";
import { GlobalProvider, CryptoProvider, FxRates } from "./multi.js";
import { OptionsProvider } from "./options.js";
import { classify, parseOcc, exchangeOf, CRYPTO, WORLD, FX, findCrossListing } from "./instruments.js";
import { FinnhubClient } from "./finnhub.js";
import type { MarketDataProvider, Quote, History } from "./types.js";
import { marketSession, nyParts } from "./calendar.js";
import { featured } from "./featured.js";
import { config } from "../config.js";

/**
 * MarketService selects ONE data mode for the whole deployment:
 *   • "real"      — Alpaca (+ Finnhub) live data; every US-listed stock/ETF is tradable with virtual money.
 *   • "simulated" — the labelled synthetic engine (no API keys configured).
 * Modes are never mixed, so a simulated price can never appear next to a real ticker as if it were real.
 */
export class MarketService {
  readonly sim: SimulatedProvider;
  readonly real: RealProvider | null;
  readonly provider: MarketDataProvider;
  readonly mode: "real" | "simulated";
  /** World stocks, index levels, FX (Yahoo) — real mode only. */
  readonly global: GlobalProvider | null;
  /** Real-time crypto (Alpaca) — real mode only; simulated mode uses the simulator's crypto. */
  readonly crypto: CryptoProvider | null;
  readonly options: OptionsProvider;
  private lastPx = new Map<string, number>();

  constructor(private db: DB, opts: { sim?: SimulatedProvider; real?: RealProvider | null; global?: GlobalProvider | null; crypto?: CryptoProvider | null } = {}) {
    this.sim = opts.sim ?? new SimulatedProvider();
    const alpaca = config.alpacaKeyId && config.alpacaSecret ? new AlpacaClient(config.alpacaKeyId, config.alpacaSecret, { feed: config.alpacaFeed, histFeed: config.alpacaHistFeed }) : null;
    const finnhub = config.finnhubKey ? new FinnhubClient(config.finnhubKey) : null;
    this.real = opts.real !== undefined ? opts.real : alpaca ? new RealProvider(alpaca, finnhub, (s, p) => this.enrich(s, p)) : null;
    this.mode = this.real ? "real" : "simulated";
    this.provider = this.real ?? this.sim;
    const y = this.real && config.yahooEnabled ? new YahooClient() : null;
    this.global = opts.global !== undefined ? opts.global : y ? new GlobalProvider(y, new FxRates(y)) : null;
    this.crypto = opts.crypto !== undefined ? opts.crypto : this.real && config.cryptoEnabled ? new CryptoProvider(new AlpacaCryptoClient(config.alpacaKeyId, config.alpacaSecret)) : null;
    if (this.real && this.global) { const g = this.global; this.real.fxToUsd = async (c) => (await g.fx.toUsd([c]))[c] ?? null; }
    this.options = new OptionsProvider(this.real ? this.real.alpaca : null, (s) => this.quote(s), (s) => findDef(s)?.sim.vol ?? 0.3);
    this.syncFeatured();
  }

  get isReal() { return this.mode === "real"; }
  featured() { return featured(this.isReal); }
  benchmark() { return this.featured().benchmarks[0].symbol; }

  /** Ensure featured/simulated instruments exist in the security master. */
  syncFeatured() {
    if (!this.isReal) {
      for (const s of UNIVERSE) run(this.db, `INSERT INTO securities(symbol,name,exchange,asset_type,sector,industry,country,currency,tradable) VALUES (?,?,?,?,?,?,?,?,?)
        ON CONFLICT(symbol) DO UPDATE SET name=excluded.name, exchange=excluded.exchange, sector=excluded.sector, industry=excluded.industry, tradable=excluded.tradable`,
        s.symbol, s.name, s.exchange, s.assetType, s.sector ?? null, s.industry ?? null, s.country ?? "US", s.currency ?? "USD", s.assetType === "index" ? 0 : 1);
      return;
    }
    // Real mode: simulated index pseudo-symbols must not be tradable or listed.
    run(this.db, "UPDATE securities SET tradable = 0 WHERE symbol LIKE '^%'");
    for (const s of UNIVERSE.filter((u) => u.assetType !== "index")) run(this.db, `INSERT INTO securities(symbol,name,exchange,asset_type,sector,industry,country,currency,tradable) VALUES (?,?,?,?,?,?,?,?,1) ON CONFLICT(symbol) DO NOTHING`,
      s.symbol, s.name, s.exchange, s.assetType, s.sector ?? null, s.industry ?? null, s.country ?? "US", s.currency ?? "USD");
  }

  /** Real mode: load every active US equity/ETF from Alpaca's asset master (≈11k symbols). */
  async syncAssets() {
    if (!this.real) return 0;
    const assets = await this.real.alpaca.assets();
    const isEtf = (name: string) => /\bETF\b|\bETN\b|iShares|SPDR|Vanguard .*(Index|Fund)|Invesco QQQ|ProShares|Direxion|Select Sector/i.test(name);
    tx(this.db, () => {
      for (const a of assets) {
        if (!/^[A-Z][A-Z0-9.\-]{0,9}$/.test(a.symbol)) continue;
        run(this.db, `INSERT INTO securities(symbol,name,exchange,asset_type,country,currency,tradable) VALUES (?,?,?,?,?,?,?)
          ON CONFLICT(symbol) DO UPDATE SET name=excluded.name, exchange=excluded.exchange, tradable=excluded.tradable`,
          a.symbol, a.name || a.symbol, a.exchange, isEtf(a.name) ? "etf" : "equity", "US", "USD", a.tradable ? 1 : 0);
      }
    });
    return assets.length;
  }

  /** Learn sector/name from the first fundamentals lookup. */
  private enrich(symbol: string, p: { sector?: string; name?: string; exchange?: string }) {
    if (p.sector) run(this.db, "UPDATE securities SET sector = COALESCE(sector, ?), industry = COALESCE(industry, ?) WHERE symbol = ?", p.sector, p.sector, symbol);
  }

  /** Instruments shown in market lists (not the full 11k master). */
  securities() {
    const syms = this.featured().watch;
    const extra = this.isReal ? [...this.featured().indices, ...this.featured().international, ...this.featured().sectors].map((x) => x.symbol) : [];
    const want = [...new Set([...syms, ...extra])];
    return all(this.db, `SELECT * FROM securities WHERE symbol IN (${want.map(() => "?").join(",")}) ORDER BY symbol`, ...want);
  }
  search(q: string, limit = 15) {
    const up = q.toUpperCase();
    return all(this.db, `SELECT * FROM securities WHERE tradable = 1 OR symbol LIKE '^%' ${this.isReal ? "AND symbol NOT LIKE '^%'" : ""}
      ORDER BY CASE WHEN symbol = ? THEN 0 WHEN symbol LIKE ? THEN 1 WHEN name LIKE ? THEN 2 ELSE 3 END, LENGTH(symbol) LIMIT 400`, up, `${up}%`, `${q}%`)
      .filter((s: any) => s.symbol.startsWith(up) || s.name.toLowerCase().includes(q.toLowerCase())).slice(0, limit);
  }
  security(symbol: string) {
    const s = get(this.db, "SELECT * FROM securities WHERE symbol = ?", symbol);
    if (s && this.isReal && symbol.startsWith("^")) return undefined;
    return s;
  }

  /**
   * Route each symbol to the source for its asset class (see instruments.ts):
   * US stocks → Alpaca/simulator · world stocks, indices, FX → Yahoo · crypto → Alpaca crypto · options → OptionsProvider.
   * In simulated mode only the simulator (and simulated options) are used — modes are never mixed.
   */
  private route(symbol: string): "us" | "global" | "crypto" | "option" | "none" {
    const c = classify(symbol);
    if (c === "option") return "option";
    if (c === "crypto") return this.crypto ? "crypto" : this.isReal ? "none" : "us";
    if (c === "global_equity" || c === "fx") return this.global ? "global" : "none";
    if (c === "index") return this.global ? "global" : this.isReal ? "none" : "us";
    return "us";
  }
  async quote(symbol: string): Promise<Quote | null> { return (await this.quotes([symbol]))[symbol] ?? null; }
  async quotes(symbols: string[]): Promise<Record<string, Quote>> {
    const groups: Record<string, string[]> = {};
    for (const s of [...new Set(symbols)]) (groups[this.route(s)] ??= []).push(s);
    const safe = (p: Promise<Record<string, Quote>>) => p.catch((e) => { console.warn("[market] quotes failed:", (e as Error).message); return {} as Record<string, Quote>; });
    const parts = await Promise.all([
      // US quotes carry no session flag of their own: stamp the NYSE session so screens can say "closed" up-front.
      groups.us ? safe(this.usQuotes(groups.us)).then((r) => { const s = this.session(); return Object.fromEntries(Object.entries(r).map(([k, q]) => [k, q.marketOpen === undefined ? { ...q, marketOpen: s.tradingOpen, exchange: q.exchange ?? "US market (NYSE/Nasdaq)" } : q])); }) : {},
      groups.global && this.global ? safe(this.global.quotes(groups.global)) : {},
      groups.crypto && this.crypto ? safe(this.crypto.quotes(groups.crypto)) : {},
      groups.option ? safe(this.options.quotes(groups.option)) : {},
    ]);
    const out: Record<string, Quote> = Object.assign({}, ...parts);
    for (const [s, q] of Object.entries(out)) this.lastPx.set(s, Number(q.price));
    return out;
  }
  private async usQuotes(symbols: string[]): Promise<Record<string, Quote>> {
    if (symbols.length === 1) { const q = await this.provider.getQuote(symbols[0]).catch(() => null); return q ? { [symbols[0]]: q } : {}; }
    if (this.provider.getQuotes) return this.provider.getQuotes(symbols).catch(() => ({}));
    const out: Record<string, Quote> = {};
    await Promise.all(symbols.map(async (s) => { const q = await this.provider.getQuote(s).catch(() => null); if (q) out[s] = q; }));
    return out;
  }
  async history(symbol: string, range: string): Promise<History | null> {
    const r = this.route(symbol);
    try {
      if (r === "global") return await this.global!.history(symbol, range);
      if (r === "crypto") return await this.crypto!.history(symbol, range);
      if (r === "us") return await this.provider.getHistory(symbol, range);
    } catch (e) { console.warn(`[market] history ${symbol} ${range} failed:`, (e as Error).message); }
    return null;
  }

  /**
   * Make sure a symbol exists in the security master before it is traded or watched. World stocks, crypto
   * and option contracts are registered on first use (their identity comes from the live quote / OCC symbol).
   */
  async prepare(symbol: string): Promise<void> {
    if (get(this.db, "SELECT 1 FROM securities WHERE symbol = ?", symbol)) return;
    const c = classify(symbol);
    const ins = (name: string, exchange: string, assetType: string, country: string, currency: string, tradable: number, sector: string | null = null) =>
      run(this.db, "INSERT INTO securities(symbol,name,exchange,asset_type,sector,country,currency,tradable) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(symbol) DO NOTHING", symbol, name, exchange, assetType, sector, country, currency, tradable);
    if (c === "option") {
      const p = parseOcc(symbol); if (!p) return;
      if (!(await this.quote(symbol))) return; // only real, quotable contracts
      ins(`${p.underlying} ${p.expiration} $${p.strike} ${p.right === "call" ? "Call" : "Put"}`, "OPRA", "option", "US", "USD", 1, "Options");
    } else if (c === "crypto") {
      const known = CRYPTO.find((x) => x.symbol === symbol); if (!known || !this.crypto) return;
      ins(known.name, "CRYPTO", "crypto", "GLOBAL", "USD", 1, "Crypto");
    } else if (c === "global_equity" || c === "index") {
      if (!this.global) return;
      const q = await this.quote(symbol); if (!q) return;
      ins(q.name ?? symbol, q.exchange ?? exchangeOf(symbol)?.market ?? "", c === "index" ? "index" : "equity", exchangeOf(symbol)?.country ?? "", q.currency ?? "USD", c === "index" ? 0 : 1);
    }
  }

  /**
   * The same company's other listing (US ADR ↔ home exchange) with a like-for-like comparison in USD:
   * homeInUsd = home price × FX × ratio; premium = US price ÷ homeInUsd − 1. If the premium is implausible
   * (beyond ±12%, e.g. the ADR ratio changed), only the link is returned — never misleading maths.
   */
  async crossListing(symbol: string) {
    const c = findCrossListing(symbol);
    if (!c || !this.global) return null;
    const homeSym = symbol.endsWith(".BO") ? c.home.replace(/\.NS$/, ".BO") : c.home;
    const q = await this.quotes([c.us, homeSym]);
    const us = q[c.us], home = q[homeSym];
    const brief = (x: Quote | undefined, sym: string) => x ? { symbol: sym, price: x.price, currency: x.currency ?? "USD", changePct: x.changePct, exchange: x.exchange ?? (sym === c.us ? "US (NYSE/Nasdaq)" : ""), dataType: x.dataType, asOf: x.asOf } : { symbol: sym, price: null };
    let parity: null | { homeInUsd: number; premiumPct: number; fx: number } = null;
    if (us && home && home.fxToUsd) {
      const homeInUsd = Number(home.price) * Number(home.fxToUsd) * c.ratio;
      const premiumPct = (Number(us.price) / homeInUsd - 1) * 100;
      if (Math.abs(premiumPct) <= 12) parity = { homeInUsd: +homeInUsd.toFixed(4), premiumPct: +premiumPct.toFixed(2), fx: Number(home.fxToUsd) };
    }
    return { name: c.name, ratio: c.ratio, viewing: symbol === c.us ? "us" : "home", us: brief(us, c.us), home: brief(home, homeSym), parity,
      note: `1 ${c.us} share/ADR = ${c.ratio} ${homeSym} share${c.ratio === 1 ? "" : "s"}. Prices differ because they trade in different currencies, at different hours, with a small ADR premium or discount.` };
  }

  /** World markets overview: index level, open/closed and leaders for each market, plus FX. */
  async world() {
    if (!this.global) return { available: false, reason: this.isReal ? "World markets are switched off (YAHOO_ENABLED=false)." : "World markets need live data mode (add Alpaca keys to .env).", source: "", markets: [], fx: [] };
    const syms = [...WORLD.flatMap((m) => [m.index.symbol, ...m.stocks.map((s) => s.symbol)]), ...FX];
    const q = await this.global.quotes(syms).catch(() => ({} as Record<string, Quote>));
    const brief = (s: string, name: string) => q[s] ? { symbol: s, name, price: q[s].price, change: q[s].change, changePct: q[s].changePct, currency: q[s].currency, open: q[s].marketOpen, asOf: q[s].asOf, dataType: q[s].dataType } : { symbol: s, name, price: null };
    return {
      available: true, reason: "", source: this.global.label,
      markets: WORLD.map((m) => ({ id: m.id, name: m.name, region: m.region, open: q[m.index.symbol]?.marketOpen ?? null, index: brief(m.index.symbol, m.index.name), stocks: m.stocks.map((s) => brief(s.symbol, s.name)) })),
      fx: FX.map((s) => brief(s, s.replace("=X", "").replace(/^(...)(...)$/, "$1/$2"))),
    };
  }
  async cryptoBoard() {
    const syms = this.crypto ? CRYPTO.map((c) => c.symbol) : this.isReal ? [] : UNIVERSE.filter((u) => u.assetType === "crypto").map((u) => u.symbol);
    const q = await this.quotes(syms);
    return { source: this.crypto ? this.crypto.label : this.isReal ? "Crypto is switched off (CRYPTO_ENABLED=false)" : this.sim.label, mode: this.mode,
      coins: syms.filter((s) => q[s]).map((s) => ({ symbol: s, name: CRYPTO.find((c) => c.symbol === s)?.name ?? findDef(s)?.name ?? s, price: q[s].price, change: q[s].change, changePct: q[s].changePct, volume: q[s].volume, high: q[s].high, low: q[s].low, asOf: q[s].asOf, dataType: q[s].dataType })) };
  }
  /** Global symbol search (Yahoo) for markets outside the US. */
  async searchGlobal(q: string) {
    if (!this.global) return [];
    const hits = await this.global.yahoo.search(q).catch(() => []);
    return hits.filter((h) => { const c = classify(h.symbol); return c === "global_equity" || c === "index"; })
      .map((h) => ({ symbol: h.symbol, name: h.longname ?? h.shortname ?? h.symbol, exchange: h.exchDisp ?? h.exchange ?? "", asset_type: h.quoteType === "INDEX" ? "index" : "equity", tradable: h.quoteType === "INDEX" ? 0 : 1, global: true }));
  }

  fundamentals(symbol: string) { return this.provider.getFundamentals(symbol).catch(() => null); }
  news(symbol?: string, limit = 20) { return this.provider.getNews(symbol, limit).catch(() => []); }

  /** Top movers & most active: market-wide in real mode, from the simulated universe otherwise. */
  async movers() {
    if (this.real) {
      const m = await this.real.movers();
      const active = m.mostActive.length ? await this.quotes(m.mostActive.map((x) => x.symbol)) : {};
      const names = (sym: string) => get(this.db, "SELECT name FROM securities WHERE symbol = ?", sym)?.name;
      return {
        asOf: m.asOf, source: "Alpaca market screener",
        gainers: m.gainers.map((g) => ({ symbol: g.symbol, name: names(g.symbol), price: String(g.price), change: String(g.change), changePct: String(g.percent_change), volume: 0, dataType: "realtime" })),
        losers: m.losers.map((g) => ({ symbol: g.symbol, name: names(g.symbol), price: String(g.price), change: String(g.change), changePct: String(g.percent_change), volume: 0, dataType: "realtime" })),
        mostActive: m.mostActive.filter((a) => active[a.symbol]).map((a) => ({ symbol: a.symbol, name: names(a.symbol), price: active[a.symbol].price, change: active[a.symbol].change, changePct: active[a.symbol].changePct, volume: a.volume, dataType: "realtime" })),
      };
    }
    const qs = Object.values(await this.quotes(this.featured().watch));
    const brief = (q: Quote) => ({ symbol: q.symbol, name: get(this.db, "SELECT name FROM securities WHERE symbol = ?", q.symbol)?.name, price: q.price, change: q.change, changePct: q.changePct, volume: q.volume, dataType: q.dataType });
    const sorted = [...qs].sort((a, b) => Number(b.changePct) - Number(a.changePct));
    return { asOf: new Date().toISOString(), source: this.sim.label, gainers: sorted.slice(0, 8).map(brief), losers: sorted.slice(-8).reverse().map(brief), mostActive: [...qs].sort((a, b) => b.volume * +b.price - a.volume * +a.price).slice(0, 8).map(brief) };
  }

  /** Official close of `symbol` on a given New York date (for option settlement); null if not available yet. */
  async closeOn(symbol: string, date: string): Promise<number | null> {
    const h = await this.history(symbol, "1M");
    const bar = h?.bars.find((b) => nyParts(new Date(b.time * 1000)).date === date);
    return bar ? bar.close : null;
  }

  /** Units fillable per engine tick (drives partial fills). */
  liquidity(symbol: string) {
    const c = classify(symbol);
    if (c === "option") return 250; // contracts
    if (c === "crypto" && this.crypto) return Math.max(0.0001, 2_000_000 / (this.lastPx.get(symbol) || 1)); // ~$2M per tick
    if (c === "global_equity") return Math.max(100, Math.round(1_000_000 / (this.lastPx.get(symbol) || 1)));
    return this.provider.liquidity?.(symbol) ?? this.sim.liquidity(symbol);
  }
  /** Beta for analytics: provider metric if cached, else simulation anchor, else 1. */
  beta(symbol: string) { return this.real?.beta(symbol) ?? (this.isReal ? 1 : findDef(symbol)?.sim.beta ?? 1); }
  enforcedHours() { return config.enforceMarketHours ?? this.isReal; }
  session() { const s = marketSession(); const enforced = this.enforcedHours(); return { ...s, enforced, tradingOpen: !enforced || s.session === "regular", mode: this.mode }; }
  async tick() { await this.provider.tick?.(); }
  providerInfo() { return [{ id: this.provider.id, label: this.provider.label, mode: this.mode }]; }
}
