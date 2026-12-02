import { test } from "node:test";
import assert from "node:assert/strict";
import { RealProvider } from "../src/market/real.js";
import { normaliseStatements } from "../src/market/finnhub.js";
import { RateLimiter, TTLCache } from "../src/market/http.js";

/** Duck-typed Alpaca client returning canned API payloads (shapes match Alpaca's documented responses). */
const fakeAlpaca: any = {
  feed: "iex", histFeed: "sip",
  async snapshots(symbols: string[]) {
    const out: any = {};
    for (const s of symbols) if (s === "AAPL") out[s] = {
      latestTrade: { t: "2026-11-24T15:30:00Z", p: 231.5, s: 100 },
      latestQuote: { t: "2026-11-24T15:30:00Z", ap: 231.52, bp: 231.48, as: 1, bs: 2 },
      dailyBar: { t: "2026-11-24T05:00:00Z", o: 229, h: 232, l: 228.5, c: 231.4, v: 1_200_000 },
      prevDailyBar: { t: "2026-11-21T05:00:00Z", o: 226, h: 230, l: 225, c: 228.9, v: 1_500_000 },
    };
    return out;
  },
  async bars(_s: string, tf: string) {
    if (tf === "1Day") return [{ t: "2026-11-20T05:00:00Z", o: 1, h: 2, l: 0.5, c: 1.5, v: 10 }, { t: "2026-11-21T05:00:00Z", o: 1.5, h: 2.5, l: 1, c: 2, v: 12 }];
    // 5-minute bars: one pre-market bar (must be dropped) and two regular-session bars on two dates
    return [
      { t: "2026-11-21T13:00:00Z", o: 1, h: 1, l: 1, c: 1, v: 1 }, // 08:00 ET pre-market
      { t: "2026-11-21T15:00:00Z", o: 2, h: 2, l: 2, c: 2, v: 1 }, // 10:00 ET Friday
      { t: "2026-11-24T15:00:00Z", o: 3, h: 3, l: 3, c: 3, v: 1 }, // 10:00 ET Monday
    ];
  },
  async news() { return [{ id: 1, headline: "Apple news", summary: "s", author: "a", created_at: "2026-11-24T12:00:00Z", updated_at: "2026-11-24T12:00:00Z", url: "https://example.com/a", source: "benzinga", symbols: ["AAPL"], images: [] }]; },
  async movers() { return { gainers: [{ symbol: "PENNY", percent_change: 80, change: 0.4, price: 0.9 }, { symbol: "BIG", percent_change: 12, change: 5, price: 46 }], losers: [], last_updated: "x" }; },
  async mostActive() { return { most_actives: [], last_updated: "x" }; },
};

test("real quotes are normalised from Alpaca snapshots with attribution", async () => {
  const p = new RealProvider(fakeAlpaca, null);
  const q = await p.getQuote("AAPL");
  assert.ok(q);
  assert.equal(q!.price, "231.5");
  assert.equal(q!.prevClose, "228.9");
  assert.equal(q!.dataType, "realtime");
  assert.match(q!.sourceLabel, /Alpaca/);
  assert.equal(Number(q!.changePct).toFixed(2), "1.14");
  assert.equal(await p.getQuote("NOPE"), null); // unknown symbols never get invented prices
});

test("intraday history keeps only regular-session bars of the latest date", async () => {
  const p = new RealProvider(fakeAlpaca, null);
  const h = await p.getHistory("AAPL", "1D");
  assert.equal(h!.bars.length, 1);
  assert.equal(h!.bars[0].close, 3);
  assert.equal(h!.dataType, "historical");
});

test("movers filter out sub-$2 listings; news is attributed with publisher links", async () => {
  const p = new RealProvider(fakeAlpaca, null);
  const m = await p.movers();
  assert.deepEqual(m.gainers.map((g) => g.symbol), ["BIG"]);
  const n = await p.getNews("AAPL");
  assert.equal(n[0].url, "https://example.com/a");
  assert.match(n[0].sourceLabel, /Benzinga/);
  assert.equal(await p.getFundamentals("AAPL"), null); // no Finnhub key → no fundamentals, never fabricated
});

test("as-reported financials map to standard statement lines", () => {
  const st = normaliseStatements([{ year: 2025, endDate: "2025-09-27", report: {
    ic: [{ concept: "us-gaap_RevenueFromContractWithCustomerExcludingAssessedTax", label: "", unit: "usd", value: 400 }, { concept: "us-gaap_CostOfGoodsAndServicesSold", label: "", unit: "usd", value: 250 }, { concept: "us-gaap_NetIncomeLoss", label: "", unit: "usd", value: 90 }],
    bs: [{ concept: "us-gaap_Assets", label: "", unit: "usd", value: 1000 }, { concept: "us-gaap_StockholdersEquity", label: "", unit: "usd", value: 300 }],
    cf: [{ concept: "us-gaap_NetCashProvidedByUsedInOperatingActivities", label: "", unit: "usd", value: 120 }, { concept: "us-gaap_PaymentsToAcquirePropertyPlantAndEquipment", label: "", unit: "usd", value: 20 }],
  } }]);
  assert.equal(st.income[0].revenue, 400);
  assert.equal(st.income[0].grossProfit, 150);
  assert.equal(st.balance[0].totalLiabilities, 700);
  assert.equal(st.cash[0].freeCashFlow, 100);
  assert.equal(st.cash[0].capitalExpenditure, -20);
});

test("rate limiter queues beyond its budget; TTL cache expires", async () => {
  const rl = new RateLimiter(600); // 10/s, initial burst 10
  const t0 = Date.now();
  await Promise.all(Array.from({ length: 12 }, () => rl.acquire()));
  assert.ok(Date.now() - t0 >= 100, "requests beyond the burst must wait");
  const c = new TTLCache<number>(); c.set("k", 1);
  assert.equal(c.get("k", 1000), 1);
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(c.get("k", 5), undefined);
  assert.equal(c.stale("k"), 1);
});

test("official consolidated close replaces IEX figures when the market is closed", async () => {
  const official = {
    ...fakeAlpaca,
    async dailyBarsMulti() {
      return { AAPL: [
        { t: "2026-11-24T05:00:00Z", o: 352, h: 355, l: 351, c: 354.07, v: 40_000_000 },
        { t: "2026-11-25T05:00:00Z", o: 354.5, h: 356.9, l: 353.1, c: 355.58, v: 38_500_000 },
      ] };
    },
  };
  // Thanksgiving 2026 (exchange closed): exact official close and change
  const closed = new RealProvider(official, null, undefined, () => new Date("2026-11-26T15:00:00Z"));
  const q = (await closed.getQuotes(["AAPL"])).AAPL;
  assert.equal(q.price, "355.58");
  assert.equal(q.prevClose, "354.07");
  assert.equal(q.volume, 38_500_000);
  assert.equal(q.dataType, "official-close");
  assert.equal(Number(q.changePct).toFixed(2), "0.43");

  // Regular session (Fri 10:00 ET): live IEX price, change vs official previous close
  const open = new RealProvider(official, null, undefined, () => new Date("2026-11-27T15:00:00Z"));
  const q2 = (await open.getQuotes(["AAPL"])).AAPL;
  assert.equal(q2.price, "231.5");
  assert.equal(q2.prevClose, "355.58");
  assert.equal(q2.dataType, "realtime");

  // 10 minutes after the bell the consolidated bar isn't final yet → keep live IEX figures
  const justClosed = new RealProvider(official, null, undefined, () => new Date("2026-11-25T21:10:00Z"));
  const q3 = (await justClosed.getQuotes(["AAPL"])).AAPL;
  assert.equal(q3.dataType, "realtime");
});

test("quotes survive a transient API error, use Finnhub's newer live print, and date half-day closes correctly", async () => {
  let calls = 0;
  const flaky = { ...fakeAlpaca, async dailyBarsMulti() { return {}; }, async snapshots(s: string[]) { calls++; if (calls === 2) throw new Error("503"); return fakeAlpaca.snapshots(s); } };
  const p = new RealProvider(flaky, null, undefined, () => new Date("2026-11-28T15:00:00Z"));
  assert.equal((await p.getQuotes(["AAPL"])).AAPL.price, "231.5");
  calls = 1; // next call fails once, then the retry succeeds
  assert.equal((await p.getQuotes(["AAPL"])).AAPL.price, "231.5");
  const dead = { ...flaky, async snapshots() { throw new Error("down"); } };
  (p as any).alpaca = dead;
  assert.equal((await p.getQuotes(["AAPL"])).AAPL.price, "231.5", "falls back to the last good quote instead of blank");

  // Regular session: Finnhub's consolidated print is newer than the IEX trade → it wins
  const fh: any = { limiter: new RateLimiter(55), async quote() { return { c: 232.1, t: Date.parse("2026-11-24T15:31:00Z") / 1000 }; } };
  const live = new RealProvider({ ...fakeAlpaca, async dailyBarsMulti() { return {}; } }, fh, undefined, () => new Date("2026-11-24T15:31:05Z"));
  const lq = (await live.getQuotes(["AAPL"])).AAPL;
  assert.equal(lq.price, "232.1");
  assert.match(lq.sourceLabel, /Finnhub real-time/);

  // Day after Thanksgiving closes at 1:00 PM ET → official-close timestamp is 18:00 UTC
  const half = new RealProvider({ ...fakeAlpaca, async dailyBarsMulti() { return { AAPL: [
    { t: "2026-11-25T05:00:00Z", o: 1, h: 1, l: 1, c: 355.58, v: 1 }, { t: "2026-11-27T05:00:00Z", o: 358.21, h: 359.5, l: 355.64, c: 358.54, v: 2 },
  ] }; } }, null, undefined, () => new Date("2026-11-28T15:00:00Z"));
  const hq = (await half.getQuotes(["AAPL"])).AAPL;
  assert.equal(hq.price, "358.54");
  assert.equal(hq.asOf, "2026-11-27T18:00:00.000Z");
});

test("currencies: an ADR's 52-week range is in USD from its own bars; fundamentals keep the home currency; market cap is converted", async () => {
  const { reportingCurrency } = await import("../src/market/real.js");
  // HDB-like: US price $28.53; Finnhub describes the Indian parent (INR, home shares)
  const bars = Array.from({ length: 260 }, (_, i) => ({ t: new Date(Date.UTC(2025, 10, 1) + i * 864e5).toISOString(), o: 25, h: 25 + (i % 50) / 10, l: 24 - (i % 30) / 10, c: 25, v: 1_000_000 + i }));
  const alpaca = { ...fakeAlpaca,
    async snapshots(s: string[]) { return s.includes("HDB") ? { HDB: { latestTrade: { t: "2026-11-27T20:59:00Z", p: 28.53, s: 100 }, latestQuote: { t: "2026-11-27T20:59:00Z", ap: 28.54, bp: 28.52, as: 1, bs: 1 }, dailyBar: { t: "2026-11-27T05:00:00Z", o: 28.4, h: 28.7, l: 28.2, c: 28.53, v: 10_242_064 }, prevDailyBar: { t: "2026-11-26T05:00:00Z", o: 28.3, h: 28.5, l: 28.1, c: 28.36, v: 9_000_000 } } } : {}; },
    async dailyBarsMulti(_s: string[], days = 10) { return days > 100 ? { HDB: bars } : {}; },
  };
  const finnhub: any = {
    limiter: new RateLimiter(55),
    async profile() { return { name: "HDFC Bank Ltd", currency: "INR", exchange: "NATIONAL STOCK EXCHANGE OF INDIA", marketCapitalization: 13_229_000, shareOutstanding: 15_432.29, finnhubIndustry: "Banking" }; },
    async metrics() { return { metric: { "52WeekHigh": 1017.5, "52WeekLow": 669.2, epsTTM: 51.93, peTTM: 16.7, revenuePerShareTTM: 277.7, netProfitMarginTTM: 32.49 } }; },
    async earnings() { return []; }, async recommendation() { return []; },
    async financialsReported() { return { data: [{ year: 2026, quarter: 0, form: "20-F", endDate: "2026-03-31", report: { ic: [{ concept: "Revenues", label: "Revenue", unit: "INR", value: 4.2e12 }], bs: [], cf: [] } }] }; },
  };
  const p = new RealProvider(alpaca, finnhub, undefined, () => new Date("2026-11-28T15:00:00Z"));
  p.fxToUsd = async (c) => (c === "INR" ? 0.0107538445 : null);
  await p.getQuotes(["HDB"]); await new Promise((r) => setTimeout(r, 20)); // 52-week stats warm in the background
  const q = (await p.getQuotes(["HDB"])).HDB;
  assert.ok(+q.week52High < 40 && +q.week52Low > 15, `52W must be in USD for this listing, got ${q.week52Low}–${q.week52High}`);
  assert.equal(q.currency, "USD");
  const f = (await p.getFundamentals("HDB"))!;
  assert.equal(f.currency, "INR"); assert.equal(f.perHomeShare, true);
  assert.equal(Math.round(+f.marketCap / 1e9), 142, "₹13.23 lakh crore ≈ $142B, not $28.53 × home shares ($440B)");
  assert.equal(reportingCurrency([{ report: { ic: [{ unit: "JPY/shares" }] } }]), "JPY");
});

test("currencies: stale filings are ignored, secondary-listing currency is corrected, mislabelled market caps are caught", async () => {
  const { reportingCurrency, pickForeignMarketCap, COUNTRY_CURRENCY, REPORTING_CURRENCY } = await import("../src/market/real.js");
  assert.equal(REPORTING_CURRENCY.BABA, "CNY"); assert.equal(REPORTING_CURRENCY.TCOM, "CNY");
  const { normaliseStatements } = await import("../src/market/finnhub.js");
  // Alibaba: a lone FY2011 USD filing must not decide the currency, nor show as the latest statement
  const stale = [{ year: 2011, endDate: "2011-12-31", report: { ic: [{ concept: "Revenues", unit: "USD", value: 1 }], bs: [], cf: [] } }] as any;
  assert.equal(reportingCurrency(stale), null);
  assert.equal(normaliseStatements(stale).income.length, 0);
  assert.equal(COUNTRY_CURRENCY.CN, "CNY");
  // Newest recent filing wins over an older one in another currency
  const y = new Date().getUTCFullYear();
  assert.equal(reportingCurrency([{ year: y - 2, report: { ic: [{ unit: "USD" }] } }, { year: y - 1, report: { ic: [{ unit: "EUR" }] } }]), "EUR");
  // PDD: provider's "CNY" 134B is really USD; reference P/E × net income ≈ $112B → keep it as USD
  assert.equal(pickForeignMarketCap(134e9, 0.1395, 112e9), 134e9);
  // JD: genuine CNY 261B → $36.5B; reference ≈ $29B → convert
  assert.equal(Math.round(pickForeignMarketCap(261e9, 0.1398, 29e9)! / 1e9), 36);
  // No reference: convert as labelled
  assert.equal(Math.round(pickForeignMarketCap(12.7e12, 0.01136, null)! / 1e9), 144);
});
