import { Router, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import type { Services } from "../services.js";
import { all, run } from "../db/db.js";
import { requireAuth, type AuthedRequest } from "../auth.js";
import { bad, AppError } from "../lib/errors.js";
import { uid, nowIso } from "../lib/ids.js";
import { enginePath, IMPLS, PROFILES, runBenchmark, runPlayground, simulatedDepth } from "../meridian/native.js";
import { backtest, describe, STRATEGY_INFO, validateSpec, type StrategySpec } from "../quantlab/backtest.js";
import { rateLimit } from "../lib/ratelimit.js";

type H = (req: AuthedRequest, res: Response) => Promise<unknown> | unknown;
const h = (fn: H) => (req: Request, res: Response, next: NextFunction) => Promise.resolve(fn(req as AuthedRequest, res)).then((r) => { if (!res.headersSent) res.json(r ?? { ok: true }); }).catch(next);
// z.infer gives the OUTPUT type (defaults applied), so fields with .default() are never undefined.
const parse = <S extends z.ZodTypeAny>(schema: S, v: unknown): z.infer<S> => { const p = schema.safeParse(v); if (!p.success) throw bad("invalid_request", "Invalid request", p.error.flatten()); return p.data; };

/** MERIDIAN: C++ exchange engine (Stress Lab, playground) + QuantLab backtesting. */
export function meridianRouter(svc: Services) {
  const r = Router();
  const auth = requireAuth(svc.db);
  // Benchmarks burn CPU on a shared (possibly free-tier) server: keep them rare per user.
  const benchLimit = rateLimit({ name: "bench", windowMs: 10 * 60_000, max: 10, keyBy: (req) => (req as AuthedRequest).user?.id ?? req.ip ?? "anon" });

  r.get("/meridian/status", auth, h(() => ({ engineAvailable: !!enginePath(), impls: IMPLS, profiles: PROFILES, maxOrders: 1_000_000 })));

  r.post("/meridian/bench", auth, benchLimit, h(async (req) => {
    const b = parse(z.object({
      impl: z.enum(["all", ...IMPLS]).default("all"),
      orders: z.coerce.number().int().refine((n) => [1000, 10_000, 100_000, 1_000_000].includes(n), "orders must be 1,000 / 10,000 / 100,000 / 1,000,000"),
      seed: z.coerce.number().int().min(1).max(1e9).default(42),
      producers: z.coerce.number().int().min(0).max(8).default(0),
      repeat: z.coerce.number().int().min(1).max(5).default(3),
      profile: z.enum(PROFILES).default("balanced"),
    }), req.body);
    if (b.orders === 1_000_000 && b.repeat > 3) b.repeat = 3;   // bound total CPU per request
    const out = await runBenchmark(b).catch((e) => { throw new AppError(503, "engine_unavailable", e.message); });
    run(svc.db, "INSERT INTO meridian_runs(id,user_id,kind,params,summary,created_at) VALUES (?,?,?,?,?,?)", uid(), req.user.id, "benchmark", JSON.stringify(b), JSON.stringify(out), nowIso());
    return out;
  }));

  r.post("/meridian/playground", auth, h(async (req) => {
    const b = parse(z.object({
      impl: z.enum(IMPLS).default("ladder"),
      orders: z.array(z.object({
        action: z.enum(["new", "cancel", "modify"]).default("new"), id: z.number().int().positive().optional(),
        owner: z.number().int().min(1).max(1000).default(1), side: z.enum(["buy", "sell"]).default("buy"), type: z.enum(["limit", "market"]).default("limit"),
        price: z.number().positive().max(1_000_000).optional(), qty: z.number().int().positive().max(1_000_000),
      })).min(1).max(200),
    }), req.body);
    return runPlayground(b.orders, b.impl).catch((e) => { throw new AppError(503, "engine_unavailable", e.message); });
  }));

  r.get("/meridian/book/:symbol", auth, h(async (req) => {
    const sym = req.params.symbol.toUpperCase();
    const q = await svc.market.quote(sym);
    if (!q) throw new AppError(404, "no_quote", "No reference price for this symbol");
    return simulatedDepth(sym, Number(q.price), Math.min(15, Math.max(3, Number(req.query.levels ?? 8)))).catch((e) => { throw new AppError(503, "engine_unavailable", e.message); });
  }));
  r.get("/meridian/runs", auth, h((req) => all(svc.db, "SELECT id, kind, params, summary, created_at FROM meridian_runs WHERE user_id = ? AND kind = ? ORDER BY created_at DESC LIMIT 20", req.user.id, String(req.query.kind ?? "benchmark"))
    .map((x) => ({ ...x, params: JSON.parse(x.params), summary: JSON.parse(x.summary) }))));

  // ───────────── QuantLab ─────────────
  r.get("/quantlab/strategies", h(() => STRATEGY_INFO));
  const Strategy = z.discriminatedUnion("type", [
    z.object({ type: z.literal("buy_and_hold") }),
    z.object({ type: z.literal("sma_cross"), fast: z.coerce.number(), slow: z.coerce.number() }),
    z.object({ type: z.literal("mean_reversion"), lookback: z.coerce.number(), entryZ: z.coerce.number(), exitZ: z.coerce.number() }),
    z.object({ type: z.literal("momentum"), lookback: z.coerce.number(), threshold: z.coerce.number() }),
    z.object({ type: z.literal("rsi"), period: z.coerce.number(), buyBelow: z.coerce.number(), sellAbove: z.coerce.number() }),
  ]);
  r.post("/quantlab/backtest", auth, rateLimit({ name: "backtest", windowMs: 60_000, max: 30 }), h(async (req) => {
    const b = parse(z.object({
      symbol: z.string().min(1).max(12).transform((s) => s.toUpperCase()),
      range: z.enum(["6M", "1Y", "2Y", "5Y"]).default("2Y"),
      capital: z.coerce.number().min(1000).max(10_000_000).default(100_000),
      allocation: z.coerce.number().min(0.1).max(1).default(1),
      commissionPerShare: z.coerce.number().min(0).max(1).default(0.005),
      minCommission: z.coerce.number().min(0).max(50).default(1),
      slippageBps: z.coerce.number().min(0).max(200).default(5),
      strategies: z.array(Strategy).min(1).max(3),
    }), req.body);
    for (const s of b.strategies) { const e = validateSpec(s as StrategySpec); if (e) throw bad("invalid_strategy", `${STRATEGY_INFO[s.type].name}: ${e}`); }
    const hist = await svc.market.history(b.symbol, b.range);
    if (!hist || hist.bars.length < 60) throw bad("not_enough_data", `Not enough price history for ${b.symbol} over ${b.range}`);
    const opts = { capital: b.capital, allocation: b.allocation, costs: { commissionPerShare: b.commissionPerShare, minCommission: b.minCommission, slippageBps: b.slippageBps } };
    const runs = b.strategies.map((s) => ({ label: describe(s as StrategySpec), ...backtest(hist.bars, s as StrategySpec, opts) }));
    const benchmark = backtest(hist.bars, { type: "buy_and_hold" }, { ...opts, costs: { commissionPerShare: 0, minCommission: 0, slippageBps: 0 } });
    const out = { symbol: b.symbol, range: b.range, interval: hist.interval, bars: hist.bars.length, from: hist.bars[0].time, to: hist.bars[hist.bars.length - 1].time, source: hist.sourceLabel, dataType: hist.dataType, runs, benchmark: { label: "Buy & hold (no costs)", metrics: benchmark.metrics, equity: benchmark.equity } };
    run(svc.db, "INSERT INTO meridian_runs(id,user_id,kind,params,summary,created_at) VALUES (?,?,?,?,?,?)", uid(), req.user.id, "backtest", JSON.stringify(b), JSON.stringify({ symbol: b.symbol, range: b.range, results: runs.map((x) => ({ label: x.label, metrics: x.metrics })) }), nowIso());
    return out;
  }));

  return r;
}
