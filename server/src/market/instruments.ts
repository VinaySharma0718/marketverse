import type { AssetClass } from "./types.js";

/**
 * Instrument classification by symbol shape. One symbol namespace for every asset class:
 *   AAPL, BRK.B              → US stock/ETF (Alpaca)
 *   HSBA.L, RELIANCE.NS, 7203.T → world stock (Yahoo; suffix = exchange)
 *   ^FTSE, ^N225, ^GSPC      → index level (Yahoo; view only)
 *   GBPUSD=X                 → FX rate (Yahoo; used for conversion)
 *   BTC-USD                  → crypto (Alpaca crypto, 24/7)
 *   AAPL261218C00200000      → US equity option, OCC format (Alpaca options)
 */
export const OCC_RE = /^([A-Z]{1,6})(\d{2})(\d{2})(\d{2})([CP])(\d{8})$/;
export const CRYPTO_RE = /^[A-Z0-9]{2,10}-USD$/;

/** Yahoo exchange suffixes → market. */
export const EXCHANGES: Record<string, { market: string; country: string; tz: string }> = {
  L: { market: "London Stock Exchange", country: "GB", tz: "Europe/London" },
  NS: { market: "National Stock Exchange of India", country: "IN", tz: "Asia/Kolkata" },
  BO: { market: "Bombay Stock Exchange", country: "IN", tz: "Asia/Kolkata" },
  T: { market: "Tokyo Stock Exchange", country: "JP", tz: "Asia/Tokyo" },
  HK: { market: "Hong Kong Exchange", country: "HK", tz: "Asia/Hong_Kong" },
  SS: { market: "Shanghai Stock Exchange", country: "CN", tz: "Asia/Shanghai" },
  SZ: { market: "Shenzhen Stock Exchange", country: "CN", tz: "Asia/Shanghai" },
  KS: { market: "Korea Exchange", country: "KR", tz: "Asia/Seoul" },
  TW: { market: "Taiwan Stock Exchange", country: "TW", tz: "Asia/Taipei" },
  SI: { market: "Singapore Exchange", country: "SG", tz: "Asia/Singapore" },
  AX: { market: "Australian Securities Exchange", country: "AU", tz: "Australia/Sydney" },
  NZ: { market: "New Zealand Exchange", country: "NZ", tz: "Pacific/Auckland" },
  DE: { market: "Xetra (Frankfurt)", country: "DE", tz: "Europe/Berlin" },
  F: { market: "Frankfurt Stock Exchange", country: "DE", tz: "Europe/Berlin" },
  PA: { market: "Euronext Paris", country: "FR", tz: "Europe/Paris" },
  AS: { market: "Euronext Amsterdam", country: "NL", tz: "Europe/Amsterdam" },
  MI: { market: "Borsa Italiana (Milan)", country: "IT", tz: "Europe/Rome" },
  MC: { market: "Bolsa de Madrid", country: "ES", tz: "Europe/Madrid" },
  SW: { market: "SIX Swiss Exchange", country: "CH", tz: "Europe/Zurich" },
  ST: { market: "Nasdaq Stockholm", country: "SE", tz: "Europe/Stockholm" },
  CO: { market: "Nasdaq Copenhagen", country: "DK", tz: "Europe/Copenhagen" },
  OL: { market: "Oslo Børs", country: "NO", tz: "Europe/Oslo" },
  HE: { market: "Nasdaq Helsinki", country: "FI", tz: "Europe/Helsinki" },
  BR: { market: "Euronext Brussels", country: "BE", tz: "Europe/Brussels" },
  TO: { market: "Toronto Stock Exchange", country: "CA", tz: "America/Toronto" },
  V: { market: "TSX Venture", country: "CA", tz: "America/Toronto" },
  SA: { market: "B3 (São Paulo)", country: "BR", tz: "America/Sao_Paulo" },
  MX: { market: "Bolsa Mexicana", country: "MX", tz: "America/Mexico_City" },
  JO: { market: "Johannesburg Stock Exchange", country: "ZA", tz: "Africa/Johannesburg" },
  TA: { market: "Tel Aviv Stock Exchange", country: "IL", tz: "Asia/Jerusalem" },
  JK: { market: "Indonesia Stock Exchange", country: "ID", tz: "Asia/Jakarta" },
  KL: { market: "Bursa Malaysia", country: "MY", tz: "Asia/Kuala_Lumpur" },
  BK: { market: "Stock Exchange of Thailand", country: "TH", tz: "Asia/Bangkok" },
  SR: { market: "Saudi Exchange (Tadawul)", country: "SA", tz: "Asia/Riyadh" },
};

export function classify(symbol: string): AssetClass {
  if (OCC_RE.test(symbol)) return "option";
  if (CRYPTO_RE.test(symbol)) return "crypto";
  if (symbol.startsWith("^")) return "index";
  if (symbol.endsWith("=X")) return "fx";
  const dot = symbol.lastIndexOf(".");
  if (dot > 0 && EXCHANGES[symbol.slice(dot + 1)]) return "global_equity";
  return "us_equity";
}
export const exchangeOf = (symbol: string) => { const dot = symbol.lastIndexOf("."); return dot > 0 ? EXCHANGES[symbol.slice(dot + 1)] : undefined; };

export interface OccParts { underlying: string; expiration: string; right: "call" | "put"; strike: number }
export function parseOcc(symbol: string): OccParts | null {
  const m = OCC_RE.exec(symbol);
  if (!m) return null;
  return { underlying: m[1], expiration: `20${m[2]}-${m[3]}-${m[4]}`, right: m[5] === "C" ? "call" : "put", strike: Number(m[6]) / 1000 };
}
export function occSymbol(underlying: string, expiration: string, right: "call" | "put", strike: number) {
  return `${underlying}${expiration.slice(2, 4)}${expiration.slice(5, 7)}${expiration.slice(8, 10)}${right === "call" ? "C" : "P"}${String(Math.round(strike * 1000)).padStart(8, "0")}`;
}

/** Crypto pairs offered (USD-quoted pairs that Alpaca's crypto feed carries). */
export const CRYPTO: { symbol: string; name: string }[] = [
  ["BTC", "Bitcoin"], ["ETH", "Ethereum"], ["SOL", "Solana"], ["XRP", "XRP"], ["ADA", "Cardano"], ["DOGE", "Dogecoin"], ["LTC", "Litecoin"],
  ["BCH", "Bitcoin Cash"], ["LINK", "Chainlink"], ["AVAX", "Avalanche"], ["DOT", "Polkadot"], ["UNI", "Uniswap"], ["AAVE", "Aave"],
  ["SHIB", "Shiba Inu"], ["PEPE", "Pepe"], ["XTZ", "Tezos"], ["GRT", "The Graph"], ["SUSHI", "SushiSwap"], ["BAT", "Basic Attention Token"],
  ["CRV", "Curve DAO"], ["YFI", "yearn.finance"], ["MKR", "Maker"], ["USDC", "USD Coin"], ["USDT", "Tether"],
].map(([s, name]) => ({ symbol: `${s}-USD`, name }));

/** World markets page: headline index + a few large companies per market (identity only — prices are live). */
export interface WorldMarket { id: string; name: string; region: "Americas" | "Europe" | "Asia-Pacific" | "Middle East & Africa"; index: { symbol: string; name: string }; stocks: { symbol: string; name: string }[] }
export const WORLD: WorldMarket[] = [
  { id: "us", name: "United States", region: "Americas", index: { symbol: "^GSPC", name: "S&P 500" }, stocks: [] },
  { id: "us-ndx", name: "United States · Nasdaq", region: "Americas", index: { symbol: "^IXIC", name: "Nasdaq Composite" }, stocks: [] },
  { id: "us-dji", name: "United States · Dow", region: "Americas", index: { symbol: "^DJI", name: "Dow Jones Industrial Average" }, stocks: [] },
  { id: "ca", name: "Canada (Toronto)", region: "Americas", index: { symbol: "^GSPTSE", name: "S&P/TSX Composite" }, stocks: [
    { symbol: "RY.TO", name: "Royal Bank of Canada" }, { symbol: "SHOP.TO", name: "Shopify" }, { symbol: "TD.TO", name: "Toronto-Dominion Bank" }, { symbol: "ENB.TO", name: "Enbridge" }] },
  { id: "br", name: "Brazil (São Paulo)", region: "Americas", index: { symbol: "^BVSP", name: "Ibovespa" }, stocks: [
    { symbol: "PETR4.SA", name: "Petrobras" }, { symbol: "VALE3.SA", name: "Vale" }, { symbol: "ITUB4.SA", name: "Itaú Unibanco" }] },
  { id: "mx", name: "Mexico", region: "Americas", index: { symbol: "^MXX", name: "IPC Mexico" }, stocks: [{ symbol: "WALMEX.MX", name: "Walmart de México" }, { symbol: "AMXB.MX", name: "América Móvil" }] },
  { id: "uk", name: "United Kingdom (London)", region: "Europe", index: { symbol: "^FTSE", name: "FTSE 100" }, stocks: [
    { symbol: "HSBA.L", name: "HSBC Holdings" }, { symbol: "AZN.L", name: "AstraZeneca" }, { symbol: "SHEL.L", name: "Shell" }, { symbol: "ULVR.L", name: "Unilever" },
    { symbol: "BP.L", name: "BP" }, { symbol: "RIO.L", name: "Rio Tinto" }, { symbol: "BARC.L", name: "Barclays" }, { symbol: "VOD.L", name: "Vodafone" }] },
  { id: "de", name: "Germany (Frankfurt)", region: "Europe", index: { symbol: "^GDAXI", name: "DAX" }, stocks: [
    { symbol: "SAP.DE", name: "SAP" }, { symbol: "SIE.DE", name: "Siemens" }, { symbol: "ALV.DE", name: "Allianz" }, { symbol: "BMW.DE", name: "BMW" }, { symbol: "MBG.DE", name: "Mercedes-Benz" }] },
  { id: "fr", name: "France (Paris)", region: "Europe", index: { symbol: "^FCHI", name: "CAC 40" }, stocks: [
    { symbol: "MC.PA", name: "LVMH" }, { symbol: "OR.PA", name: "L'Oréal" }, { symbol: "TTE.PA", name: "TotalEnergies" }, { symbol: "AIR.PA", name: "Airbus" }] },
  { id: "eu", name: "Eurozone", region: "Europe", index: { symbol: "^STOXX50E", name: "EURO STOXX 50" }, stocks: [{ symbol: "ASML.AS", name: "ASML" }, { symbol: "ENEL.MI", name: "Enel" }, { symbol: "SAN.MC", name: "Banco Santander" }] },
  { id: "ch", name: "Switzerland (Zurich)", region: "Europe", index: { symbol: "^SSMI", name: "SMI" }, stocks: [{ symbol: "NESN.SW", name: "Nestlé" }, { symbol: "NOVN.SW", name: "Novartis" }, { symbol: "ROG.SW", name: "Roche" }] },
  { id: "in-bse", name: "India (Bombay)", region: "Asia-Pacific", index: { symbol: "^BSESN", name: "S&P BSE SENSEX" }, stocks: [
    { symbol: "RELIANCE.BO", name: "Reliance Industries" }, { symbol: "TCS.BO", name: "Tata Consultancy Services" }, { symbol: "HDFCBANK.BO", name: "HDFC Bank" }, { symbol: "INFY.BO", name: "Infosys" }] },
  { id: "in-nse", name: "India (NSE)", region: "Asia-Pacific", index: { symbol: "^NSEI", name: "NIFTY 50" }, stocks: [
    { symbol: "RELIANCE.NS", name: "Reliance Industries" }, { symbol: "ICICIBANK.NS", name: "ICICI Bank" }, { symbol: "BHARTIARTL.NS", name: "Bharti Airtel" }, { symbol: "ITC.NS", name: "ITC" }, { symbol: "SBIN.NS", name: "State Bank of India" }] },
  { id: "jp", name: "Japan (Tokyo)", region: "Asia-Pacific", index: { symbol: "^N225", name: "Nikkei 225" }, stocks: [
    { symbol: "7203.T", name: "Toyota Motor" }, { symbol: "6758.T", name: "Sony Group" }, { symbol: "9984.T", name: "SoftBank Group" }, { symbol: "8306.T", name: "Mitsubishi UFJ" }, { symbol: "6861.T", name: "Keyence" }] },
  { id: "hk", name: "Hong Kong", region: "Asia-Pacific", index: { symbol: "^HSI", name: "Hang Seng" }, stocks: [
    { symbol: "0700.HK", name: "Tencent" }, { symbol: "9988.HK", name: "Alibaba Group" }, { symbol: "0005.HK", name: "HSBC Holdings (HK)" }, { symbol: "1299.HK", name: "AIA Group" }] },
  { id: "cn", name: "China (Shanghai)", region: "Asia-Pacific", index: { symbol: "000001.SS", name: "SSE Composite" }, stocks: [{ symbol: "600519.SS", name: "Kweichow Moutai" }, { symbol: "601398.SS", name: "ICBC" }] },
  { id: "kr", name: "South Korea", region: "Asia-Pacific", index: { symbol: "^KS11", name: "KOSPI" }, stocks: [{ symbol: "005930.KS", name: "Samsung Electronics" }, { symbol: "000660.KS", name: "SK hynix" }] },
  { id: "tw", name: "Taiwan", region: "Asia-Pacific", index: { symbol: "^TWII", name: "TAIEX" }, stocks: [{ symbol: "2330.TW", name: "TSMC" }, { symbol: "2317.TW", name: "Hon Hai (Foxconn)" }] },
  { id: "au", name: "Australia (Sydney)", region: "Asia-Pacific", index: { symbol: "^AXJO", name: "S&P/ASX 200" }, stocks: [{ symbol: "BHP.AX", name: "BHP Group" }, { symbol: "CBA.AX", name: "Commonwealth Bank" }, { symbol: "CSL.AX", name: "CSL" }] },
  { id: "sg", name: "Singapore", region: "Asia-Pacific", index: { symbol: "^STI", name: "Straits Times Index" }, stocks: [{ symbol: "D05.SI", name: "DBS Group" }] },
  { id: "za", name: "South Africa", region: "Middle East & Africa", index: { symbol: "^J203.JO", name: "FTSE/JSE All Share" }, stocks: [{ symbol: "NPN.JO", name: "Naspers" }] },
];
/** FX pairs shown on the World page (and used to convert any currency to USD). */
export const FX = ["EURUSD=X", "GBPUSD=X", "USDJPY=X", "USDINR=X", "USDCNY=X", "AUDUSD=X", "USDCAD=X", "USDCHF=X", "USDHKD=X"];

/**
 * Companies listed both in the US (as ADRs/shares) and on their home exchange.
 * `ratio` = home-market shares per US share (1 HDB ADR = 3 HDFC Bank shares). The parity comparison is hidden
 * when the implied premium exceeds ±12%, which indicates the ratio may have changed.
 */
export interface CrossListing { name: string; us: string; home: string; ratio: number }
export const CROSS_LISTINGS: CrossListing[] = [
  ["HDFC Bank", "HDB", "HDFCBANK.NS", 3], ["Infosys", "INFY", "INFY.NS", 1], ["ICICI Bank", "IBN", "ICICIBANK.NS", 2], ["Wipro", "WIT", "WIPRO.NS", 1],
  ["Dr. Reddy's", "RDY", "DRREDDY.NS", 1], ["Toyota Motor", "TM", "7203.T", 10], ["Sony Group", "SONY", "6758.T", 1], ["Mitsubishi UFJ", "MUFG", "8306.T", 1],
  ["Honda Motor", "HMC", "7267.T", 3], ["TSMC", "TSM", "2330.TW", 5], ["Alibaba", "BABA", "9988.HK", 8], ["JD.com", "JD", "9618.HK", 2], ["Baidu", "BIDU", "9888.HK", 8],
  ["NetEase", "NTES", "9999.HK", 5], ["Trip.com", "TCOM", "9961.HK", 1], ["HSBC", "HSBC", "HSBA.L", 5], ["BP", "BP", "BP.L", 6], ["Shell", "SHEL", "SHEL.L", 2],
  ["AstraZeneca", "AZN", "AZN.L", 1], ["Unilever", "UL", "ULVR.L", 1], ["Rio Tinto", "RIO", "RIO.L", 1], ["Diageo", "DEO", "DGE.L", 4], ["GSK", "GSK", "GSK.L", 2],
  ["Barclays", "BCS", "BARC.L", 4], ["Vodafone", "VOD", "VOD.L", 10], ["British American Tobacco", "BTI", "BATS.L", 1], ["Lloyds Banking", "LYG", "LLOY.L", 4],
  ["National Grid", "NGG", "NG.L", 5], ["SAP", "SAP", "SAP.DE", 1], ["ASML", "ASML", "ASML.AS", 1], ["TotalEnergies", "TTE", "TTE.PA", 1], ["Sanofi", "SNY", "SAN.PA", 0.5],
  ["Novartis", "NVS", "NOVN.SW", 1], ["Novo Nordisk", "NVO", "NOVO-B.CO", 1], ["Banco Santander", "SAN", "SAN.MC", 1], ["Shopify", "SHOP", "SHOP.TO", 1],
  ["Royal Bank of Canada", "RY", "RY.TO", 1], ["Toronto-Dominion Bank", "TD", "TD.TO", 1], ["Enbridge", "ENB", "ENB.TO", 1], ["BHP Group", "BHP", "BHP.AX", 2],
  ["Vale", "VALE", "VALE3.SA", 1], ["Itaú Unibanco", "ITUB", "ITUB4.SA", 1],
].map(([name, us, home, ratio]) => ({ name: name as string, us: us as string, home: home as string, ratio: ratio as number }));
/** Find the cross-listing for a symbol; Indian NSE/BSE twins (.NS/.BO) both map to the same company. */
export function findCrossListing(symbol: string): CrossListing | undefined {
  const s = symbol.endsWith(".BO") ? symbol.replace(/\.BO$/, ".NS") : symbol;
  return CROSS_LISTINGS.find((c) => c.us === s || c.home === s);
}
