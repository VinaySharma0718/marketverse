import type { Request, Response, NextFunction } from "express";

/**
 * In-memory fixed-window rate limiter keyed by client IP (+ optional user). Suitable for a single
 * server instance; use a shared store (e.g. Redis) if you scale out to several instances.
 */
export function rateLimit(opts: { windowMs: number; max: number; name: string; keyBy?: (req: Request) => string }) {
  const hits = new Map<string, { n: number; reset: number }>();
  setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (v.reset < now) hits.delete(k); }, opts.windowMs).unref();
  return (req: Request, res: Response, next: NextFunction) => {
    const key = `${opts.name}:${opts.keyBy ? opts.keyBy(req) : req.ip}`;
    const now = Date.now();
    const e = hits.get(key);
    if (!e || e.reset < now) { hits.set(key, { n: 1, reset: now + opts.windowMs }); return next(); }
    e.n++;
    res.setHeader("RateLimit-Limit", String(opts.max));
    res.setHeader("RateLimit-Remaining", String(Math.max(0, opts.max - e.n)));
    if (e.n > opts.max) {
      res.setHeader("Retry-After", String(Math.ceil((e.reset - now) / 1000)));
      return res.status(429).json({ error: { code: "rate_limited", message: "Too many requests — please slow down and try again shortly." } });
    }
    next();
  };
}
