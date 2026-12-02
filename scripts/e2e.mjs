// End-to-end smoke test of every VirtuaQuest feature through the public HTTP API.
// Usage: node scripts/e2e.mjs [baseUrl]   (default http://localhost:4300 — use a throwaway server + database!)
// It registers fresh users, trades, and creates competitions/markets, so never point it at production.
const BASE = (process.argv[2] ?? "http://localhost:4300").replace(/\/$/, "") + "/api";
const results = [];
let token = null, teacherToken = null;
const uid = () => Math.random().toString(36).slice(2, 10);

async function call(method, path, body, opts = {}) {
  const headers = { "Content-Type": "application/json" };
  const t = opts.token === undefined ? token : opts.token;
  if (t) headers.Authorization = `Bearer ${t}`;
  if (opts.idem) headers["Idempotency-Key"] = opts.idem;
  if (opts.account) headers["X-Account-Id"] = opts.account;
  const r = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let data = null; try { data = await r.json(); } catch { /* empty */ }
  return { status: r.status, data };
}
async function check(area, name, fn) {
  const t0 = Date.now();
  try { const detail = await fn(); results.push({ area, name, ok: true, ms: Date.now() - t0, detail: detail ?? "" }); }
  catch (e) { results.push({ area, name, ok: false, ms: Date.now() - t0, detail: e.message }); }
}
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };
const ok = async (method, path, body, opts) => { const r = await call(method, path, body, opts); expect(r.status >= 200 && r.status < 300, `${method} ${path} → ${r.status} ${JSON.stringify(r.data)?.slice(0, 200)}`); return r.data; };

// ─────────────── Health & auth ───────────────
await check("Platform", "health check", async () => { const d = await ok("GET", "/health"); return `${d.providers[0].mode} mode`; });
const email = `e2e-${uid()}@example.com`, pw = "Str0ng-pass-phrase!";
await check("Auth", "weak password rejected", async () => { const r = await call("POST", "/auth/register", { email: `w-${uid()}@example.com`, password: "123", displayName: "W" }); expect(r.status === 400, `got ${r.status}`); });
await check("Auth", "register", async () => { const d = await ok("POST", "/auth/register", { email, password: pw, displayName: "E2E Tester" }); token = d.token; expect(token, "no token"); });
await check("Auth", "duplicate email rejected", async () => { const r = await call("POST", "/auth/register", { email, password: pw, displayName: "X" }); expect(r.status === 409 || r.status === 400, `got ${r.status}`); });
await check("Auth", "wrong password rejected", async () => { const r = await call("POST", "/auth/login", { email, password: "nope-nope-nope" }, { token: null }); expect(r.status === 401, `got ${r.status}`); });
await check("Auth", "login", async () => { const d = await ok("POST", "/auth/login", { email, password: pw }, { token: null }); token = d.token; });
await check("Auth", "unauthenticated request blocked", async () => { const r = await call("GET", "/portfolio", undefined, { token: null }); expect(r.status === 401, `got ${r.status}`); });
await check("Auth", "profile (me) + update", async () => { const d = await ok("GET", "/me"); await ok("PATCH", "/me", { displayName: "E2E Tester 2" }); return d.email; });
await check("Auth", "forgot password (no account enumeration)", async () => { const a = await call("POST", "/auth/forgot", { email: "nobody-" + uid() + "@example.com" }, { token: null }); expect(a.status === 200, `got ${a.status}`); });
await check("Auth", "change password", async () => { await ok("POST", "/auth/change-password", { currentPassword: pw, newPassword: pw + "2" }); const d = await ok("POST", "/auth/login", { email, password: pw + "2" }, { token: null }); token = d.token; });

// ─────────────── Market data ───────────────
for (const [name, path] of [["session", "/market/session"], ["meta", "/market/meta"], ["providers", "/market/providers"], ["securities", "/market/securities"], ["overview", "/market/overview"], ["news", "/market/news"]])
  await check("Market data", name, async () => { const d = await ok("GET", path); return Array.isArray(d) ? `${d.length} items` : ""; });
await check("Market data", "quote AAPL", async () => { const d = await ok("GET", "/market/quote/AAPL"); expect(+d.price > 0, "no price"); return `$${d.price} (${d.dataType})`; });
await check("Market data", "batch quotes", async () => { const d = await ok("GET", "/market/quotes?symbols=AAPL,MSFT,SPY"); expect(Object.keys(d).length === 3, `got ${Object.keys(d)}`); });
await check("Market data", "history (1D, 1M, 1Y)", async () => { for (const r of ["1D", "1M", "1Y"]) { const d = await ok("GET", `/market/history/AAPL?range=${r}`); expect(d.bars.length > 0, `no bars ${r}`); } });
await check("Market data", "fundamentals", async () => { const d = await ok("GET", "/market/fundamentals/AAPL"); return `mcap ${d.marketCap}`; });
await check("Market data", "search", async () => { const d = await ok("GET", "/market/search?q=micro"); expect(d.length > 0, "no hits"); return d.slice(0, 3).map((x) => x.symbol).join(","); });
await check("Market data", "unknown symbol → 404", async () => { const r = await call("GET", "/market/quote/ZZZZZZ"); expect(r.status === 404, `got ${r.status}`); });
await check("Global", "world markets", async () => { const d = await ok("GET", "/market/world"); return d.available ? `${d.markets.length} markets` : `unavailable: ${d.reason}`; });
await check("Global", "crypto board", async () => { const d = await ok("GET", "/market/crypto"); expect(d.coins.length > 0, "no coins"); return `${d.coins.length} coins, BTC $${d.coins.find((c) => c.symbol === "BTC-USD")?.price}`; });
await check("Global", "option expirations", async () => { const d = await ok("GET", "/options/expirations/AAPL"); expect(d.expirations.length > 3, "too few"); return `${d.expirations.length} expirations`; });
let contract = null;
await check("Global", "option chain", async () => { const d = await ok("GET", "/options/chain/AAPL"); expect(d.rows.length > 5, "few strikes"); const atm = d.rows.find((r) => r.strike >= d.underlyingPrice && r.call); contract = atm.call; return `${d.rows.length} strikes, ATM ${atm.strike} call ask ${atm.call.ask}`; });

// ─────────────── Trading engine ───────────────
let acct = null;
// Outside US market hours stock orders wait for the open (by design), so the fill/sell/stop checks use
// 24/7 crypto instead and the US market order is checked for being queued.
const usOpen = (await call("GET", "/market/quote/AAPL")).data?.marketOpen !== false;
const SYM = usOpen ? "AAPL" : "BTC-USD", BUY_QTY = usOpen ? 10 : "0.02", SELL_QTY = usOpen ? 4 : "0.008", ONE = usOpen ? 1 : "0.001";
await check("Trading", "trading config + starting cash", async () => { const c = await ok("GET", "/trading/config"); const p = await ok("GET", "/portfolio"); acct = p.account.id; expect(p.totals.cash === "100000.00", `cash ${p.totals.cash}`); return Object.keys(c).join(","); });
await check("Trading", "market buy fills", async () => { const d = await ok("POST", "/orders", { symbol: SYM, side: "buy", type: "market", quantity: BUY_QTY }, { idem: uid() }); expect(d.order.status === "filled", d.order.status + " " + d.order.reject_reason); return `${SYM} @ ${d.order.avg_fill_price}`; });
if (!usOpen) await check("Trading", "US market order queues while NYSE is closed", async () => { const d = await ok("POST", "/orders", { symbol: "AAPL", side: "buy", type: "market", quantity: 1 }, { idem: uid() }); expect(d.order.status === "open", d.order.status); await ok("DELETE", `/orders/${d.order.id}`); return "queued, then cancelled"; });
await check("Trading", "idempotency: same key → same order", async () => { const k = uid(); const a = await ok("POST", "/orders", { symbol: "MSFT", side: "buy", type: "market", quantity: 1 }, { idem: k }); const b = await ok("POST", "/orders", { symbol: "MSFT", side: "buy", type: "market", quantity: 1 }, { idem: k }); expect(a.order.id === b.order.id && b.duplicate, "duplicated!"); });
await check("Trading", "missing idempotency key rejected", async () => { const r = await call("POST", "/orders", { symbol: "AAPL", side: "buy", type: "market", quantity: 1 }); expect(r.status === 400, `got ${r.status}`); });
let limitId = null;
await check("Trading", "limit buy below market rests, then cancel", async () => { const q = await ok("GET", "/market/quote/AAPL"); const d = await ok("POST", "/orders", { symbol: "AAPL", side: "buy", type: "limit", quantity: 5, limitPrice: (q.price * 0.8).toFixed(2) }, { idem: uid() }); limitId = d.order.id; expect(d.order.status === "open", d.order.status); const c = await ok("DELETE", `/orders/${limitId}`); expect(c.status === "cancelled", c.status); });
await check("Trading", "stop, stop-limit, trailing, take-profit accepted", async () => {
  const q = await ok("GET", `/market/quote/${SYM}`); const p = +q.price; const out = []; const dp = p > 1000 ? 2 : 2;
  for (const body of [{ type: "stop", stopPrice: (p * 0.9).toFixed(2) }, { type: "stop_limit", stopPrice: (p * 0.9).toFixed(2), limitPrice: (p * 0.89).toFixed(2) }, { type: "trailing_stop", trailPercent: "5" }, { type: "take_profit", limitPrice: (p * 1.2).toFixed(2) }]) {
    const d = await ok("POST", "/orders", { symbol: SYM, side: "sell", quantity: ONE, ...body }, { idem: uid() }); out.push(`${body.type}:${d.order.status}`); await call("DELETE", `/orders/${d.order.id}`);
  }
  return out.join(" ");
});
await check("Trading", "invalid stop rejected (sell stop above price)", async () => { const q = await ok("GET", "/market/quote/AAPL"); const r = await call("POST", "/orders", { symbol: "AAPL", side: "sell", type: "stop", quantity: 1, stopPrice: (q.price * 1.5).toFixed(2) }, { idem: uid() }); expect(r.status === 400, `got ${r.status}`); });
await check("Trading", "oversell rejected (no shorting)", async () => { const d = await ok("POST", "/orders", { symbol: "AAPL", side: "sell", type: "market", quantity: 100000 }, { idem: uid() }).catch((e) => ({ order: { status: "rejected", reject_reason: e.message } })); expect(d.order.status === "rejected", d.order.status); });
await check("Trading", "insufficient buying power rejected", async () => { const r = await call("POST", "/orders", { symbol: "AAPL", side: "buy", type: "market", quantity: 900000 }, { idem: uid() }); expect(r.status === 422 || r.data?.order?.status === "rejected", `got ${r.status}`); });
await check("Trading", "fractional shares rejected for stocks", async () => { const r = await call("POST", "/orders", { symbol: "AAPL", side: "buy", type: "market", quantity: "1.5" }, { idem: uid() }); expect(r.status === 400, `got ${r.status}`); });
await check("Trading", "index not tradable", async () => { const r = await call("POST", "/orders", { symbol: "^GSPC", side: "buy", type: "market", quantity: 1 }, { idem: uid() }); expect(r.status === 400 || r.data?.order?.status === "rejected", `got ${r.status}`); });
await check("Trading", "sell part of position", async () => { const d = await ok("POST", "/orders", { symbol: SYM, side: "sell", type: "market", quantity: SELL_QTY }, { idem: uid() }); expect(d.order.status === "filled", d.order.status); return `${SYM} ${SELL_QTY}`; });
await check("Trading", "crypto fractional buy (0.01 BTC)", async () => { const d = await ok("POST", "/orders", { symbol: "BTC-USD", side: "buy", type: "market", quantity: "0.01" }, { idem: uid() }); expect(d.order.status === "filled", `${d.order.status} ${d.order.reject_reason ?? ""}`); return `@ ${d.order.avg_fill_price}`; });
await check("Trading", "option contract buy", async () => { expect(contract, "no contract from chain"); const d = await ok("POST", "/orders", { symbol: contract.symbol, side: "buy", type: "limit", quantity: 1, limitPrice: (contract.ask * 1.05 + 0.05).toFixed(2) }, { idem: uid() }); expect(["filled", "open"].includes(d.order.status), `${d.order.status} ${d.order.reject_reason ?? ""}`); return `${contract.symbol} ${d.order.status} @ ${d.order.avg_fill_price ?? "-"}`; });
await check("Trading", "world stock (London) order", async () => { const w = await ok("GET", "/market/world"); if (!w.available) return "skipped (world markets need live mode)"; const d = await ok("POST", "/orders", { symbol: "HSBA.L", side: "buy", type: "market", quantity: 10 }, { idem: uid() }); return `${d.order.status}${d.order.status === "open" ? " (London closed — waits for open)" : ""}`; });
await check("Trading", "orders + fills lists", async () => { const o = await ok("GET", "/orders"); const f = await ok("GET", "/fills"); return `${o.length} orders, ${f.length} fills`; });
await check("Trading", "ledger replay verifies", async () => { const v = await ok("GET", "/ledger/verify"); expect(v.ok, JSON.stringify(v)); await ok("GET", "/ledger"); return `${v.entries} entries`; });
await check("Trading", "corporate actions list", async () => { await ok("GET", "/corporate-actions"); });

// ─────────────── Portfolio & analytics ───────────────
await check("Portfolio", "summary values every asset class in USD", async () => { const p = await ok("GET", "/portfolio"); const classes = [...new Set(p.positions.map((x) => x.assetClass))]; expect(classes.includes("crypto") && (classes.includes("option") || !usOpen), `classes ${classes}`); return `equity $${p.totals.equity}, classes ${classes.join("/")}`; });
for (const p of ["/portfolio/history", "/portfolio/benchmark", "/portfolio/contributions", "/analytics/dna"]) await check("Portfolio", p, async () => { await ok("GET", p); });
await check("Portfolio", "reset account (archives old, new $100k)", async () => { const r = await ok("POST", "/accounts/reset", { startingCash: 100000 }); const p = await ok("GET", "/portfolio", undefined, { account: r.accountId }); expect(p.totals.cash === "100000.00", p.totals.cash); return "fresh account"; });

// ─────────────── Watchlists, layouts, screener, notifications ───────────────
await check("Tools", "watchlist create/update/delete", async () => { const w = await ok("POST", "/watchlists", { name: "E2E", symbols: ["AAPL"] }); await ok("PUT", `/watchlists/${w.id}`, { symbols: ["AAPL", "MSFT", "BTC-USD"] }); const all = await ok("GET", "/watchlists"); await ok("DELETE", `/watchlists/${w.id}`); return `${all.find((x) => x.id === w.id)?.symbols.join(",")}`; });
await check("Tools", "chart layout save/delete", async () => { const l = await ok("POST", "/layouts", { name: "E2E", symbol: "AAPL", layout: { tiles: [] } }); await ok("GET", "/layouts"); await ok("DELETE", `/layouts/${l.id}`); });
await check("Tools", "screener run + saved screen", async () => { const d = await ok("POST", "/screener/run", { sort: "marketCap" }); const s = await ok("POST", "/screener/saved", { name: "E2E", filters: { priceMin: 10 } }); await ok("GET", "/screener/saved"); await ok("DELETE", `/screener/saved/${s.id}`); return `${(d.rows ?? d).length ?? "?"} rows`; });
await check("Tools", "notifications + mark read", async () => { const n = await ok("GET", "/notifications"); await ok("POST", "/notifications/read"); return `${(n.items ?? n).length ?? "?"} notifications`; });

// ─────────────── AI mentor ───────────────
await check("Mentor", "status + ask + history", async () => { const s = await ok("GET", "/mentor/status"); const a = await ok("POST", "/mentor/ask", { question: "How diversified is my portfolio?" }); expect((a.content ?? "").length > 50, "empty answer"); await ok("GET", "/mentor/history"); await ok("DELETE", "/mentor/history"); return `${a.mode} mode · ${a.content.split(/\r?\n/).find((x) => x.startsWith("- "))?.slice(2, 70)}…`; });

// ─────────────── Learn ───────────────
await check("Learn", "courses, lesson, complete, quiz", async () => {
  const cs = await ok("GET", "/learn/courses"); const c = cs[0]; const l = c.lessons[0];
  await ok("GET", `/learn/lessons/${l.id}`); await ok("POST", `/learn/lessons/${l.id}/complete`);
  const qid = c.quiz?.id ?? c.quizId; const q = await ok("GET", `/learn/quizzes/${qid}`);
  const r = await ok("POST", `/learn/quizzes/${qid}/submit`, { answers: q.questions.map(() => 0) });
  for (const p of ["/learn/progress", "/learn/certificates", "/learn/challenges", "/learn/recommendations"]) await ok("GET", p);
  return `${cs.length} courses · quiz score ${r.scorePct ?? r.score ?? "?"}`;
});

// ─────────────── Virtual exchange (fictional companies) ───────────────
await check("Virtual exchange", "markets, create company, trade, leaderboard", async () => {
  await ok("GET", "/virtual/meta"); const ms = await ok("GET", "/virtual/markets"); const m = ms[0]; expect(m, "no market");
  const detail = await ok("GET", `/virtual/markets/${m.id}`);
  const t = ("E" + uid().replace(/[^a-z]/g, "").toUpperCase() + "ZZZ").slice(0, 4);
  const c = await ok("POST", `/virtual/markets/${m.id}/companies`, { name: "E2E Robotics", ticker: t, industry: "Technology", initialValuation: 50_000_000, sharesOutstanding: 1_000_000 });
  const cid = c.id ?? c.company?.id; await ok("GET", `/virtual/companies/${cid}`);
  const other = detail.companies.find((x) => x.status === "listed" && x.id !== cid) ?? { id: cid };
  const o = await ok("POST", `/virtual/markets/${m.id}/orders`, { companyId: other.id, side: "buy", type: "limit", quantity: 10, price: 1 }, { idem: uid() });
  const oid = o.order?.id; if (oid && ["open", "partial"].includes(o.order.status)) await ok("DELETE", `/virtual/orders/${oid}`);
  await ok("GET", `/virtual/markets/${m.id}/leaderboard`);
  return `${ms.length} market(s), listed ${t}, order ${o.order?.status}`;
});

// ─────────────── Teacher: institutions, competitions, scenario events ───────────────
await check("Classrooms", "teacher registers, creates class, student joins", async () => {
  const d = await ok("POST", "/auth/register", { email: `t-${uid()}@example.com`, password: pw, displayName: "E2E Teacher", role: "teacher" }, { token: null }); teacherToken = d.token;
  const i = await ok("POST", "/institutions", { name: "E2E Academy", kind: "school" }, { token: teacherToken });
  await ok("POST", "/institutions/join", { code: i.joinCode });
  const det = await ok("GET", `/institutions/${i.id}`, undefined, { token: teacherToken }); await ok("GET", "/institutions");
  return `${det.members.length} members`;
});
await check("Competitions", "create, join, trade in competition account, standings", async () => {
  const c = await ok("POST", "/competitions", { name: "E2E Cup", startingCash: 50000, endsAt: new Date(Date.now() + 7 * 864e5).toISOString() }, { token: teacherToken });
  const j = await ok("POST", "/competitions/join", { code: c.joinCode });
  const d = await ok("POST", "/orders", { symbol: "MSFT", side: "buy", type: "market", quantity: 3 }, { idem: uid(), account: j.accountId });
  expect(d.order.account_id === j.accountId, "order went to wrong account");
  const s = await ok("GET", `/competitions/${c.id}`); await ok("GET", "/competitions");
  return `${s.standings.length} participant(s), rank 1 $${s.standings[0]?.equity}`;
});
await check("Competitions", "account isolation: can't use someone else's account", async () => { const r = await call("GET", "/portfolio", undefined, { token: teacherToken, account: acct }); expect(r.status === 403 || r.status === 404, `got ${r.status}`); });
await check("Classrooms", "student can't trigger scenario events", async () => { const ms = await ok("GET", "/virtual/markets"); const r = await call("POST", `/virtual/markets/${ms[0].id}/events`, { template: "earnings_beat" }); expect(r.status === 403, `got ${r.status}`); });
await check("Leaderboard", "global leaderboard", async () => { const d = await ok("GET", "/leaderboard"); return Object.keys(d).join(","); });

// ─────────────── MERIDIAN engine ───────────────
await check("MERIDIAN", "engine status", async () => { const d = await ok("GET", "/meridian/status"); expect(d.engineAvailable, "engine not built"); });
await check("MERIDIAN", "playground: crossing orders match", async () => { const d = await ok("POST", "/meridian/playground", { impl: "ladder", orders: [{ side: "sell", type: "limit", price: 100, qty: 10, owner: 1 }, { side: "buy", type: "limit", price: 101, qty: 4, owner: 2 }] }); const tr = d.steps.flatMap((x) => x.trades); expect(tr.length === 1, JSON.stringify(d).slice(0, 200)); return `trade ${tr[0].qty ?? tr[0].quantity} @ ${tr[0].price}`; });
await check("MERIDIAN", "self-trade prevention", async () => { const d = await ok("POST", "/meridian/playground", { orders: [{ side: "sell", price: 100, qty: 10, owner: 7 }, { side: "buy", price: 100, qty: 10, owner: 7 }] }); expect(d.steps.flatMap((x) => x.trades).length === 0, "self-trade executed"); return `${d.steps[1].stpCancelled.length} cancelled by STP`; });
await check("MERIDIAN", "order book depth (any price scale)", async () => { for (const s of ["AAPL", "BTC-USD"]) { const d = await ok("GET", `/meridian/book/${s}?levels=5`); expect(d.bids.length === 5 && d.asks.length === 5 && d.bids[0].price < d.asks[0].price, `${s} bad book`); } });
await check("Stress Lab", "benchmark 10k orders × 3 books", async () => { const d = await ok("POST", "/meridian/bench", { orders: 10000, repeat: 1 }); await ok("GET", "/meridian/runs"); expect(d.results.every((x) => x.throughputPerSec > 0 && x.deterministic), "bad run"); return d.results.map((x) => `${x.impl} ${Math.round(x.throughputPerSec / 1000)}k/s`).join(" · "); });

// ─────────────── QuantLab ───────────────
await check("QuantLab", "backtest 3 strategies", async () => { const d = await ok("POST", "/quantlab/backtest", { symbol: "AAPL", range: "1Y", strategies: [{ type: "sma_cross", fast: 20, slow: 50 }, { type: "rsi", period: 14, buyBelow: 30, sellAbove: 70 }, { type: "buy_and_hold" }] }); expect(d.runs.length === 3, "runs"); return d.runs.map((r) => `${r.label}: ${r.metrics.totalReturnPct}% (Sharpe ${r.metrics.sharpe})`).join(" | "); });
await check("QuantLab", "strategies + info", async () => { await ok("GET", "/quantlab/strategies"); await ok("GET", "/quantlab/strategy-info"); });
await check("QuantLab", "market making (Avellaneda–Stoikov etc.)", async () => { const d = await ok("POST", "/quantlab/market-making", { symbol: "SPY", sessions: 5, steps: 500, regime: "calm" }); return Object.keys(d).slice(0, 4).join(","); });
await check("QuantLab", "stat arb pairs", async () => { const d = await ok("POST", "/quantlab/pairs", { a: "XOM", b: "CVX", range: "2Y" }); return `ADF p=${d.stats.adf.pValue.toFixed(3)}, half-life ${d.stats.halfLifeBars} bars, cointegrated=${d.stats.cointegrated}`; });
await check("QuantLab", "optimal execution", async () => { const d = await ok("POST", "/quantlab/execution", { symbol: "AAPL", shares: 100000, paths: 50 }); return Object.keys(d).slice(0, 4).join(","); });
await check("QuantLab", "regime detection (HMM)", async () => { const d = await ok("POST", "/quantlab/regimes", { symbol: "SPY", range: "2Y", states: 3 }); return Object.keys(d).slice(0, 4).join(","); });
await check("QuantLab", "strategy tournament create + enter", async () => { const ts = await ok("GET", "/quantlab/tournaments"); const t = await ok("POST", "/quantlab/tournaments", { name: "E2E Tournament", symbol: "SPY", range: "1Y" }, { token: teacherToken }); const tid = t.id ?? t.tournament?.id; await ok("POST", `/quantlab/tournaments/${tid}/enter`, { label: "SMA", strategy: { type: "sma_cross", fast: 10, slow: 30 } }); const d = await ok("GET", `/quantlab/tournaments/${tid}`); return `${ts.length} existing; entries ${(d.entries ?? d.standings ?? []).length}`; });

// ─────────────── Security ───────────────
await check("Security", "security headers", async () => { const r = await fetch(BASE.replace(/\/api$/, "/")); const csp = r.headers.get("content-security-policy") ?? ""; expect(csp.includes("default-src"), "no CSP"); expect(r.headers.get("x-content-type-options") === "nosniff", "no nosniff"); });
await check("Security", "unknown API route → 404 JSON", async () => { const r = await call("GET", "/does-not-exist"); expect(r.status === 404, `got ${r.status}`); });
await check("Auth", "logout invalidates token; logout-all", async () => { const t = token; await ok("POST", "/auth/logout"); const r = await call("GET", "/me", undefined, { token: t }); expect(r.status === 401, `token still valid: ${r.status}`); const d = await ok("POST", "/auth/login", { email, password: pw + "2" }, { token: null }); token = d.token; await ok("POST", "/auth/logout-all"); });

// ─────────────── Report ───────────────
const pass = results.filter((r) => r.ok).length;
let area = "";
for (const r of results) { if (r.area !== area) { area = r.area; console.log(`\n${area}`); } console.log(`  ${r.ok ? "PASS" : "FAIL"}  ${r.name}${r.detail ? `  —  ${r.detail}` : ""}`); }
console.log(`\n${pass}/${results.length} checks passed`);
process.exit(pass === results.length ? 0 : 1);
