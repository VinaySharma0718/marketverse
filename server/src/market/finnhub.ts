import { makeFetcher, RateLimiter } from "./http.js";

/**
 * Finnhub client (https://finnhub.io/docs/api) — free-tier endpoints only:
 * quote, company profile, basic financials, as-reported financials, earnings surprises,
 * recommendation trends, company & market news, symbol search. Free plan: 60 calls/minute.
 */
export class FinnhubClient {
  private get: ReturnType<typeof makeFetcher>;
  readonly limiter = new RateLimiter(55);
  constructor(key: string) {
    this.get = makeFetcher({ base: "https://finnhub.io/api/v1", query: { token: key }, limiter: this.limiter, timeoutMs: 10000 });
  }
  quote(s: string) { return this.get<{ c: number; d: number; dp: number; h: number; l: number; o: number; pc: number; t: number }>(`/quote?symbol=${encodeURIComponent(s)}`, 10_000); }
  profile(s: string) { return this.get<{ name?: string; exchange?: string; finnhubIndustry?: string; country?: string; currency?: string; marketCapitalization?: number; shareOutstanding?: number; logo?: string; weburl?: string; ipo?: string; ticker?: string }>(`/stock/profile2?symbol=${encodeURIComponent(s)}`, 24 * 3600_000); }
  metrics(s: string) { return this.get<{ metric?: Record<string, number | string | null> }>(`/stock/metric?symbol=${encodeURIComponent(s)}&metric=all`, 6 * 3600_000); }
  earnings(s: string) { return this.get<{ actual: number | null; estimate: number | null; period: string; quarter: number; year: number; surprisePercent: number | null }[]>(`/stock/earnings?symbol=${encodeURIComponent(s)}`, 12 * 3600_000); }
  recommendation(s: string) { return this.get<{ buy: number; hold: number; period: string; sell: number; strongBuy: number; strongSell: number }[]>(`/stock/recommendation?symbol=${encodeURIComponent(s)}`, 12 * 3600_000); }
  financialsReported(s: string) { return this.get<{ data: { year: number; quarter: number; form: string; endDate: string; report: { bs: Concept[]; ic: Concept[]; cf: Concept[] } }[] }>(`/stock/financials-reported?symbol=${encodeURIComponent(s)}&freq=annual`, 24 * 3600_000); }
  companyNews(s: string) {
    const to = new Date().toISOString().slice(0, 10); const from = new Date(Date.now() - 14 * 864e5).toISOString().slice(0, 10);
    return this.get<FinnhubNews[]>(`/company-news?symbol=${encodeURIComponent(s)}&from=${from}&to=${to}`, 300_000);
  }
  marketNews() { return this.get<FinnhubNews[]>("/news?category=general", 300_000); }
  search(q: string) { return this.get<{ result: { symbol: string; description: string; type: string; displaySymbol: string }[] }>(`/search?q=${encodeURIComponent(q)}&exchange=US`, 3600_000); }
}
export interface Concept { concept: string; label: string; unit: string; value: number }
export interface FinnhubNews { id: number; headline: string; summary: string; source: string; url: string; datetime: number; related: string; image: string; category: string }

/** Map US-GAAP concepts from as-reported filings to standard statement lines (first match wins). */
const pick = (items: Concept[], names: string[]) => { for (const n of names) { const f = items.find((c) => c.concept === n || c.concept === `us-gaap_${n}`); if (f && typeof f.value === "number") return f.value; } return null; };
export function normaliseStatements(data: { year: number; endDate: string; report: { bs: Concept[]; ic: Concept[]; cf: Concept[] } }[]) {
  // Ignore filing histories that ended more than three years ago.
  const recent = [...data].sort((a, b) => a.year - b.year).slice(-4);
  const years = recent.length && recent[recent.length - 1].year >= new Date().getUTCFullYear() - 3 ? recent : [];
  const income = years.map((y) => {
    const ic = y.report.ic ?? [];
    const revenue = pick(ic, ["Revenues", "RevenueFromContractWithCustomerExcludingAssessedTax", "SalesRevenueNet", "RevenuesNetOfInterestExpense"]);
    const cost = pick(ic, ["CostOfRevenue", "CostOfGoodsAndServicesSold", "CostOfGoodsSold"]);
    return { period: `FY${y.year}`, revenue, costOfRevenue: cost, grossProfit: pick(ic, ["GrossProfit"]) ?? (revenue !== null && cost !== null ? revenue - cost : null), operatingIncome: pick(ic, ["OperatingIncomeLoss"]), netIncome: pick(ic, ["NetIncomeLoss", "ProfitLoss", "NetIncomeLossAvailableToCommonStockholdersBasic"]), eps: pick(ic, ["EarningsPerShareDiluted", "EarningsPerShareBasic"]) };
  });
  const balance = years.map((y) => {
    const bs = y.report.bs ?? [];
    const assets = pick(bs, ["Assets"]); const equity = pick(bs, ["StockholdersEquity", "StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest"]);
    return { period: `FY${y.year}`, totalAssets: assets, totalLiabilities: pick(bs, ["Liabilities"]) ?? (assets !== null && equity !== null ? assets - equity : null), shareholdersEquity: equity, cash: pick(bs, ["CashAndCashEquivalentsAtCarryingValue", "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents"]), totalDebt: pick(bs, ["LongTermDebt", "LongTermDebtNoncurrent"]) };
  });
  const cash = years.map((y) => {
    const cf = y.report.cf ?? [];
    const ocf = pick(cf, ["NetCashProvidedByUsedInOperatingActivities", "NetCashProvidedByUsedInOperatingActivitiesContinuingOperations"]);
    const capex = pick(cf, ["PaymentsToAcquirePropertyPlantAndEquipment", "PaymentsToAcquireProductiveAssets"]);
    return { period: `FY${y.year}`, operatingCashFlow: ocf, capitalExpenditure: capex !== null ? -Math.abs(capex) : null, freeCashFlow: ocf !== null && capex !== null ? ocf - Math.abs(capex) : null, dividendsPaid: (() => { const d = pick(cf, ["PaymentsOfDividends", "PaymentsOfDividendsCommonStock"]); return d !== null ? -Math.abs(d) : null; })() };
  });
  return { income, balance, cash };
}
