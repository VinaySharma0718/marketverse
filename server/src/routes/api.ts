import { Router, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import type { Services } from "../services.js";
import { all, get, run, tx } from "../db/db.js";
import { createSession, hashPassword, requireAuth, requireVerified, verifyPassword, passwordProblem, hashToken, issueAuthToken, consumeAuthToken, type AuthedRequest } from "../auth.js";
import { sendEmail } from "../lib/email.js";
import { AppError, bad, forbidden, notFound } from "../lib/errors.js";
import { uid, nowIso, shortCode } from "../lib/ids.js";
import { config } from "../config.js";
import { D, cents } from "../lib/money.js";
import { rsi, sma } from "../lib/indicators.js";
import { Mentor } from "../mentor/mentor.js";
import { LESSON_BY_PATTERN } from "../mentor/tools.js";
import { TEMPLATES } from "../virtual/events.js";
import { INDUSTRIES } from "../virtual/exchange.js";

type H = (req: AuthedRequest, res: Response) => Promise<unknown> | unknown;
const h = (fn: H) => (req: Request, res: Response, next: NextFunction) => Promise.resolve(fn(req as AuthedRequest, res)).then((r) => { if (!res.headersSent) res.json(r ?? { ok: true }); }).catch(next);
const parse = <T>(schema: z.ZodType<T>, v: unknown): T => { const p = schema.safeParse(v); if (!p.success) throw bad("invalid_request", "Invalid request", p.error.flatten()); return p.data; };
const isStaff = (role: string) => role === "teacher" || role === "admin";

export function apiRouter(svc: Services) {
  const r = Router();
  const auth = requireAuth(svc.db);
  const mentor = new Mentor(svc);
  const { db } = svc;

  // ───────────── Auth ─────────────
  const DUMMY_HASH = hashPassword("timing-equaliser-not-a-password");
  const sendVerification = async (userId: string, email: string) => {
    const t = issueAuthToken(db, userId, "verify", 48 * 3600_000);
    await sendEmail(email, "Verify your VirtuaQuest email", `Welcome to VirtuaQuest!\n\nConfirm your email address to start trading with your virtual portfolio:\n${config.appUrl}/verify?token=${t}\n\nThis link expires in 48 hours. If you didn't sign up, ignore this email.`);
  };
  const Register = z.object({ email: z.string().email().max(200), password: z.string().max(200), displayName: z.string().trim().min(1).max(60), role: z.enum(["student", "teacher"]).default("student"), startingCash: z.coerce.number().min(1000).max(10_000_000).optional() });
  r.post("/auth/register", h(async (req) => {
    const b = parse(Register, req.body);
    const email = b.email.toLowerCase().trim();
    const problem = passwordProblem(b.password, email); if (problem) throw bad("weak_password", problem);
    if (get(db, "SELECT 1 FROM users WHERE email = ?", email)) throw new AppError(409, "email_taken", "An account with this email already exists");
    const id = uid();
    tx(db, () => {
      run(db, "INSERT INTO users(id,email,display_name,password_hash,role,settings,created_at) VALUES (?,?,?,?,?,?,?)", id, email, b.displayName, hashPassword(b.password), b.role, JSON.stringify({ startingCash: String(b.startingCash ?? config.defaultStartingCash) }), nowIso());
      svc.engine.createAccount(id, String(b.startingCash ?? config.defaultStartingCash));
      run(db, "INSERT INTO watchlists(id,user_id,name,symbols,created_at) VALUES (?,?,?,?,?)", uid(), id, "My Watchlist", JSON.stringify(["AAPL", "MSFT", "NVDA", "SPY"]), nowIso());
    });
    await sendVerification(id, email).catch((e) => console.error("verification email", e));
    return { token: createSession(db, id), verificationRequired: config.requireEmailVerification };
  }));
  r.post("/auth/login", h((req) => {
    const b = parse(z.object({ email: z.string().max(200), password: z.string().max(200) }), req.body);
    const u = get(db, "SELECT * FROM users WHERE email = ?", b.email.toLowerCase().trim());
    const ok = verifyPassword(b.password, u?.password_hash ?? DUMMY_HASH); // constant work whether or not the user exists
    if (!u || !ok) throw new AppError(401, "invalid_credentials", "Incorrect email or password");
    return { token: createSession(db, u.id) };
  }));
  r.post("/auth/logout", auth, h((req) => { run(db, "DELETE FROM sessions WHERE token = ?", hashToken((req.headers.authorization ?? "").slice(7))); }));
  r.post("/auth/logout-all", auth, h((req) => { run(db, "DELETE FROM sessions WHERE user_id = ?", req.user.id); }));
  r.post("/auth/verify", h((req) => {
    const { token } = parse(z.object({ token: z.string().min(10).max(200) }), req.body);
    const userId = consumeAuthToken(db, token, "verify");
    run(db, "UPDATE users SET email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?", nowIso(), userId);
    return { verified: true };
  }));
  r.post("/auth/resend-verification", auth, h(async (req) => {
    if (req.user.email_verified_at) return { alreadyVerified: true };
    await sendVerification(req.user.id, req.user.email);
    return { sent: true };
  }));
  r.post("/auth/forgot", h(async (req) => {
    const { email } = parse(z.object({ email: z.string().email().max(200) }), req.body);
    const u = get(db, "SELECT id, email FROM users WHERE email = ?", email.toLowerCase().trim());
    if (u) {
      const t = issueAuthToken(db, u.id, "reset", 3600_000);
      await sendEmail(u.email, "Reset your VirtuaQuest password", `Someone (hopefully you) asked to reset your VirtuaQuest password.\n\nSet a new password here (valid for 1 hour):\n${config.appUrl}/reset?token=${t}\n\nIf this wasn't you, you can ignore this email — your password won't change.`).catch(() => {});
    }
    return { sent: true }; // same response whether or not the email exists
  }));
  r.post("/auth/reset", h((req) => {
    const b = parse(z.object({ token: z.string().min(10).max(200), password: z.string().max(200) }), req.body);
    const userId = consumeAuthToken(db, b.token, "reset");
    const u = get(db, "SELECT email FROM users WHERE id = ?", userId)!;
    const problem = passwordProblem(b.password, u.email); if (problem) throw bad("weak_password", problem);
    tx(db, () => {
      run(db, "UPDATE users SET password_hash = ?, email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?", hashPassword(b.password), nowIso(), userId);
      run(db, "DELETE FROM sessions WHERE user_id = ?", userId); // sign out everywhere
    });
    return { reset: true };
  }));
  r.post("/auth/change-password", auth, h((req) => {
    const b = parse(z.object({ currentPassword: z.string().max(200), newPassword: z.string().max(200) }), req.body);
    const u = get(db, "SELECT password_hash FROM users WHERE id = ?", req.user.id)!;
    if (!verifyPassword(b.currentPassword, u.password_hash)) throw new AppError(401, "invalid_credentials", "Current password is incorrect");
    const problem = passwordProblem(b.newPassword, req.user.email); if (problem) throw bad("weak_password", problem);
    const current = hashToken((req.headers.authorization ?? "").slice(7));
    tx(db, () => { run(db, "UPDATE users SET password_hash = ? WHERE id = ?", hashPassword(b.newPassword), req.user.id); run(db, "DELETE FROM sessions WHERE user_id = ? AND token != ?", req.user.id, current); });
    return { changed: true };
  }));
  r.get("/me", auth, h((req) => ({ ...req.user, emailVerified: !!req.user.email_verified_at, verificationRequired: config.requireEmailVerification, settings: JSON.parse(req.user.settings), accounts: all(db, "SELECT id, name, kind, competition_id, starting_cash, created_at FROM accounts WHERE user_id = ? ORDER BY created_at", req.user.id), activeAccountId: req.accountId })));
  r.patch("/me", auth, h((req) => {
    const b = parse(z.object({ displayName: z.string().min(1).max(60).optional(), settings: z.record(z.unknown()).optional() }), req.body);
    if (b.displayName) run(db, "UPDATE users SET display_name = ? WHERE id = ?", b.displayName, req.user.id);
    if (b.settings) run(db, "UPDATE users SET settings = ? WHERE id = ?", JSON.stringify({ ...JSON.parse(req.user.settings), ...b.settings }), req.user.id);
  }));
  /** Reset: opens a fresh primary account with new virtual capital (old account kept for audit). */
  r.post("/accounts/reset", auth, h((req) => {
    const b = parse(z.object({ startingCash: z.coerce.number().min(1000).max(10_000_000) }), req.body);
    return tx(db, () => {
      run(db, "UPDATE accounts SET kind = 'archived', name = name || ' (archived ' || ? || ')' WHERE user_id = ? AND kind = 'primary'", nowIso().slice(0, 10), req.user.id);
      for (const o of all(db, "SELECT id FROM orders WHERE account_id = ? AND status IN ('open','partially_filled')", req.accountId)) svc.engine.cancelOrder(req.accountId, o.id);
      return { accountId: svc.engine.createAccount(req.user.id, String(b.startingCash)) };
    });
  }));

  // ───────────── Market data ─────────────
  r.get("/market/session", h(() => svc.market.session()));
  r.get("/market/meta", h(() => ({ mode: svc.market.mode, session: svc.market.session(), providers: svc.market.providerInfo(), featured: svc.market.featured(), benchmark: svc.market.benchmark() })));
  r.get("/market/providers", h(() => ({ providers: svc.market.providerInfo(), mode: svc.market.mode, note: svc.market.isReal ? "Live market data from licensed APIs. Trading uses virtual money only." : "No market data API keys configured — showing clearly labelled simulated data." })));
  r.get("/market/securities", h(() => svc.market.securities()));
  r.get("/market/security/:symbol", h(async (req) => { const s = req.params.symbol.toUpperCase(); await svc.market.prepare(s).catch(() => {}); return svc.market.security(s) ?? (() => { throw notFound("Unknown symbol"); })(); }));
  r.get("/market/search", h(async (req) => {
    const q = String(req.query.q ?? "").trim(); if (!q) return [];
    const local = svc.market.search(q, 12);
    // World stocks (Yahoo search) — only when the query isn't already an exact local hit.
    const global = q.length >= 2 && !local.some((x: any) => x.symbol === q.toUpperCase()) ? await svc.market.searchGlobal(q) : [];
    const seen = new Set(local.map((x: any) => x.symbol));
    return [...local, ...global.filter((g) => !seen.has(g.symbol))].slice(0, 20);
  }));
  r.get("/market/world", h(() => svc.market.world()));
  r.get("/market/cross-listing/:symbol", h(async (req) => (await svc.market.crossListing(req.params.symbol.toUpperCase())) ?? { none: true }));
  r.get("/market/crypto", h(() => svc.market.cryptoBoard()));
  r.get("/options/expirations/:symbol", h(async (req) => ({ underlying: req.params.symbol.toUpperCase(), expirations: await svc.market.options.expirations(req.params.symbol.toUpperCase()) })));
  r.get("/options/chain/:symbol", h(async (req) => (await svc.market.options.chain(req.params.symbol.toUpperCase(), req.query.expiration ? String(req.query.expiration) : undefined)) ?? (() => { throw notFound("No option chain for this symbol"); })()));
  r.get("/market/quote/:symbol", h(async (req) => (await svc.market.quote(req.params.symbol.toUpperCase())) ?? (() => { throw notFound("No live quote for this symbol"); })()));
  r.get("/market/quotes", h((req) => svc.market.quotes(String(req.query.symbols ?? "").split(",").filter(Boolean).slice(0, 200).map((s) => s.toUpperCase()))));
  r.get("/market/history/:symbol", h(async (req) => (await svc.market.history(req.params.symbol.toUpperCase(), String(req.query.range ?? "6M"))) ?? (() => { throw notFound("No price history for this symbol"); })()));
  r.get("/market/fundamentals/:symbol", h(async (req) => (await svc.market.fundamentals(req.params.symbol.toUpperCase())) ?? (() => { throw notFound(svc.market.isReal && !config.finnhubKey ? "Fundamentals need FINNHUB_API_KEY" : "No fundamentals for this symbol"); })()));
  r.get("/market/news", h((req) => svc.market.news(req.query.symbol ? String(req.query.symbol).toUpperCase() : undefined, 30)));
  r.get("/market/overview", h(async () => {
    const f = svc.market.featured();
    const syms = [...f.indices, ...f.international, ...f.sectors, ...(f.volatility ? [f.volatility] : [])].map((x) => x.symbol);
    const [iq, movers, news] = await Promise.all([svc.market.quotes(syms), svc.market.movers(), svc.market.news(undefined, 10)]);
    const brief = (it: { symbol: string; name: string; proxyFor?: string; country?: string }) => { const q = iq[it.symbol]; return q && { symbol: it.symbol, name: it.name, proxyFor: it.proxyFor, country: it.country, price: q.price, change: q.change, changePct: q.changePct, volume: q.volume, dataType: q.dataType, asOf: q.asOf }; };
    let sectors: { sector: string; changePct: string; count: number; symbol?: string }[];
    if (f.sectors.length) sectors = f.sectors.map((s) => ({ sector: s.name, symbol: s.symbol, changePct: Number(iq[s.symbol]?.changePct ?? 0).toFixed(2), count: 1 }));
    else {
      const qs = await svc.market.quotes(f.watch); const by: Record<string, number[]> = {};
      for (const s of svc.market.securities()) if (s.asset_type === "equity" && qs[s.symbol]) (by[s.sector] ??= []).push(Number(qs[s.symbol].changePct));
      sectors = Object.entries(by).map(([sector, v]) => ({ sector, changePct: (v.reduce((a, b) => a + b, 0) / v.length).toFixed(2), count: v.length }));
    }
    const first = Object.values(iq)[0];
    return {
      asOf: nowIso(), mode: svc.market.mode, source: first?.sourceLabel ?? svc.market.provider.label, dataType: first?.dataType, session: svc.market.session(),
      indices: f.indices.map(brief).filter(Boolean), international: f.international.map(brief).filter(Boolean), volatility: f.volatility ? brief(f.volatility) : null,
      gainers: movers.gainers.slice(0, 8), losers: movers.losers.slice(0, 8), mostActive: movers.mostActive.slice(0, 8), moversSource: movers.source,
      sectors: sectors.sort((a, b) => Number(b.changePct) - Number(a.changePct)), news,
    };
  }));

  // ───────────── Screener ─────────────
  let screenCache: { at: number; rows: any[] } | null = null;
  const screenRows = async () => {
    if (screenCache && Date.now() - screenCache.at < 30_000) return screenCache.rows;
    const secs = svc.market.securities().filter((s: any) => s.tradable);
    const quotes = await svc.market.quotes(secs.map((s: any) => s.symbol));
    // Provider profile figures are in the company's listing currency.
    const curs = [...new Set(secs.map((s: any) => svc.market.real?.screenData(s.symbol).profile?.currency).filter((c: any) => c && c !== "USD"))] as string[];
    const fx = curs.length && svc.market.global ? await svc.market.global.fx.toUsd(curs).catch(() => ({} as Record<string, number>)) : {} as Record<string, number>;
    const rows = await Promise.all(secs.map(async (s: any) => {
      const q = quotes[s.symbol];
      let f: any = null;
      if (svc.market.real) {
        const d = svc.market.real.screenData(s.symbol); const m = d.metric;
        const cur = (d.profile?.currency ?? "USD").toUpperCase(); const rate = cur === "USD" ? 1 : fx[cur] ?? null;
        if (m || d.profile) f = { marketCap: d.profile?.marketCapitalization && rate ? d.profile.marketCapitalization * 1e6 * rate : null, peRatio: m?.peTTM ?? m?.peBasicExclExtraTTM ?? null, eps: cur === "USD" ? m?.epsTTM ?? null : null, dividendYield: m?.dividendYieldIndicatedAnnual ?? null, revenueGrowthYoY: m?.revenueGrowthTTMYoy ?? null, profitMargin: m?.netProfitMarginTTM ?? null, beta: m?.beta ?? null, sector: d.profile?.finnhubIndustry };
      } else f = await svc.market.fundamentals(s.symbol);
      const hst = await svc.market.history(s.symbol, "6M");
      const c = hst?.bars.map((b) => b.close) ?? [];
      const n = (v: any) => (v === null || v === undefined || v === "" || !isFinite(Number(v)) ? null : Number(v));
      return { symbol: s.symbol, name: s.name, sector: f?.sector ?? s.sector, industry: s.industry, assetType: s.asset_type, exchange: s.exchange, country: s.country,
        price: n(q?.price), changePct: n(q?.changePct), volume: q?.volume ?? 0, avgVolume: q?.avgVolume ?? 0,
        marketCap: n(f?.marketCap), pe: n(f?.peRatio), eps: n(f?.eps), dividendYield: n(f?.dividendYield), revenueGrowth: n(f?.revenueGrowthYoY), profitMargin: n(f?.profitMargin), beta: n(f?.beta),
        rsi14: c.length > 15 ? Number(rsi(c).at(-1)?.toFixed(1)) : null, aboveSma50: c.length > 50 ? c.at(-1)! > (sma(c, 50).at(-1) ?? 0) : null,
        dataType: q?.dataType };
    }));
    screenCache = { at: Date.now(), rows };
    return rows;
  };
  const Filters = z.object({
    sectors: z.array(z.string()).optional(), industries: z.array(z.string()).optional(), assetTypes: z.array(z.string()).optional(),
    marketCapMin: z.number().optional(), marketCapMax: z.number().optional(), priceMin: z.number().optional(), priceMax: z.number().optional(),
    changeMin: z.number().optional(), changeMax: z.number().optional(), volumeMin: z.number().optional(), peMin: z.number().optional(), peMax: z.number().optional(),
    epsMin: z.number().optional(), dividendMin: z.number().optional(), revenueGrowthMin: z.number().optional(), profitMarginMin: z.number().optional(),
    betaMin: z.number().optional(), betaMax: z.number().optional(), rsiMin: z.number().optional(), rsiMax: z.number().optional(), aboveSma50: z.boolean().optional(),
    sort: z.string().optional(), dir: z.enum(["asc", "desc"]).optional(),
  });
  r.post("/screener/run", h(async (req) => {
    const f = parse(Filters, req.body ?? {});
    const between = (v: number | null, lo?: number, hi?: number) => (lo === undefined || (v !== null && v >= lo)) && (hi === undefined || (v !== null && v <= hi));
    let rows = (await screenRows()).filter((x) =>
      (!f.sectors?.length || f.sectors.includes(x.sector)) && (!f.industries?.length || f.industries.includes(x.industry)) && (!f.assetTypes?.length || f.assetTypes.includes(x.assetType)) &&
      between(x.marketCap, f.marketCapMin, f.marketCapMax) && between(x.price, f.priceMin, f.priceMax) && between(x.changePct, f.changeMin, f.changeMax) && between(x.volume, f.volumeMin) &&
      between(x.pe, f.peMin, f.peMax) && between(x.eps, f.epsMin) && between(x.dividendYield, f.dividendMin) && between(x.revenueGrowth, f.revenueGrowthMin) && between(x.profitMargin, f.profitMarginMin) &&
      between(x.beta, f.betaMin, f.betaMax) && between(x.rsi14, f.rsiMin, f.rsiMax) && (f.aboveSma50 === undefined || x.aboveSma50 === f.aboveSma50));
    const key = (f.sort ?? "marketCap") as keyof (typeof rows)[number];
    rows = rows.sort((a: any, b: any) => ((a[key] ?? -Infinity) > (b[key] ?? -Infinity) ? 1 : -1) * (f.dir === "asc" ? 1 : -1));
    return { count: rows.length, rows, dataType: rows.find((r) => r.dataType)?.dataType, warming: svc.market.real?.warmingCount ?? 0, universe: svc.market.isReal ? "Featured large caps & ETFs (any US symbol can be traded and opened in Terminal)" : "Simulated universe", sectors: [...new Set((await screenRows()).map((x) => x.sector).filter(Boolean))].sort() };
  }));
  r.get("/screener/saved", auth, h((req) => all(db, "SELECT * FROM saved_screens WHERE user_id = ? ORDER BY created_at DESC", req.user.id).map((s) => ({ ...s, filters: JSON.parse(s.filters) }))));
  r.post("/screener/saved", auth, h((req) => { const b = parse(z.object({ name: z.string().min(1).max(60), filters: Filters }), req.body); const id = uid(); run(db, "INSERT INTO saved_screens(id,user_id,name,filters,created_at) VALUES (?,?,?,?,?)", id, req.user.id, b.name, JSON.stringify(b.filters), nowIso()); return { id }; }));
  r.delete("/screener/saved/:id", auth, h((req) => { run(db, "DELETE FROM saved_screens WHERE id = ? AND user_id = ?", req.params.id, req.user.id); }));

  // ───────────── Trading ─────────────
  r.post("/orders", auth, requireVerified, h(async (req, res) => {
    const key = String(req.headers["idempotency-key"] ?? req.body?.idempotencyKey ?? "");
    const result = await svc.engine.placeOrder(req.accountId, req.body, key);
    if (result.order.status === "rejected") res.status(422);
    else res.status(result.duplicate ? 200 : 201);
    return result;
  }));
  r.get("/orders", auth, h((req) => {
    const st = String(req.query.status ?? "");
    const where = st === "open" ? "AND status IN ('open','partially_filled','pending')" : st === "closed" ? "AND status NOT IN ('open','partially_filled','pending')" : "";
    return all(db, `SELECT * FROM orders WHERE account_id = ? ${where} ORDER BY created_at DESC LIMIT 300`, req.accountId);
  }));
  r.delete("/orders/:id", auth, h((req) => svc.engine.cancelOrder(req.accountId, req.params.id)));
  r.get("/fills", auth, h((req) => all(db, "SELECT * FROM fills WHERE account_id = ? ORDER BY executed_at DESC LIMIT 500", req.accountId)));
  r.get("/ledger", auth, h((req) => all(db, "SELECT * FROM ledger_entries WHERE account_id = ? ORDER BY seq DESC LIMIT 500", req.accountId)));
  r.get("/ledger/verify", auth, h((req) => svc.engine.verifyLedger(req.accountId)));
  r.get("/trading/config", h(() => ({ fees: config.fees, slippage: config.slippage, maxParticipation: config.maxParticipation, enforceMarketHours: svc.market.enforcedHours(), dataMode: svc.market.mode, orderTypes: ["market", "limit", "stop", "stop_limit", "trailing_stop", "take_profit"] })));

  // ───────────── Portfolio ─────────────
  r.get("/portfolio", auth, h((req) => svc.portfolio.summary(req.accountId)));
  r.get("/portfolio/history", auth, h((req) => svc.portfolio.history(req.accountId)));
  r.get("/portfolio/benchmark", auth, h((req) => svc.portfolio.benchmark(req.accountId, String(req.query.symbol ?? svc.market.benchmark()))));
  r.get("/portfolio/contributions", auth, h((req) => svc.portfolio.contributions(req.accountId)));

  // ───────────── Watchlists & layouts ─────────────
  r.get("/watchlists", auth, h((req) => all(db, "SELECT * FROM watchlists WHERE user_id = ? ORDER BY created_at", req.user.id).map((w) => ({ ...w, symbols: JSON.parse(w.symbols) }))));
  r.post("/watchlists", auth, h((req) => { const b = parse(z.object({ name: z.string().min(1).max(60), symbols: z.array(z.string()).max(200).default([]) }), req.body); const id = uid(); run(db, "INSERT INTO watchlists(id,user_id,name,symbols,created_at) VALUES (?,?,?,?,?)", id, req.user.id, b.name, JSON.stringify((b.symbols ?? []).map((s) => s.toUpperCase())), nowIso()); return { id }; }));
  r.put("/watchlists/:id", auth, h((req) => {
    const b = parse(z.object({ name: z.string().min(1).max(60).optional(), symbols: z.array(z.string()).max(200).optional() }), req.body);
    const w = get(db, "SELECT * FROM watchlists WHERE id = ? AND user_id = ?", req.params.id, req.user.id); if (!w) throw notFound();
    const syms = b.symbols ? [...new Set(b.symbols.map((s) => s.toUpperCase()))].filter((s) => !!svc.market.security(s)) : JSON.parse(w.symbols);
    run(db, "UPDATE watchlists SET name = ?, symbols = ? WHERE id = ?", b.name ?? w.name, JSON.stringify(syms), w.id);
  }));
  r.delete("/watchlists/:id", auth, h((req) => { run(db, "DELETE FROM watchlists WHERE id = ? AND user_id = ?", req.params.id, req.user.id); }));
  r.get("/layouts", auth, h((req) => all(db, "SELECT * FROM chart_layouts WHERE user_id = ? ORDER BY created_at DESC", req.user.id).map((l) => ({ ...l, layout: JSON.parse(l.layout) }))));
  r.post("/layouts", auth, h((req) => { const b = parse(z.object({ name: z.string().min(1).max(60), symbol: z.string().optional(), layout: z.record(z.unknown()) }), req.body); const id = uid(); run(db, "INSERT INTO chart_layouts(id,user_id,name,symbol,layout,created_at) VALUES (?,?,?,?,?,?)", id, req.user.id, b.name, b.symbol ?? null, JSON.stringify(b.layout), nowIso()); return { id }; }));
  r.delete("/layouts/:id", auth, h((req) => { run(db, "DELETE FROM chart_layouts WHERE id = ? AND user_id = ?", req.params.id, req.user.id); }));

  // ───────────── Notifications ─────────────
  r.get("/notifications", auth, h((req) => ({ unread: get(db, "SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read = 0", req.user.id)!.n, items: all(db, "SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 50", req.user.id) })));
  r.post("/notifications/read", auth, h((req) => { run(db, "UPDATE notifications SET read = 1 WHERE user_id = ?", req.user.id); }));

  // ───────────── Analytics & mentor ─────────────
  r.get("/analytics/dna", auth, h(async (req) => {
    const d = await svc.behavior.analyze(req.accountId);
    return { ...d, recommendations: svc.learn.recommendations(req.user.id, d.observations, LESSON_BY_PATTERN) };
  }));
  r.get("/mentor/status", auth, h(() => ({ mode: mentor.mode, model: mentor.mode === "llm" ? config.anthropicModel : null })));
  r.get("/mentor/history", auth, h((req) => mentor.history(req.user.id)));
  r.delete("/mentor/history", auth, h((req) => { mentor.clear(req.user.id); }));
  r.post("/mentor/ask", auth, h((req) => { const b = parse(z.object({ question: z.string().min(1).max(2000) }), req.body); return mentor.ask(req.user.id, req.accountId, b.question); }));

  // ───────────── Learn ─────────────
  r.get("/learn/courses", auth, h((req) => svc.learn.catalog(req.user.id)));
  r.get("/learn/progress", auth, h((req) => svc.learn.progressSummary(req.user.id)));
  r.get("/learn/lessons/:id", auth, h((req) => svc.learn.lesson(req.user.id, req.params.id)));
  r.post("/learn/lessons/:id/complete", auth, h((req) => svc.learn.completeLesson(req.user.id, req.params.id)));
  r.get("/learn/quizzes/:id", auth, h((req) => svc.learn.quiz(req.params.id)));
  r.post("/learn/quizzes/:id/submit", auth, h((req) => svc.learn.submitQuiz(req.user.id, req.params.id, parse(z.object({ answers: z.array(z.number().int()) }), req.body).answers)));
  r.get("/learn/certificates", auth, h((req) => svc.learn.certificates(req.user.id)));
  r.get("/learn/challenges", auth, h((req) => svc.learn.challenges(req.user.id, req.accountId)));
  r.get("/learn/recommendations", auth, h((req) => svc.learn.recommendations(req.user.id, svc.behavior.latestObservations(req.accountId), LESSON_BY_PATTERN)));

  // ───────────── Virtual exchange ─────────────
  const canModerateMarket = (userId: string, role: string, m: any) => role === "admin" || (m.institution_id ? !!get(db, "SELECT 1 FROM institution_members WHERE institution_id = ? AND user_id = ? AND role IN ('owner','instructor')", m.institution_id, userId) : isStaff(role));
  const memberOf = (userId: string, m: any) => !m.institution_id || !!get(db, "SELECT 1 FROM institution_members WHERE institution_id = ? AND user_id = ?", m.institution_id, userId);
  const vmarket = (req: AuthedRequest) => { const m = svc.vx.market(req.params.id); if (!memberOf(req.user.id, m)) throw forbidden("This market belongs to an institution you are not a member of"); return m; };
  r.get("/virtual/meta", h(() => ({ industries: INDUSTRIES, templates: TEMPLATES.map((t) => ({ id: t.id, title: t.title, scope: t.scope, industries: t.industries ?? [], effects: t.effects, sensitivity: t.sensitivity ?? null, rateDelta: t.rateDelta ?? 0 })) })));
  r.get("/virtual/markets", auth, h((req) => svc.vx.markets(req.user.id)));
  r.post("/virtual/markets", auth, h((req) => {
    const b = parse(z.object({ name: z.string().min(2).max(60), institutionId: z.string().optional(), moderation: z.enum(["auto", "manual"]).default("auto"), startingCash: z.coerce.number().min(1000).max(1e8).default(100000) }), req.body);
    if (b.institutionId && !get(db, "SELECT 1 FROM institution_members WHERE institution_id = ? AND user_id = ? AND role IN ('owner','instructor')", b.institutionId, req.user.id)) throw forbidden("Only instructors can create institution markets");
    return { id: svc.vx.createMarket(b.name, { institutionId: b.institutionId, moderation: b.moderation, startingCash: String(b.startingCash) }) };
  }));
  r.get("/virtual/markets/:id", auth, h((req) => { const m = vmarket(req); return { market: m, canModerate: canModerateMarket(req.user.id, req.user.role, m), companies: svc.vx.companies(m.id), events: svc.vx.events(m.id, 30), portfolio: svc.vx.portfolio(m.id, req.user.id) }; }));
  r.post("/virtual/markets/:id/companies", auth, requireVerified, h((req) => { const m = vmarket(req); return svc.vx.createCompany(m.id, req.user.id, req.body, canModerateMarket(req.user.id, req.user.role, m)); }));
  r.post("/virtual/companies/:cid/moderate", auth, h((req) => { const c = svc.vx.company(req.params.cid); const m = svc.vx.market(c.market_id); if (!canModerateMarket(req.user.id, req.user.role, m)) throw forbidden(); return svc.vx.moderate(c.id, !!req.body?.approve); }));
  r.get("/virtual/companies/:cid", auth, h((req) => { const c = svc.vx.company(req.params.cid); if (!memberOf(req.user.id, svc.vx.market(c.market_id))) throw forbidden(); return svc.vx.companyDetail(c.id); }));
  r.post("/virtual/markets/:id/orders", auth, requireVerified, h((req, res) => { const m = vmarket(req); const out = svc.vx.placeOrder(m.id, req.user.id, req.body, String(req.headers["idempotency-key"] ?? "") || undefined); res.status(out.duplicate ? 200 : 201); return out; }));
  r.delete("/virtual/orders/:oid", auth, h((req) => svc.vx.cancel(req.user.id, req.params.oid)));
  r.get("/virtual/markets/:id/leaderboard", auth, h((req) => svc.vx.leaderboard(vmarket(req).id)));
  r.post("/virtual/markets/:id/events", auth, h((req) => {
    const m = vmarket(req);
    if (!canModerateMarket(req.user.id, req.user.role, m)) throw forbidden("Only instructors/administrators can trigger scenario events");
    const b = parse(z.object({ template: z.string(), companyId: z.string().optional(), industry: z.string().optional(), fairValuePct: z.number().min(-0.9).max(2).optional(), sentiment: z.number().min(-1).max(1).optional() }), req.body);
    const ov: any = {}; if (b.fairValuePct !== undefined) ov.fairValuePct = b.fairValuePct; if (b.sentiment !== undefined) ov.sentiment = b.sentiment;
    return svc.vx.triggerEvent(m.id, b.template, { companyId: b.companyId, industry: b.industry }, ov);
  }));

  // ───────────── Institutions ─────────────
  r.get("/institutions", auth, h((req) => all(db, "SELECT i.*, m.role AS my_role, (SELECT COUNT(*) FROM institution_members x WHERE x.institution_id = i.id) AS members FROM institutions i JOIN institution_members m ON m.institution_id = i.id WHERE m.user_id = ?", req.user.id)));
  r.post("/institutions", auth, requireVerified, h((req) => {
    if (!isStaff(req.user.role)) throw forbidden("Only teacher or admin accounts can create institutions");
    const b = parse(z.object({ name: z.string().min(2).max(80), kind: z.enum(["school", "university", "institution", "club"]).default("school") }), req.body);
    const id = uid(); const code = shortCode(6);
    tx(db, () => { run(db, "INSERT INTO institutions(id,name,kind,join_code,created_by,created_at) VALUES (?,?,?,?,?,?)", id, b.name, b.kind, code, req.user.id, nowIso()); run(db, "INSERT INTO institution_members(institution_id,user_id,role,joined_at) VALUES (?,?,?,?)", id, req.user.id, "owner", nowIso()); });
    return { id, joinCode: code };
  }));
  r.post("/institutions/join", auth, h((req) => {
    const code = parse(z.object({ code: z.string().min(4) }), req.body).code.toUpperCase();
    const i = get(db, "SELECT * FROM institutions WHERE join_code = ?", code); if (!i) throw notFound("Invalid join code");
    run(db, "INSERT OR IGNORE INTO institution_members(institution_id,user_id,role,joined_at) VALUES (?,?,?,?)", i.id, req.user.id, isStaff(req.user.role) ? "instructor" : "student", nowIso());
    return { id: i.id, name: i.name };
  }));
  r.get("/institutions/:id", auth, h(async (req) => {
    const me = get(db, "SELECT role FROM institution_members WHERE institution_id = ? AND user_id = ?", req.params.id, req.user.id); if (!me) throw forbidden();
    const inst = get(db, "SELECT * FROM institutions WHERE id = ?", req.params.id);
    const members = all(db, "SELECT u.id, u.display_name, u.email, m.role, m.joined_at FROM institution_members m JOIN users u ON u.id = m.user_id WHERE m.institution_id = ? ORDER BY m.role, u.display_name", req.params.id);
    const staff = me.role !== "student";
    const roster = await Promise.all(members.map(async (m) => {
      const base = { id: m.id, name: m.display_name, role: m.role, joinedAt: m.joined_at };
      if (!staff) return base;
      const acct = get(db, "SELECT id FROM accounts WHERE user_id = ? AND kind = 'primary'", m.id);
      const s = acct ? await svc.portfolio.summary(acct.id) : null;
      const dna = acct ? get(db, "SELECT scores FROM dna_history WHERE account_id = ? ORDER BY ts DESC LIMIT 1", acct.id) : null;
      return { ...base, email: m.email, equity: s?.totals.equity, returnPct: s?.totals.totalReturnPct, positions: s?.positions.length, fills: acct ? get(db, "SELECT COUNT(*) AS n FROM fills WHERE account_id = ?", acct.id)!.n : 0, dna: dna ? JSON.parse(dna.scores) : null, learning: svc.learn.progressSummary(m.id) };
    }));
    return { ...inst, join_code: staff ? inst.join_code : undefined, myRole: me.role, members: roster, competitions: all(db, "SELECT * FROM competitions WHERE institution_id = ?", req.params.id), markets: all(db, "SELECT * FROM v_markets WHERE institution_id = ?", req.params.id) };
  }));

  // ───────────── Competitions ─────────────
  const leaderboard = async (compId: string) => {
    const c = get(db, "SELECT * FROM competitions WHERE id = ?", compId);
    const accts = all(db, "SELECT a.id, a.user_id, u.display_name FROM accounts a JOIN users u ON u.id = a.user_id WHERE a.competition_id = ?", compId);
    const rows = await Promise.all(accts.map(async (a) => { const s = await svc.portfolio.summary(a.id); const trades = get(db, "SELECT COUNT(*) AS n FROM fills WHERE account_id = ?", a.id)!.n; return { userId: a.user_id, name: a.display_name, accountId: a.id, equity: s.totals.equity, returnPct: s.totals.totalReturnPct, positions: s.positions.length, trades, largestWeightPct: s.risk.largestWeightPct }; }));
    return { competition: c, standings: rows.sort((a, b) => Number(b.equity) - Number(a.equity)).map((x, i) => ({ rank: i + 1, ...x })) };
  };
  r.get("/competitions", auth, h((req) => all(db, `SELECT c.*, (SELECT COUNT(*) FROM accounts a WHERE a.competition_id = c.id) AS participants,
      (SELECT a.id FROM accounts a WHERE a.competition_id = c.id AND a.user_id = ?) AS my_account_id
    FROM competitions c WHERE c.institution_id IS NULL OR c.institution_id IN (SELECT institution_id FROM institution_members WHERE user_id = ?) ORDER BY c.starts_at DESC`, req.user.id, req.user.id)));
  r.post("/competitions", auth, requireVerified, h((req) => {
    const b = parse(z.object({ name: z.string().min(2).max(80), description: z.string().max(500).default(""), institutionId: z.string().optional(), startingCash: z.coerce.number().min(1000).max(1e8).default(100000), startsAt: z.string().datetime().optional(), endsAt: z.string().datetime(), rules: z.object({ maxPositionPct: z.number().min(1).max(100).optional() }).default({}) }), req.body);
    if (b.institutionId && !get(db, "SELECT 1 FROM institution_members WHERE institution_id = ? AND user_id = ? AND role IN ('owner','instructor')", b.institutionId, req.user.id)) throw forbidden("Only instructors can create institution competitions");
    const id = uid(); const code = shortCode(6);
    run(db, "INSERT INTO competitions(id,name,description,institution_id,starting_cash,starts_at,ends_at,join_code,rules,created_by,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)", id, b.name, b.description, b.institutionId ?? null, cents(b.startingCash ?? 100000).toFixed(2), b.startsAt ?? nowIso(), b.endsAt, code, JSON.stringify(b.rules), req.user.id, nowIso());
    return { id, joinCode: code };
  }));
  r.post("/competitions/join", auth, requireVerified, h((req) => {
    const b = parse(z.object({ code: z.string().optional(), id: z.string().optional() }), req.body);
    const c = b.code ? get(db, "SELECT * FROM competitions WHERE join_code = ?", b.code.toUpperCase()) : get(db, "SELECT * FROM competitions WHERE id = ?", b.id);
    if (!c) throw notFound("Competition not found");
    if (c.institution_id && !get(db, "SELECT 1 FROM institution_members WHERE institution_id = ? AND user_id = ?", c.institution_id, req.user.id) && !b.code) throw forbidden();
    if (Date.parse(c.ends_at) < Date.now()) throw bad("ended", "This competition has ended");
    const existing = get(db, "SELECT id FROM accounts WHERE competition_id = ? AND user_id = ?", c.id, req.user.id);
    if (existing) return { accountId: existing.id };
    return { accountId: svc.engine.createAccount(req.user.id, c.starting_cash, { kind: "competition", competitionId: c.id, name: c.name }) };
  }));
  r.get("/competitions/:id", auth, h((req) => leaderboard(req.params.id)));

  // ───────────── Admin: corporate actions ─────────────
  r.post("/admin/corporate-actions", auth, h((req) => {
    if (req.user.role !== "admin" && req.user.role !== "teacher") throw forbidden();
    const b = parse(z.object({ symbol: z.string(), type: z.enum(["cash_dividend", "split"]), amount: z.string().optional(), ratio: z.string().optional(), exDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }), req.body);
    const id = svc.engine.createCorporateAction({ ...b, symbol: b.symbol.toUpperCase() });
    return { id, processed: svc.engine.processCorporateActions() };
  }));
  r.get("/corporate-actions", auth, h(() => all(db, "SELECT * FROM corporate_actions ORDER BY ex_date DESC LIMIT 100")));

  return r;
}
