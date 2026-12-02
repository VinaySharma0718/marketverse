/** Small helpers for calling licensed data APIs politely: TTL cache, in-flight dedupe, and a rate limiter. */

export class TTLCache<V> {
  private m = new Map<string, { at: number; v: V }>();
  constructor(private max = 5000) {}
  get(k: string, ttlMs: number): V | undefined {
    const e = this.m.get(k);
    if (!e) return undefined;
    if (Date.now() - e.at > ttlMs) return undefined;
    return e.v;
  }
  /** Returns a value even if expired (useful as a stale fallback when an API is down). */
  stale(k: string): V | undefined { return this.m.get(k)?.v; }
  set(k: string, v: V) {
    if (this.m.size >= this.max) { const first = this.m.keys().next().value; if (first !== undefined) this.m.delete(first); }
    this.m.set(k, { at: Date.now(), v });
  }
}

/** Token-bucket limiter: `perMinute` requests, queued FIFO. */
export class RateLimiter {
  private tokens: number;
  private last = Date.now();
  private queue: (() => void)[] = [];
  private timer: NodeJS.Timeout | null = null;
  constructor(private perMinute: number) { this.tokens = Math.min(perMinute, 10); }
  private refill() {
    const now = Date.now();
    this.tokens = Math.min(this.perMinute, this.tokens + ((now - this.last) / 60000) * this.perMinute);
    this.last = now;
  }
  private drain = () => {
    this.timer = null;
    this.refill();
    while (this.queue.length && this.tokens >= 1) { this.tokens -= 1; this.queue.shift()!(); }
    if (this.queue.length) this.timer = setTimeout(this.drain, Math.ceil(60000 / this.perMinute));
  };
  acquire(): Promise<void> {
    return new Promise((resolve) => { this.queue.push(resolve); if (!this.timer) this.drain(); });
  }
  get pending() { return this.queue.length; }
  /** Tokens available right now (no waiting) — lets optional calls skip instead of queueing. */
  get available() { this.refill(); return this.queue.length ? 0 : this.tokens; }
}

export class HttpError extends Error { constructor(public status: number, message: string) { super(message); } }

/** Cached JSON GET with in-flight de-duplication and optional rate limiting. */
export function makeFetcher(opts: { base: string; headers?: Record<string, string>; query?: Record<string, string>; limiter?: RateLimiter; timeoutMs?: number }) {
  const cache = new TTLCache<unknown>();
  const inflight = new Map<string, Promise<unknown>>();
  return async function fetchJson<T>(path: string, ttlMs: number): Promise<T> {
    const url = new URL(opts.base + path);
    for (const [k, v] of Object.entries(opts.query ?? {})) url.searchParams.set(k, v);
    const key = url.toString();
    const hit = cache.get(key, ttlMs);
    if (hit !== undefined) return hit as T;
    const running = inflight.get(key);
    if (running) return running as Promise<T>;
    const p = (async () => {
      if (opts.limiter) await opts.limiter.acquire();
      // One retry for transient failures: rate limit (429), provider errors (5xx) and timeouts.
      const once = async () => {
        const res = await fetch(url, { headers: opts.headers, signal: AbortSignal.timeout(opts.timeoutMs ?? 8000) });
        if (!res.ok) throw new HttpError(res.status, `${opts.base} ${res.status}`);
        return (await res.json()) as T;
      };
      const transient = (e: unknown) => e instanceof HttpError ? e.status === 429 || e.status >= 500 : (e as Error)?.name === "TimeoutError" || (e as Error)?.name === "AbortError" || (e as Error)?.name === "TypeError";
      try {
        let json: T;
        try { json = await once(); }
        catch (e) { if (!transient(e)) throw e; await new Promise((r) => setTimeout(r, e instanceof HttpError && e.status === 429 ? 2000 : 750)); json = await once(); }
        cache.set(key, json);
        return json;
      } catch (e) {
        const old = cache.stale(key);
        if (old !== undefined) return old as T; // serve stale data rather than nothing if the API hiccups
        throw e;
      } finally { inflight.delete(key); }
    })();
    inflight.set(key, p);
    return p;
  };
}
