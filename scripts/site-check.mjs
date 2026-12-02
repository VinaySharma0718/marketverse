// Full health check of a running VirtuaQuest site (local or live). Uses its own test account only.
// Usage: node scripts/site-check.mjs <origin> <account-file.json>   (account file is created if missing; keep it out of git)
import fs from "node:fs"; import crypto from "node:crypto";
const ORIGIN = process.argv[2].replace(/\/$/, ""); const B = ORIGIN + "/api";
const acctFile = new URL("./" + process.argv[3], import.meta.url);
const res = []; const mine = [];
const t0 = Date.now();
async function check(area, name, fn) { const s = Date.now(); try { const d = await fn(); res.push({ area, name, ok: true, d: d ?? "", ms: Date.now() - s }); } catch (e) { res.push({ area, name, ok: false, d: e.message, ms: Date.now() - s }); } }
const expect = (c, m) => { if (!c) throw new Error(m); };
let H = { "Content-Type": "application/json" };
async function call(method, p, body, extra = {}) { const r = await fetch(B + p, { method, headers: { ...H, ...extra }, body: body === undefined ? undefined : JSON.stringify(body) }); let d = null; try { d = await r.json(); } catch {} return { status: r.status, d }; }
const ok = async (m, p, b, x) => { const r = await call(m, p, b, x); expect(r.status >= 200 && r.status < 300, `${m} ${p} → ${r.status} ${JSON.stringify(r.d)?.slice(0, 160)}`); return r.d; };
const order = async (o) => { const r = await call("POST", "/orders", o, { "Idempotency-Key": crypto.randomUUID() }); const x = r.d?.order ?? r.d; if (x?.id) mine.push(x.id); return { http: r.status, ...x }; };

// ── Site & data ──
await check("Site", "web app served", async () => { const r = await fetch(ORIGIN + "/"); const t = await r.text(); expect(r.status === 200 && /assets\/index-[\w-]+\.js/.test(t), `status ${r.status}`); return t.match(/assets\/index-[\w-]+\.js/)[0]; });
await check("Site", "health: real data mode", async () => { const d = await ok("GET", "/health"); expect(d.providers[0].mode === "real", d.providers[0].mode); return d.providers[0].label.slice(0, 60); });
const Q = {};
for (const [s, cur, cls] of [["AAPL", "USD"], ["MSFT", "USD"], ["HDB", "USD"], ["HDFCBANK.NS", "INR"], ["7203.T", "JPY"], ["0700.HK", "HKD"], ["BARC.L", "GBP"], ["SAP.DE", "EUR"], ["BTC-USD", "USD"], ["ETH-USD", "USD"]])
  await check("Quotes", `${s} in ${cur}`, async () => { const q = await ok("GET", `/market/quote/${s}`); Q[s] = q; expect(+q.price > 0, "no price"); expect((q.currency ?? "USD") === cur, `currency ${q.currency}`); expect(q.marketOpen !== undefined, "no open/closed flag"); return `${q.price} ${q.currency ?? "USD"} · ${q.dataType} · ${q.marketOpen ? "open" : "closed"}`; });
await check("Quotes", "HDB 52-week range is in USD (not rupees)", async () => { const q = Q.HDB ?? await ok("GET", "/market/quote/HDB"); expect(+q.week52High > 0 && +q.week52High < 100, `52W high ${q.week52High}`); return `$${q.week52Low}–$${q.week52High}`; });
await check("Quotes", "index level (^GSPC)", async () => { const q = await ok("GET", "/market/quote/%5EGSPC"); expect(+q.price > 1000, q.price); return q.price; });
for (const [s, r] of [["AAPL", "1D"], ["AAPL", "1Y"], ["BTC-USD", "1D"], ["7203.T", "1M"], ["HDFCBANK.NS", "1Y"]])
  await check("History", `${s} ${r}`, async () => { const d = await ok("GET", `/market/history/${s}?range=${r}`); expect(d.bars.length > 5, `${d.bars.length} bars`); return `${d.bars.length} bars`; });
for (const [s, cur] of [["AAPL", "USD"], ["HDB", "INR"], ["BABA", "CNY"], ["TM", "JPY"]])
  await check("Fundamentals", `${s} reports in ${cur}`, async () => { const f = await ok("GET", `/market/fundamentals/${s}`); expect(f.currency === cur, `currency ${f.currency}`); expect(+f.marketCap > 1e9, `mcap ${f.marketCap}`); return `mcap $${(f.marketCap / 1e9).toFixed(0)}B`; });
await check("Global", "world markets board", async () => { const w = await ok("GET", "/market/world"); const open = w.markets.filter((m) => m.open).map((m) => m.name.split(" ")[0]); return `${w.markets.length} markets, open now: ${open.join(", ") || "none"}`; });
await check("Global", "crypto board", async () => { const d = await ok("GET", "/market/crypto"); expect(d.coins.length >= 5, "few coins"); return `${d.coins.length} coins`; });
await check("Global", "HDB ↔ HDFCBANK.NS cross-listing", async () => { const d = await ok("GET", "/market/cross-listing/HDB"); expect(d.ratio === 3, `ratio ${d.ratio}`); return `1 HDB = 3 shares, premium ${d.parity?.premiumPct?.toFixed?.(2) ?? "?"}%`; });
await check("Global", "search 'toyota'", async () => { const d = await ok("GET", "/market/search?q=toyota"); const arr = Array.isArray(d) ? d : d.results ?? []; expect(arr.length > 0, "no results"); return arr.slice(0, 3).map((x) => x.symbol).join(", "); });
let contract = null;
await check("Options", "next expiration is not expired", async () => { const d = await ok("GET", "/options/expirations/AAPL"); const ny = new Date(new Date().toLocaleString("en-US", { timeZone: "America/New_York" })); const today = `${ny.getFullYear()}-${String(ny.getMonth() + 1).padStart(2, "0")}-${String(ny.getDate()).padStart(2, "0")}`; expect(d.expirations[0] > today || (d.expirations[0] === today && ny.getHours() < 16), `first ${d.expirations[0]}`); return `${d.expirations.length} expirations, first ${d.expirations[0]}`; });
await check("Options", "AAPL chain", async () => { const d = await ok("GET", "/options/chain/AAPL"); const atm = d.rows.find((r) => r.strike >= d.underlyingPrice && r.call?.ask > 0); contract = atm.call; return `${d.rows.length} strikes, ${atm.strike} call ask ${atm.call.ask}`; });

// ── Account & trading (test account only) ──
let cred = fs.existsSync(acctFile) ? JSON.parse(fs.readFileSync(acctFile, "utf8")) : null;
await check("Account", "sign in test account", async () => {
  let r = cred ? await call("POST", "/auth/login", cred) : { status: 0 };
  if (r.status !== 200) {
    cred = { email: `vq-check-${crypto.randomBytes(4).toString("hex")}@example.com`, password: crypto.randomBytes(12).toString("base64url") + "A1!" };
    const reg = await call("POST", "/auth/register", { ...cred, displayName: "Site Check" }); expect(reg.status === 200 || reg.status === 201, `register ${reg.status} ${JSON.stringify(reg.d).slice(0, 120)}`);
    fs.writeFileSync(acctFile, JSON.stringify(cred)); r = await call("POST", "/auth/login", cred);
  }
  expect(r.status === 200 && r.d.token, `login ${r.status}`); H = { ...H, Authorization: `Bearer ${r.d.token}` }; return "ok";
});
await check("Trading", "crypto: buy 0.05 ETH, sell 0.02", async () => { const b = await order({ symbol: "ETH-USD", side: "buy", type: "market", quantity: "0.05" }); expect(b.status === "filled", `buy ${b.status} ${b.reject_reason ?? ""}`); const s = await order({ symbol: "ETH-USD", side: "sell", type: "market", quantity: "0.02" }); expect(s.status === "filled", `sell ${s.status}`); return `@ ${(+b.avg_fill_price).toFixed(2)} / ${(+s.avg_fill_price).toFixed(2)}`; });
await check("Trading", "crypto: buy 0.002 BTC, sell 0.001", async () => { const b = await order({ symbol: "BTC-USD", side: "buy", type: "market", quantity: "0.002" }); expect(b.status === "filled", `buy ${b.status}`); const s = await order({ symbol: "BTC-USD", side: "sell", type: "market", quantity: "0.001" }); expect(s.status === "filled", `sell ${s.status}`); return `@ ${(+b.avg_fill_price).toFixed(2)}`; });
await check("Trading", "world stock in an open market: buy then sell", async () => {
  const w = await ok("GET", "/market/world"); const m = w.markets.find((x) => x.open && x.stocks.some((s) => s.price));
  if (!m) return "skipped (no world market open right now)";
  const st = m.stocks.find((s) => s.price); const q = await ok("GET", `/market/quote/${encodeURIComponent(st.symbol)}`);
  const n = Math.max(1, Math.round(300 / (+q.price * +q.fxToUsd))); const b = await order({ symbol: st.symbol, side: "buy", type: "market", quantity: n });
  expect(["filled", "partially_filled"].includes(b.status), `buy ${b.status} ${b.reject_reason ?? ""}`);
  const s = await order({ symbol: st.symbol, side: "sell", type: "market", quantity: Math.max(1, Math.floor(+b.filled_qty / 2)) }); expect(["filled", "partially_filled"].includes(s.status), `sell ${s.status}`);
  return `${m.name}: ${st.symbol} ${b.filled_qty} @ ${b.avg_fill_price} ${q.currency}`;
});
await check("Trading", "US stock: fills if NYSE open, otherwise waits", async () => { const usOpen = (Q.AAPL ?? await ok("GET", "/market/quote/AAPL")).marketOpen; const b = await order({ symbol: "AAPL", side: "buy", type: "market", quantity: 1 }); expect(usOpen ? b.status === "filled" : b.status === "open", `${b.status} with NYSE ${usOpen ? "open" : "closed"}`); if (b.status === "filled") await order({ symbol: "AAPL", side: "sell", type: "market", quantity: 1 }); return usOpen ? `filled @ ${b.avg_fill_price}` : "waiting for the open (correct)"; });
await check("Trading", "option: limit order on real contract", async () => { expect(contract, "no contract"); const b = await order({ symbol: contract.symbol, side: "buy", type: "limit", quantity: 1, limitPrice: (contract.bid > 0 ? contract.bid : contract.ask * 0.5).toFixed(2) }); expect(["open", "filled"].includes(b.status), `${b.status} ${b.reject_reason ?? ""}`); return `${contract.symbol} ${b.status}`; });
await check("Trading", "limit buy rests and cancel releases cash", async () => { const before = (await ok("GET", "/portfolio")).totals.buyingPower; const b = await order({ symbol: "ETH-USD", side: "buy", type: "limit", quantity: "0.1", limitPrice: (+Q["ETH-USD"].price * 0.5).toFixed(2) }); expect(b.status === "open", b.status); await ok("DELETE", `/orders/${b.id}`); const after = (await ok("GET", "/portfolio")).totals.buyingPower; expect(Math.abs(after - before) < 0.01, `${before} → ${after}`); return "ok"; });
await check("Trading", "stop / trailing / take-profit accepted", async () => { const p = +Q["BTC-USD"].price; const out = []; for (const x of [{ type: "stop", stopPrice: (p * 0.8).toFixed(2) }, { type: "trailing_stop", trailPercent: "5" }, { type: "take_profit", limitPrice: (p * 1.3).toFixed(2) }]) { const o = await order({ symbol: "BTC-USD", side: "sell", quantity: "0.0003", ...x }); expect(o.status === "open", `${x.type} ${o.status} ${o.reject_reason ?? ""}`); out.push(x.type); } return out.join(", "); });
await check("Trading", "no shorting / no overspending", async () => { const a = await order({ symbol: "ETH-USD", side: "sell", type: "market", quantity: "1000" }); const b = await order({ symbol: "BTC-USD", side: "buy", type: "market", quantity: "100" }); expect([a.status, b.status].every((s) => s === "rejected" || s === undefined), `${a.status}/${b.status}`); return "both rejected"; });
await check("Trading", "cancel this check's waiting orders", async () => { const open = await ok("GET", "/orders?status=open"); let n = 0; for (const o of open) if (mine.includes(o.id)) { await ok("DELETE", `/orders/${o.id}`); n++; } return `${n} cancelled`; });
await check("Portfolio", "values in USD, ledger replays exactly", async () => { const p = await ok("GET", "/portfolio"); const v = await ok("GET", "/ledger/verify"); expect(v.ok, JSON.stringify(v).slice(0, 100)); expect(+p.totals.reservedCash < 0.01, `reserved ${p.totals.reservedCash}`); return `${p.positions.length} positions, equity $${p.totals.equity}, ${v.entries} ledger entries`; });
await check("Portfolio", "risk card sane (1/HHI ≤ positions)", async () => { const p = await ok("GET", "/portfolio"); expect(+p.risk.effectivePositions <= p.risk.positions + 0.01, `${p.risk.effectivePositions} > ${p.risk.positions}`); return `${p.risk.effectivePositions} of ${p.risk.positions}`; });

// ── Engine & labs ──
await check("Engine", "C++ order book BTC + AAPL", async () => { for (const s of ["BTC-USD", "AAPL"]) { const d = await ok("GET", `/meridian/book/${s}?levels=5`); expect(d.bids.length && d.asks.length, `${s} empty`); } return "ok"; });
await check("Labs", "QuantLab backtest AAPL 1Y", async () => { const d = await ok("POST", "/quantlab/backtest", { symbol: "AAPL", range: "1Y", strategies: [{ type: "sma_cross", fast: 20, slow: 50 }, { type: "buy_and_hold" }] }); return d.runs.map((r) => `${r.metrics.totalReturnPct}%`).join(" / "); });
await check("Labs", "regime detection SPY", async () => { await ok("POST", "/quantlab/regimes", { symbol: "SPY", range: "2Y", states: 3 }); return "ok"; });
await check("Labs", "AI mentor + Trading DNA", async () => { const m = await ok("POST", "/mentor/ask", { question: "What do I hold?" }); await ok("GET", "/analytics/dna"); return `${(m.content ?? "").length} chars (${m.mode})`; });
await check("Site", "still healthy after checks", async () => { await ok("GET", "/health"); return "200"; });

let area = "";
for (const r of res) { if (r.area !== area) { area = r.area; console.log(`\n${area}`); } console.log(`  ${r.ok ? "PASS" : "FAIL"}  ${r.name}${r.d ? "  —  " + r.d : ""}`); }
console.log(`\n${res.filter((r) => r.ok).length}/${res.length} checks passed on ${ORIGIN} in ${((Date.now() - t0) / 1000).toFixed(0)}s`);
