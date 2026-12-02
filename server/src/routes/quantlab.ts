import { Router, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import type { Services } from "../services.js";
import { all, get, run } from "../db/db.js";
import { requireAuth, type AuthedRequest } from "../auth.js";
import { bad, AppError, forbidden, notFound } from "../lib/errors.js";
import { uid, nowIso } from "../lib/ids.js";
import { rateLimit } from "../lib/ratelimit.js";
import { runMarketMaking } from "../meridian/native.js";
import { backtest, describe, STRATEGY_INFO, validateSpec, type Bar, type StrategySpec } from "../quantlab/backtest.js";
import { pairsStudy } from "../quantlab/pairs.js";
import { runExecutionLab } from "../quantlab/execution.js";
import { detectRegimes } from "../quantlab/regime.js";
import { std } from "../quantlab/stats.js";

type H = (req: AuthedRequest, res: Response) => Promise<unknown> | unknown;
const h = (fn: H) => (req: Request, res: Response, next: NextFunction) => Promise.resolve(fn(req as AuthedRequest, res)).then((r) => { if (!res.headersSent) res.json(r ?? { ok: true }); }).catch(next);
const parse = <S extends z.ZodTypeAny>(schema: S, v: unknown): z.infer<S> => { const p = schema.safeParse(v); if (!p.success) throw bad("invalid_request", "Invalid request", p.error.flatten()); return p.data; };
const Sym = z.string().min(1).max(12).transform((s) => s.toUpperCase());
const StrategySchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("buy_and_hold") }),
  z.object({ type: z.literal("sma_cross"), fast: z.coerce.number(), slow: z.coerce.number() }),
  z.object({ type: z.literal("mean_reversion"), lookback: z.coerce.number(), entryZ: z.coerce.number(), exitZ: z.coerce.number() }),
  z.object({ type: z.literal("momentum"), lookback: z.coerce.number(), threshold: z.coerce.number() }),
  z.object({ type: z.literal("rsi"), period: z.coerce.number(), buyBelow: z.coerce.number(), sellAbove: z.coerce.number() }),
]);

/**
 * QuantLab research labs: market making (C++), statistical arbitrage, optimal execution,
 * regime detection, and strategy tournaments. Every lab is calibrated from the selected symbol's
 * market data (real in live mode, labelled simulated otherwise) and reports its data source.
 */
export function quantlabRouter(svc: Services) {
  const r = Router();
  const auth = requireAuth(svc.db);
  const heavy = rateLimit({ name: "quant", windowMs: 10 * 60_000, max: 30, keyBy: (req) => (req as AuthedRequest).user?.id ?? req.ip ?? "anon" });

  /** Price, daily volatility and average daily volume estimated from real daily bars. */
  async function calibrate(symbol: string, range = "1Y") {
    const hist = await svc.market.history(symbol, range);
    if (!hist || hist.bars.length < 30) throw bad("not_enough_data", `Not enough price history for ${symbol}`);
    const c = hist.bars.map((b) => b.close);
    const rets = c.slice(1).map((v, i) => Math.log(v / c[i]));
    const vols = hist.bars.slice(-20).map((b) => b.volume).filter((v) => v > 0);
    return { symbol, price: c[c.length - 1], volDaily: std(rets), adv: vols.length ? vols.reduce((a, b) => a + b, 0) / vols.length : 0, bars: hist.bars, source: hist.sourceLabel, dataType: hist.dataType };
  }

  // ───────────── Market making (C++ engine) ─────────────
  r.post("/quantlab/market-making", auth, heavy, h(async (req) => {
    const b = parse(z.object({
      symbol: Sym.default("SPY"), regime: z.enum(["all", "calm", "trending", "volatile", "crash", "switching"]).default("all"),
      sessions: z.coerce.number().int().min(5).max(100).default(30), steps: z.coerce.number().int().min(500).max(5000).default(2000),
      gamma: z.coerce.number().min(1e-6).max(0.01).default(0.0001), k: z.coerce.number().min(0.02).max(1).default(0.1),
      lambda: z.coerce.number().min(0.05).max(0.9).default(0.3), seed: z.coerce.number().int().min(1).max(1e9).default(7),
      pathRegime: z.enum(["calm", "trending", "volatile", "crash", "switching"]).default("switching"),
    }), req.body);
    const cal = await calibrate(b.symbol);
    const out = await runMarketMaking({ ...b, price: cal.price, volDaily: Math.min(0.2, Math.max(0.003, cal.volDaily)) }).catch((e) => { throw new AppError(503, "engine_unavailable", e.message); });
    return { calibration: { symbol: cal.symbol, price: cal.price, volDailyPct: +(cal.volDaily * 100).toFixed(3), source: cal.source, dataType: cal.dataType }, ...out };
  }));

  // ───────────── Statistical arbitrage ─────────────
  r.post("/quantlab/pairs", auth, heavy, h(async (req) => {
    const b = parse(z.object({
      a: Sym, b: Sym, range: z.enum(["1Y", "2Y", "5Y"]).default("2Y"), method: z.enum(["static", "kalman"]).default("static"),
      entryZ: z.coerce.number().min(0.5).max(4).default(2), exitZ: z.coerce.number().min(0).max(2).default(0.5), stopZ: z.coerce.number().min(1).max(8).default(4),
      trainFraction: z.coerce.number().min(0.3).max(0.8).default(0.5), capital: z.coerce.number().min(1000).max(1e7).default(100_000),
      commissionPerShare: z.coerce.number().min(0).max(1).default(0.005), minCommission: z.coerce.number().min(0).max(50).default(1), slippageBps: z.coerce.number().min(0).max(100).default(5),
      kalmanDelta: z.coerce.number().min(1e-7).max(0.1).default(1e-4),
    }), req.body);
    if (b.a === b.b) throw bad("same_symbol", "Choose two different symbols");
    if (b.exitZ >= b.entryZ || b.stopZ <= b.entryZ) throw bad("invalid_thresholds", "Need exitZ < entryZ < stopZ");
    const [ha, hb] = await Promise.all([svc.market.history(b.a, b.range), svc.market.history(b.b, b.range)]);
    if (!ha || !hb) throw bad("not_enough_data", "Missing price history for one of the symbols");
    try { return { a: b.a, b: b.b, range: b.range, method: b.method, source: ha.sourceLabel, dataType: ha.dataType, ...pairsStudy(ha.bars, hb.bars, b) }; }
    catch (e) { throw bad("study_failed", (e as Error).message); }
  }));

  // ───────────── Optimal execution ─────────────
  r.post("/quantlab/execution", auth, heavy, h(async (req) => {
    const b = parse(z.object({
      symbol: Sym.default("AAPL"), side: z.enum(["buy", "sell"]).default("buy"), shares: z.coerce.number().int().min(100).max(50_000_000).default(100_000),
      intervals: z.coerce.number().int().min(10).max(390).default(78), paths: z.coerce.number().int().min(50).max(2000).default(400),
      spreadBps: z.coerce.number().min(0).max(100).default(2), kTemp: z.coerce.number().min(0.01).max(5).default(0.5), kPerm: z.coerce.number().min(0).max(2).default(0.3),
      lambda: z.coerce.number().min(0).max(1).default(1e-6), povRate: z.coerce.number().min(0.01).max(0.5).default(0.1), seed: z.coerce.number().int().min(1).max(1e9).default(11),
    }), req.body);
    const cal = await calibrate(b.symbol, "3M");
    if (!cal.adv) throw bad("no_volume", "No volume data to calibrate liquidity");
    const out = runExecutionLab({ ...b, price: cal.price, volDaily: Math.max(0.003, cal.volDaily), adv: cal.adv });
    return { calibration: { symbol: cal.symbol, price: cal.price, volDailyPct: +(cal.volDaily * 100).toFixed(3), adv: Math.round(cal.adv), source: cal.source, dataType: cal.dataType }, ...out };
  }));

  // ───────────── Regime detection ─────────────
  r.post("/quantlab/regimes", auth, heavy, h(async (req) => {
    const b = parse(z.object({ symbol: Sym.default("SPY"), range: z.enum(["1Y", "2Y", "5Y"]).default("5Y"), states: z.coerce.number().int().min(2).max(4).default(3) }), req.body);
    const hist = await svc.market.history(b.symbol, b.range === "5Y" ? "MAX" : b.range === "2Y" ? "2Y" : "1Y");
    const daily = hist?.interval === "1Day" || hist?.interval === "1d" ? hist : await svc.market.history(b.symbol, "2Y");   // HMM needs daily bars
    if (!daily || daily.bars.length < 100) throw bad("not_enough_data", `Not enough daily history for ${b.symbol}`);
    try { return { symbol: b.symbol, interval: daily.interval, source: daily.sourceLabel, dataType: daily.dataType, ...detectRegimes(daily.bars, b.states) }; }
    catch (e) { throw bad("study_failed", (e as Error).message); }
  }));

  // ───────────── Strategy tournaments ─────────────
  const isStaff = (role: string) => role === "teacher" || role === "admin";
  r.get("/quantlab/tournaments", auth, h(() => all(svc.db, `SELECT t.id, t.name, t.symbol, t.range, t.capital, t.commission_per_share, t.slippage_bps, t.data_source, t.created_at, t.ends_at,
      (SELECT COUNT(*) FROM quant_entries e WHERE e.tournament_id = t.id) AS entries FROM quant_tournaments t ORDER BY t.created_at DESC`)));
  r.post("/quantlab/tournaments", auth, h(async (req) => {
    if (!isStaff(req.user.role)) throw forbidden("Only teachers/admins can create tournaments");
    const b = parse(z.object({ name: z.string().min(3).max(80), symbol: Sym, range: z.enum(["1Y", "2Y", "5Y"]).default("2Y"), capital: z.coerce.number().min(1000).max(1e7).default(100_000),
      commissionPerShare: z.coerce.number().min(0).max(1).default(0.005), minCommission: z.coerce.number().min(0).max(50).default(1), slippageBps: z.coerce.number().min(0).max(100).default(5), days: z.coerce.number().int().min(1).max(365).default(30) }), req.body);
    const hist = await svc.market.history(b.symbol, b.range);
    if (!hist || hist.bars.length < 60) throw bad("not_enough_data", "Not enough history");
    const id = uid();
    run(svc.db, "INSERT INTO quant_tournaments(id,name,symbol,range,capital,commission_per_share,min_commission,slippage_bps,bars,data_source,created_by,created_at,ends_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
      id, b.name, b.symbol, b.range, String(b.capital), String(b.commissionPerShare), String(b.minCommission), String(b.slippageBps), JSON.stringify(hist.bars), `${hist.sourceLabel} (${hist.dataType})`, req.user.id, nowIso(), new Date(Date.now() + b.days * 864e5).toISOString());
    return { id };
  }));
  const loadT = (id: string) => { const t = get(svc.db, "SELECT * FROM quant_tournaments WHERE id = ?", id); if (!t) throw notFound("Tournament not found"); return t; };
  r.get("/quantlab/tournaments/:id", auth, h((req) => {
    const t = loadT(req.params.id);
    const entries = all(svc.db, "SELECT e.id, e.label, e.strategy, e.metrics, e.created_at, u.display_name, e.user_id FROM quant_entries e JOIN users u ON u.id = e.user_id WHERE e.tournament_id = ?", t.id)
      .map((e) => ({ ...e, strategy: JSON.parse(e.strategy), metrics: JSON.parse(e.metrics), mine: e.user_id === req.user.id }));
    const bars = JSON.parse(t.bars) as Bar[];
    return { ...t, bars: undefined, barCount: bars.length, from: bars[0]?.time, to: bars[bars.length - 1]?.time, entries };
  }));
  r.post("/quantlab/tournaments/:id/enter", auth, heavy, h((req) => {
    const t = loadT(req.params.id);
    if (Date.parse(t.ends_at) < Date.now()) throw bad("ended", "This tournament has ended");
    const b = parse(z.object({ label: z.string().trim().min(1).max(40), strategy: StrategySchema }), req.body);
    const spec = b.strategy as StrategySpec;
    const err = validateSpec(spec); if (err) throw bad("invalid_strategy", err);
    const mine = get(svc.db, "SELECT COUNT(*) AS n FROM quant_entries WHERE tournament_id = ? AND user_id = ?", t.id, req.user.id)!.n;
    if (mine >= 5) throw bad("entry_limit", "Maximum 5 entries per tournament");
    const res = backtest(JSON.parse(t.bars) as Bar[], spec, { capital: Number(t.capital), allocation: 1, costs: { commissionPerShare: Number(t.commission_per_share), minCommission: Number(t.min_commission), slippageBps: Number(t.slippage_bps) } });
    try {
      run(svc.db, "INSERT INTO quant_entries(id,tournament_id,user_id,label,strategy,metrics,created_at) VALUES (?,?,?,?,?,?,?)", uid(), t.id, req.user.id, b.label, JSON.stringify({ ...spec, description: describe(spec) }), JSON.stringify(res.metrics), nowIso());
    } catch { throw bad("duplicate_label", "You already have an entry with that name"); }
    return { metrics: res.metrics };
  }));
  /** Combined leaderboard for the Trading Arena: traders by return (main portfolios) and top tournament strategies. */
  let lbCache: { at: number; data: any } | null = null;
  r.get("/leaderboard", auth, h(async () => {
    if (lbCache && Date.now() - lbCache.at < 60_000) return lbCache.data;
    const accts = all(svc.db, "SELECT a.id, u.display_name FROM accounts a JOIN users u ON u.id = a.user_id WHERE a.kind = 'primary' AND u.email != 'system@marketverse.internal' AND EXISTS (SELECT 1 FROM fills f WHERE f.account_id = a.id) LIMIT 200");
    const traders = (await Promise.all(accts.map(async (a) => { const s = await svc.portfolio.summary(a.id).catch(() => null); return s && { name: a.display_name, returnPct: Number(s.totals.totalReturnPct), equity: Number(s.totals.equity) }; })))
      .filter(Boolean).sort((x: any, y: any) => y.returnPct - x.returnPct).slice(0, 10);
    const strategies = all(svc.db, "SELECT e.label, e.metrics, e.strategy, u.display_name, t.name AS tournament FROM quant_entries e JOIN users u ON u.id = e.user_id JOIN quant_tournaments t ON t.id = e.tournament_id")
      .map((e) => ({ label: e.label, by: e.display_name, tournament: e.tournament, description: JSON.parse(e.strategy).description, sharpe: JSON.parse(e.metrics).sharpe, returnPct: JSON.parse(e.metrics).totalReturnPct }))
      .sort((x, y) => (y.sharpe ?? -99) - (x.sharpe ?? -99)).slice(0, 10);
    lbCache = { at: Date.now(), data: { traders, strategies } };
    return lbCache.data;
  }));
  r.get("/quantlab/strategy-info", h(() => STRATEGY_INFO));

  return r;
}
