import { UNIVERSE } from "./universe.js";

/**
 * Featured instruments per data mode. Free real-time feeds don't license index values, so in real mode
 * indices are shown via widely-held tracking ETFs and are ALWAYS labelled as proxies in the UI.
 */
export interface FeaturedItem { symbol: string; name: string; proxyFor?: string; country?: string }
export interface Featured { indices: FeaturedItem[]; international: FeaturedItem[]; volatility: FeaturedItem | null; sectors: FeaturedItem[]; benchmarks: FeaturedItem[]; watch: string[] }

const SIM: Featured = {
  indices: ["^GSPC", "^IXIC", "^DJI", "^RUT"].map((s) => ({ symbol: s, name: UNIVERSE.find((u) => u.symbol === s)!.name })),
  international: UNIVERSE.filter((u) => u.assetType === "index" && u.country && u.country !== "US").map((u) => ({ symbol: u.symbol, name: u.name, country: u.country })),
  volatility: { symbol: "^VIX", name: "CBOE Volatility Index" },
  sectors: [],
  benchmarks: [{ symbol: "^GSPC", name: "S&P 500" }, { symbol: "^IXIC", name: "NASDAQ" }, { symbol: "^DJI", name: "Dow" }, { symbol: "^RUT", name: "Russell 2000" }],
  watch: UNIVERSE.filter((u) => u.assetType !== "index").map((u) => u.symbol),
};

const REAL: Featured = {
  indices: [
    { symbol: "SPY", name: "S&P 500", proxyFor: "S&P 500 (via SPY)" }, { symbol: "QQQ", name: "NASDAQ-100", proxyFor: "NASDAQ-100 (via QQQ)" },
    { symbol: "DIA", name: "Dow Jones", proxyFor: "Dow Jones Industrial Average (via DIA)" }, { symbol: "IWM", name: "Russell 2000", proxyFor: "Russell 2000 (via IWM)" },
  ],
  international: [
    { symbol: "EWU", name: "United Kingdom", proxyFor: "MSCI UK (via EWU)", country: "GB" }, { symbol: "EWG", name: "Germany", proxyFor: "MSCI Germany (via EWG)", country: "DE" },
    { symbol: "EWJ", name: "Japan", proxyFor: "MSCI Japan (via EWJ)", country: "JP" }, { symbol: "EWH", name: "Hong Kong", proxyFor: "MSCI Hong Kong (via EWH)", country: "HK" },
    { symbol: "INDA", name: "India", proxyFor: "MSCI India (via INDA)", country: "IN" }, { symbol: "FXI", name: "China", proxyFor: "FTSE China 50 (via FXI)", country: "CN" },
    { symbol: "EWZ", name: "Brazil", proxyFor: "MSCI Brazil (via EWZ)", country: "BR" }, { symbol: "EWC", name: "Canada", proxyFor: "MSCI Canada (via EWC)", country: "CA" },
    { symbol: "VGK", name: "Europe", proxyFor: "FTSE Developed Europe (via VGK)", country: "EU" },
  ],
  volatility: { symbol: "VIXY", name: "VIX short-term futures", proxyFor: "Volatility (via VIXY futures ETF — not the VIX index)" },
  sectors: [
    ["XLK", "Technology"], ["XLF", "Financials"], ["XLV", "Health Care"], ["XLE", "Energy"], ["XLY", "Consumer Discretionary"], ["XLP", "Consumer Staples"],
    ["XLI", "Industrials"], ["XLU", "Utilities"], ["XLB", "Materials"], ["XLRE", "Real Estate"], ["XLC", "Communication Services"],
  ].map(([symbol, name]) => ({ symbol, name, proxyFor: `${name} sector (via ${symbol})` })),
  benchmarks: [{ symbol: "SPY", name: "S&P 500 (SPY)" }, { symbol: "QQQ", name: "NASDAQ-100 (QQQ)" }, { symbol: "DIA", name: "Dow (DIA)" }, { symbol: "IWM", name: "Russell 2000 (IWM)" }],
  watch: [...new Set([...UNIVERSE.filter((u) => u.assetType === "equity" || u.assetType === "etf").map((u) => u.symbol), "DIA", "VTI", "AVGO", "COST", "HD", "MA", "ABBV", "MRK", "PEP", "ADBE", "QCOM", "TXN", "PLTR", "UBER", "SHOP", "PYPL", "SBUX", "T", "VZ", "CSCO"])],
};

export const featured = (real: boolean) => (real ? REAL : SIM);
