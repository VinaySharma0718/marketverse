import express, { type NextFunction, type Request, type Response } from "express";
import cors from "cors";
import helmet from "helmet";
import { rateLimit } from "./lib/ratelimit.js";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { createServices, type Services } from "./services.js";
import { apiRouter } from "./routes/api.js";
import { meridianRouter } from "./routes/meridian.js";
import { quantlabRouter } from "./routes/quantlab.js";
import { AppError } from "./lib/errors.js";
import { config } from "./config.js";
import { all, get, run } from "./db/db.js";
import { UNIVERSE } from "./market/universe.js";
import { hashSeed } from "./lib/rng.js";
import { seed, seedBase, ensureDefaultTournament } from "./db/seed.js";
import { RemoteSnapshots } from "./db/persist.js";

const here = path.dirname(fileURLToPath(import.meta.url));

export function createApp(svc: Services) {
  const app = express();
  app.disable("x-powered-by");
  if (config.trustProxy) app.set("trust proxy", 1); // behind a load balancer/reverse proxy: use X-Forwarded-For for client IPs
  app.use(helmet({
    contentSecurityPolicy: { useDefaults: true, directives: {
      "script-src": ["'self'"], "style-src": ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"], "font-src": ["'self'", "https://fonts.gstatic.com", "data:"],
      "img-src": ["'self'", "data:", "https:"], "connect-src": ["'self'"], "frame-ancestors": config.frameAncestors, "upgrade-insecure-requests": config.isProd ? [] : null,
    } },
    crossOriginEmbedderPolicy: false,
    xFrameOptions: config.frameAncestors.length > 1 ? false : { action: "sameorigin" }, // CSP frame-ancestors is the modern control
  }));
  app.use(cors(config.isProd ? { origin: config.appUrl } : {}));
  app.use(express.json({ limit: "200kb" }));
  // Rate limits (per client IP): tighter on authentication, trading and AI endpoints.
  app.use("/api", rateLimit({ name: "api", windowMs: 60_000, max: 600 }));
  app.use(["/api/auth/login", "/api/auth/register", "/api/auth/forgot", "/api/auth/reset", "/api/auth/resend-verification", "/api/auth/change-password"], rateLimit({ name: "auth", windowMs: 15 * 60_000, max: 20 }));
  app.use(["/api/orders", "/api/virtual"], rateLimit({ name: "trade", windowMs: 60_000, max: 120 }));
  app.use("/api/mentor/ask", rateLimit({ name: "mentor", windowMs: 60 * 60_000, max: 60 }));
  app.get("/api/health", (_req, res) => res.json({ ok: true, time: new Date().toISOString(), providers: svc.market.providerInfo() }));
  app.use("/api", apiRouter(svc));
  app.use("/api", meridianRouter(svc));
  app.use("/api", quantlabRouter(svc));
  app.use("/api", (_req, _res, next) => next(new AppError(404, "not_found", "Unknown API route")));
  const dist = path.resolve(here, "../../web/dist");
  if (fs.existsSync(dist)) {
    app.use(express.static(dist));
    app.get("*", (_req, res) => res.sendFile(path.join(dist, "index.html")));
  }
  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof AppError) return res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
    if (err?.type === "entity.parse.failed") return res.status(400).json({ error: { code: "invalid_json", message: "Malformed JSON body" } });
    if (String(err?.message ?? "").includes("CHECK constraint failed")) return res.status(400).json({ error: { code: "constraint_violation", message: "Operation would violate a financial integrity constraint" } });
    console.error(err);
    res.status(500).json({ error: { code: "internal", message: "Internal server error" } });
  });
  return app;
}

/** Schedule quarterly dividends for dividend-paying securities (deterministic per symbol). */
function scheduleDividends(svc: Services) {
  const today = new Date().toISOString().slice(0, 10);
  const doy = Math.floor((Date.now() - Date.UTC(new Date().getUTCFullYear(), 0, 1)) / 864e5);
  for (const u of UNIVERSE) {
    if (u.sim.divYield <= 0 || u.assetType === "index") continue;
    if ((doy + hashSeed(u.symbol)) % 91 !== 0) continue;
    if (get(svc.db, "SELECT 1 FROM corporate_actions WHERE symbol = ? AND ex_date = ?", u.symbol, today)) continue;
    svc.market.quote(u.symbol).then((q) => { if (q) svc.engine.createCorporateAction({ symbol: u.symbol, type: "cash_dividend", amount: (Number(q.price) * u.sim.divYield / 4).toFixed(4), exDate: today }); });
  }
}

export function startLoops(svc: Services) {
  let busy = false; let ticks = 0;
  const marketTick = setInterval(async () => {
    if (busy) return; busy = true;
    try { await svc.market.tick(); await svc.engine.processOpenOrders(); if (++ticks % 60 === 1) await svc.engine.settleExpiredOptions((u, d) => svc.market.closeOn(u, d)); } catch (e) { console.error("engine tick", e); } finally { busy = false; }
  }, config.engineTickMs);
  const vxTick = setInterval(() => { try { svc.vx.tick(); } catch (e) { console.error("virtual tick", e); } }, config.virtualTickMs);
  const snap = setInterval(() => svc.portfolio.snapshotAll().catch((e) => console.error("snapshot", e)), 60_000);
  const daily = () => {
    try { if (!svc.market.isReal) scheduleDividends(svc); setTimeout(() => svc.engine.processCorporateActions(), 2000); } catch (e) { console.error("corporate actions", e); }
    if (svc.market.isReal) svc.market.syncAssets().then((n) => console.log(`Synced ${n} US assets from Alpaca`)).catch((e) => console.error("asset sync failed:", e.message));
    run(svc.db, "DELETE FROM sessions WHERE expires_at < ?", new Date().toISOString());
    run(svc.db, "DELETE FROM auth_tokens WHERE expires_at < ?", new Date(Date.now() - 864e5).toISOString());
  };
  daily();
  const corp = setInterval(daily, 6 * 3600_000);
  const prune = setInterval(() => { try { pruneChurn(svc); } catch (e) { console.error("prune", e); } }, 5 * 60_000);
  pruneChurn(svc);
  svc.portfolio.snapshotAll().catch(() => {});
  return () => [marketTick, vxTick, snap, corp, prune].forEach(clearInterval);
}

/**
 * Keep the database small: market-maker/noise bots re-quote every few seconds, which would otherwise
 * leave millions of dead order rows. User orders and fills are never pruned (they're the audit trail).
 */
export function pruneChurn(svc: Services) {
  const cutoff = (ms: number) => new Date(Date.now() - ms).toISOString();
  run(svc.db, "DELETE FROM v_orders WHERE owner_id LIKE 'bot:%' AND status IN ('filled','cancelled')");
  run(svc.db, "DELETE FROM v_trades WHERE executed_at < ?", cutoff(3 * 864e5));
  run(svc.db, "DELETE FROM v_events WHERE created_at < ? AND template IN ('earnings')", cutoff(30 * 864e5));
  run(svc.db, "DELETE FROM notifications WHERE created_at < ? AND read = 1", cutoff(30 * 864e5));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  // Durable storage on hosts without a disk: restore the last snapshot from Turso before opening the DB.
  const remote = RemoteSnapshots.fromEnv(config.tursoUrl, config.tursoToken);
  if (remote) {
    try { console.log((await remote.restore(config.dbPath)) ? "Restored database from Turso snapshot" : "No Turso snapshot yet — starting fresh"); }
    catch (e) { console.error("FATAL: could not restore database from Turso:", (e as Error).message); process.exit(1); }
  } else if (config.isProd) console.warn("WARNING: no TURSO_DATABASE_URL set — data lives only on this server's disk. Mount a persistent disk or configure Turso.");
  const svc = createServices();
  if (config.seedDemo && !get(svc.db, "SELECT 1 FROM users WHERE email = 'demo@marketverse.test'")) await seed(svc); else seedBase(svc);
  pruneChurn(svc);
  ensureDefaultTournament(svc).catch((e) => console.error("default tournament:", e.message));
  startLoops(svc);
  if (remote) {
    let lastSave = Date.now();
    const save = (why: string, force = false) => remote.save(svc.db, config.dbPath, { force }).then((r) => {
      if (r === "saved") { lastSave = Date.now(); console.log(`Snapshot saved to Turso (${why})`); }
      if (r === "conflict") {
        // Another instance saved a newer snapshot (e.g. during a deploy): exit so the host restarts from it.
        console.error("Turso has a newer snapshot from another server — restarting to load it. (Never point two servers at the same TURSO_DATABASE_URL.)");
        process.exit(1);
      }
    }).catch((e) => console.error("snapshot to Turso failed:", (e as Error).message));
    setTimeout(() => save("startup"), 10_000);
    setInterval(() => save("interval"), config.snapshotIntervalMs);
    // Trades, cancels and sign-ups are saved within ~20 s instead of waiting for the interval.
    const activity = () => { try { const r = get(svc.db, "SELECT (SELECT COUNT(*) FROM users) || ':' || (SELECT COALESCE(MAX(rowid),0) FROM ledger_entries) || ':' || (SELECT COALESCE(MAX(updated_at),'') FROM orders) AS sig") as { sig: string }; return r.sig; } catch { return ""; } };
    let lastSig = activity();
    setInterval(() => { const sig = activity(); if (sig !== lastSig && Date.now() - lastSave > 20_000) { lastSig = sig; save("activity"); } }, 5_000);
    // Hosts send SIGTERM before stopping/sleeping an instance: save first, then exit.
    let stopping = false;
    for (const sig of ["SIGTERM", "SIGINT"] as const) process.on(sig, async () => {
      if (stopping) return; stopping = true;
      console.log(`${sig} received — saving final snapshot`);
      await Promise.race([save("shutdown", true), new Promise((r) => setTimeout(r, 25_000))]);
      process.exit(0);
    });
  }
  createApp(svc).listen(config.port, () => {
    console.log(`VirtuaQuest API listening on http://localhost:${config.port}`);
    console.log(`Market data mode: ${svc.market.mode.toUpperCase()} — ${svc.market.provider.label}`);
    if (!svc.market.isReal) console.log("  (set ALPACA_API_KEY_ID / ALPACA_API_SECRET_KEY and FINNHUB_API_KEY for live market data)");
    console.log(`Market hours enforced: ${svc.market.enforcedHours()} · email verification required: ${config.requireEmailVerification}`);
    console.log(`Virtual markets: ${all(svc.db, "SELECT name FROM v_markets").map((m) => m.name).join(", ")}`);
  });
}
