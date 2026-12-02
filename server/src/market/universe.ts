/**
 * Security master for the simulator. These are real listed instruments (identity data only:
 * symbol, name, exchange, sector). PRICES and FUNDAMENTALS for them are NOT hardcoded here —
 * they come from a MarketDataProvider. The built-in SimulatedProvider generates labelled synthetic
 * data seeded by `basePrice`/`vol` as starting anchors; it is never presented as real market data.
 */
export interface SecurityDef {
  symbol: string;
  name: string;
  exchange: string;
  assetType: "equity" | "etf" | "index" | "crypto";
  sector?: string;
  industry?: string;
  country?: string;
  currency?: string;
  /** Simulation anchors only. */
  sim: { basePrice: number; vol: number; drift: number; sharesM: number; beta: number; divYield: number; margin: number; growth: number };
}

const eq = (symbol: string, name: string, exchange: string, sector: string, industry: string, basePrice: number, sharesM: number, o: Partial<SecurityDef["sim"]> = {}, country = "US", currency = "USD"): SecurityDef => ({
  symbol, name, exchange, assetType: "equity", sector, industry, country, currency,
  sim: { basePrice, vol: 0.3, drift: 0.08, sharesM, beta: 1, divYield: 0, margin: 0.15, growth: 0.08, ...o },
});

export const UNIVERSE: SecurityDef[] = [
  // Indices (not tradable)
  { symbol: "^GSPC", name: "S&P 500", exchange: "INDEX", assetType: "index", sim: { basePrice: 5900, vol: 0.16, drift: 0.08, sharesM: 0, beta: 1, divYield: 0, margin: 0, growth: 0 } },
  { symbol: "^IXIC", name: "NASDAQ Composite", exchange: "INDEX", assetType: "index", sim: { basePrice: 19000, vol: 0.21, drift: 0.1, sharesM: 0, beta: 1.15, divYield: 0, margin: 0, growth: 0 } },
  { symbol: "^DJI", name: "Dow Jones Industrial Average", exchange: "INDEX", assetType: "index", sim: { basePrice: 43000, vol: 0.14, drift: 0.07, sharesM: 0, beta: 0.9, divYield: 0, margin: 0, growth: 0 } },
  { symbol: "^RUT", name: "Russell 2000", exchange: "INDEX", assetType: "index", sim: { basePrice: 2300, vol: 0.23, drift: 0.06, sharesM: 0, beta: 1.2, divYield: 0, margin: 0, growth: 0 } },
  { symbol: "^VIX", name: "CBOE Volatility Index", exchange: "INDEX", assetType: "index", sim: { basePrice: 16, vol: 0.9, drift: 0, sharesM: 0, beta: -3, divYield: 0, margin: 0, growth: 0 } },
  { symbol: "^FTSE", name: "FTSE 100", exchange: "INDEX", assetType: "index", country: "GB", currency: "GBP", sim: { basePrice: 8200, vol: 0.13, drift: 0.05, sharesM: 0, beta: 0.7, divYield: 0, margin: 0, growth: 0 } },
  { symbol: "^GDAXI", name: "DAX", exchange: "INDEX", assetType: "index", country: "DE", currency: "EUR", sim: { basePrice: 19500, vol: 0.17, drift: 0.06, sharesM: 0, beta: 0.85, divYield: 0, margin: 0, growth: 0 } },
  { symbol: "^N225", name: "Nikkei 225", exchange: "INDEX", assetType: "index", country: "JP", currency: "JPY", sim: { basePrice: 38500, vol: 0.19, drift: 0.06, sharesM: 0, beta: 0.8, divYield: 0, margin: 0, growth: 0 } },
  { symbol: "^HSI", name: "Hang Seng", exchange: "INDEX", assetType: "index", country: "HK", currency: "HKD", sim: { basePrice: 19800, vol: 0.24, drift: 0.03, sharesM: 0, beta: 0.9, divYield: 0, margin: 0, growth: 0 } },
  { symbol: "^NSEI", name: "NIFTY 50", exchange: "INDEX", assetType: "index", country: "IN", currency: "INR", sim: { basePrice: 24000, vol: 0.15, drift: 0.1, sharesM: 0, beta: 0.7, divYield: 0, margin: 0, growth: 0 } },

  // ETFs
  { symbol: "SPY", name: "SPDR S&P 500 ETF Trust", exchange: "NYSE Arca", assetType: "etf", sector: "Broad Market", industry: "Large Blend", sim: { basePrice: 590, vol: 0.16, drift: 0.08, sharesM: 900, beta: 1, divYield: 0.012, margin: 0, growth: 0 } },
  { symbol: "QQQ", name: "Invesco QQQ Trust", exchange: "NASDAQ", assetType: "etf", sector: "Broad Market", industry: "Large Growth", sim: { basePrice: 510, vol: 0.21, drift: 0.1, sharesM: 560, beta: 1.15, divYield: 0.006, margin: 0, growth: 0 } },
  { symbol: "IWM", name: "iShares Russell 2000 ETF", exchange: "NYSE Arca", assetType: "etf", sector: "Broad Market", industry: "Small Blend", sim: { basePrice: 230, vol: 0.23, drift: 0.06, sharesM: 300, beta: 1.2, divYield: 0.011, margin: 0, growth: 0 } },
  { symbol: "TLT", name: "iShares 20+ Year Treasury Bond ETF", exchange: "NASDAQ", assetType: "etf", sector: "Fixed Income", industry: "Long Government", sim: { basePrice: 92, vol: 0.15, drift: 0.01, sharesM: 600, beta: -0.2, divYield: 0.042, margin: 0, growth: 0 } },
  { symbol: "GLD", name: "SPDR Gold Shares", exchange: "NYSE Arca", assetType: "etf", sector: "Commodities", industry: "Precious Metals", sim: { basePrice: 245, vol: 0.14, drift: 0.05, sharesM: 330, beta: 0.1, divYield: 0, margin: 0, growth: 0 } },
  { symbol: "VEA", name: "Vanguard FTSE Developed Markets ETF", exchange: "NYSE Arca", assetType: "etf", sector: "International", industry: "Foreign Large Blend", sim: { basePrice: 50, vol: 0.15, drift: 0.05, sharesM: 3000, beta: 0.8, divYield: 0.031, margin: 0, growth: 0 } },

  // Equities
  eq("AAPL", "Apple Inc.", "NASDAQ", "Technology", "Consumer Electronics", 228, 15100, { vol: 0.25, beta: 1.2, divYield: 0.0045, margin: 0.25, growth: 0.06 }),
  eq("MSFT", "Microsoft Corporation", "NASDAQ", "Technology", "Software—Infrastructure", 420, 7430, { vol: 0.24, beta: 0.9, divYield: 0.0075, margin: 0.36, growth: 0.14 }),
  eq("NVDA", "NVIDIA Corporation", "NASDAQ", "Technology", "Semiconductors", 140, 24500, { vol: 0.5, drift: 0.2, beta: 1.7, divYield: 0.0003, margin: 0.5, growth: 0.6 }),
  eq("GOOGL", "Alphabet Inc. Class A", "NASDAQ", "Communication Services", "Internet Content & Information", 170, 12200, { vol: 0.28, beta: 1.05, divYield: 0.005, margin: 0.27, growth: 0.13 }),
  eq("AMZN", "Amazon.com, Inc.", "NASDAQ", "Consumer Cyclical", "Internet Retail", 200, 10500, { vol: 0.3, beta: 1.15, margin: 0.08, growth: 0.11 }),
  eq("META", "Meta Platforms, Inc.", "NASDAQ", "Communication Services", "Internet Content & Information", 570, 2530, { vol: 0.35, beta: 1.25, divYield: 0.0035, margin: 0.35, growth: 0.2 }),
  eq("TSLA", "Tesla, Inc.", "NASDAQ", "Consumer Cyclical", "Auto Manufacturers", 330, 3200, { vol: 0.6, beta: 2.1, margin: 0.08, growth: 0.02 }),
  eq("AMD", "Advanced Micro Devices, Inc.", "NASDAQ", "Technology", "Semiconductors", 140, 1620, { vol: 0.48, beta: 1.6, margin: 0.06, growth: 0.15 }),
  eq("INTC", "Intel Corporation", "NASDAQ", "Technology", "Semiconductors", 23, 4300, { vol: 0.45, drift: -0.05, beta: 1.0, divYield: 0, margin: -0.1, growth: -0.05 }),
  eq("ORCL", "Oracle Corporation", "NYSE", "Technology", "Software—Infrastructure", 175, 2800, { vol: 0.3, beta: 1.0, divYield: 0.009, margin: 0.2, growth: 0.08 }),
  eq("CRM", "Salesforce, Inc.", "NYSE", "Technology", "Software—Application", 300, 960, { vol: 0.33, beta: 1.2, divYield: 0.005, margin: 0.15, growth: 0.1 }),
  eq("ADBE", "Adobe Inc.", "NASDAQ", "Technology", "Software—Application", 500, 440, { vol: 0.32, beta: 1.2, margin: 0.28, growth: 0.1 }),
  eq("JPM", "JPMorgan Chase & Co.", "NYSE", "Financial Services", "Banks—Diversified", 230, 2820, { vol: 0.22, beta: 1.1, divYield: 0.021, margin: 0.3, growth: 0.06 }),
  eq("BAC", "Bank of America Corporation", "NYSE", "Financial Services", "Banks—Diversified", 44, 7700, { vol: 0.27, beta: 1.3, divYield: 0.024, margin: 0.27, growth: 0.04 }),
  eq("GS", "The Goldman Sachs Group, Inc.", "NYSE", "Financial Services", "Capital Markets", 560, 315, { vol: 0.28, beta: 1.35, divYield: 0.021, margin: 0.2, growth: 0.07 }),
  eq("V", "Visa Inc.", "NYSE", "Financial Services", "Credit Services", 300, 1950, { vol: 0.2, beta: 0.95, divYield: 0.0075, margin: 0.54, growth: 0.1 }),
  eq("BRK.B", "Berkshire Hathaway Inc. Class B", "NYSE", "Financial Services", "Insurance—Diversified", 470, 2160, { vol: 0.17, beta: 0.85, margin: 0.2, growth: 0.05 }),
  eq("JNJ", "Johnson & Johnson", "NYSE", "Healthcare", "Drug Manufacturers—General", 155, 2400, { vol: 0.17, drift: 0.04, beta: 0.5, divYield: 0.032, margin: 0.18, growth: 0.04 }),
  eq("UNH", "UnitedHealth Group Incorporated", "NYSE", "Healthcare", "Healthcare Plans", 580, 920, { vol: 0.25, beta: 0.6, divYield: 0.014, margin: 0.06, growth: 0.08 }),
  eq("PFE", "Pfizer Inc.", "NYSE", "Healthcare", "Drug Manufacturers—General", 26, 5660, { vol: 0.25, drift: -0.02, beta: 0.6, divYield: 0.065, margin: 0.05, growth: -0.02 }),
  eq("LLY", "Eli Lilly and Company", "NYSE", "Healthcare", "Drug Manufacturers—General", 780, 900, { vol: 0.32, drift: 0.18, beta: 0.45, divYield: 0.007, margin: 0.2, growth: 0.3 }),
  eq("XOM", "Exxon Mobil Corporation", "NYSE", "Energy", "Oil & Gas Integrated", 118, 4400, { vol: 0.24, beta: 0.9, divYield: 0.033, margin: 0.1, growth: 0.02 }),
  eq("CVX", "Chevron Corporation", "NYSE", "Energy", "Oil & Gas Integrated", 155, 1800, { vol: 0.24, beta: 1.0, divYield: 0.042, margin: 0.1, growth: 0.01 }),
  eq("WMT", "Walmart Inc.", "NYSE", "Consumer Defensive", "Discount Stores", 88, 8030, { vol: 0.18, beta: 0.5, divYield: 0.0095, margin: 0.025, growth: 0.05 }),
  eq("KO", "The Coca-Cola Company", "NYSE", "Consumer Defensive", "Beverages—Non-Alcoholic", 64, 4310, { vol: 0.15, drift: 0.04, beta: 0.6, divYield: 0.03, margin: 0.23, growth: 0.03 }),
  eq("PG", "The Procter & Gamble Company", "NYSE", "Consumer Defensive", "Household & Personal Products", 170, 2350, { vol: 0.15, beta: 0.45, divYield: 0.024, margin: 0.18, growth: 0.03 }),
  eq("MCD", "McDonald's Corporation", "NYSE", "Consumer Cyclical", "Restaurants", 295, 715, { vol: 0.18, beta: 0.7, divYield: 0.023, margin: 0.32, growth: 0.04 }),
  eq("NKE", "NIKE, Inc.", "NYSE", "Consumer Cyclical", "Footwear & Accessories", 77, 1500, { vol: 0.3, drift: -0.03, beta: 1.1, divYield: 0.02, margin: 0.1, growth: -0.02 }),
  eq("DIS", "The Walt Disney Company", "NYSE", "Communication Services", "Entertainment", 112, 1810, { vol: 0.27, beta: 1.2, divYield: 0.008, margin: 0.06, growth: 0.04 }),
  eq("NFLX", "Netflix, Inc.", "NASDAQ", "Communication Services", "Entertainment", 880, 428, { vol: 0.35, drift: 0.15, beta: 1.3, margin: 0.22, growth: 0.15 }),
  eq("BA", "The Boeing Company", "NYSE", "Industrials", "Aerospace & Defense", 155, 750, { vol: 0.35, drift: -0.03, beta: 1.4, margin: -0.08, growth: 0 }),
  eq("CAT", "Caterpillar Inc.", "NYSE", "Industrials", "Farm & Heavy Construction Machinery", 390, 485, { vol: 0.26, beta: 1.1, divYield: 0.014, margin: 0.17, growth: 0.03 }),
  eq("F", "Ford Motor Company", "NYSE", "Consumer Cyclical", "Auto Manufacturers", 11, 3970, { vol: 0.35, beta: 1.6, divYield: 0.055, margin: 0.03, growth: 0.02 }),
  eq("NEE", "NextEra Energy, Inc.", "NYSE", "Utilities", "Utilities—Regulated Electric", 76, 2050, { vol: 0.22, beta: 0.55, divYield: 0.028, margin: 0.25, growth: 0.06 }),
  eq("PLD", "Prologis, Inc.", "NYSE", "Real Estate", "REIT—Industrial", 115, 925, { vol: 0.25, beta: 1.05, divYield: 0.034, margin: 0.35, growth: 0.05 }),
  eq("LIN", "Linde plc", "NASDAQ", "Basic Materials", "Specialty Chemicals", 460, 477, { vol: 0.18, beta: 0.9, divYield: 0.012, margin: 0.2, growth: 0.05 }),
  // International (ADRs / foreign listings) — architecture supports non-US exchanges and currencies.
  eq("TSM", "Taiwan Semiconductor Manufacturing (ADR)", "NYSE", "Technology", "Semiconductors", 195, 5190, { vol: 0.35, beta: 1.2, divYield: 0.012, margin: 0.4, growth: 0.3 }, "TW"),
  eq("ASML", "ASML Holding N.V. (ADR)", "NASDAQ", "Technology", "Semiconductor Equipment", 690, 393, { vol: 0.35, beta: 1.3, divYield: 0.009, margin: 0.28, growth: 0.1 }, "NL"),
  eq("TM", "Toyota Motor Corporation (ADR)", "NYSE", "Consumer Cyclical", "Auto Manufacturers", 175, 1350, { vol: 0.22, beta: 0.6, divYield: 0.025, margin: 0.1, growth: 0.05 }, "JP"),
  eq("SHEL", "Shell plc (ADR)", "NYSE", "Energy", "Oil & Gas Integrated", 66, 3150, { vol: 0.22, beta: 0.6, divYield: 0.04, margin: 0.07, growth: 0.01 }, "GB"),
  eq("INFY", "Infosys Limited (ADR)", "NYSE", "Technology", "Information Technology Services", 22, 4140, { vol: 0.25, beta: 1.0, divYield: 0.025, margin: 0.17, growth: 0.05 }, "IN"),
  // Crypto (simulated mode only; real mode uses Alpaca's live crypto feed). Prices are synthetic anchors.
  { symbol: "BTC-USD", name: "Bitcoin", exchange: "CRYPTO", assetType: "crypto", sector: "Crypto", industry: "Cryptocurrency", sim: { basePrice: 60000, vol: 0.55, drift: 0.1, sharesM: 19.8, beta: 1.5, divYield: 0, margin: 0, growth: 0 } },
  { symbol: "ETH-USD", name: "Ethereum", exchange: "CRYPTO", assetType: "crypto", sector: "Crypto", industry: "Cryptocurrency", sim: { basePrice: 2500, vol: 0.7, drift: 0.1, sharesM: 120, beta: 1.7, divYield: 0, margin: 0, growth: 0 } },
  { symbol: "SOL-USD", name: "Solana", exchange: "CRYPTO", assetType: "crypto", sector: "Crypto", industry: "Cryptocurrency", sim: { basePrice: 150, vol: 0.9, drift: 0.1, sharesM: 470, beta: 2, divYield: 0, margin: 0, growth: 0 } },
];

export const BENCHMARKS = ["^GSPC", "^IXIC", "^DJI", "^RUT"];
export const findDef = (s: string) => UNIVERSE.find((u) => u.symbol === s);
