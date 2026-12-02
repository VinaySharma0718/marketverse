import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

/**
 * Bridge between the Node.js backend and the MERIDIAN C++ matching engine (engine/).
 *
 * The engine is a separate native program. Node talks to it over stdin/stdout:
 *  • `meridian bench …`  — one process per benchmark, prints one JSON line per implementation.
 *  • `meridian serve …`  — line protocol used by the playground (NEW/CXL/MOD/BOOK).
 * Separate processes keep the C++ code isolated: a crash can't take down the web server, and the
 * engine's single-threaded ownership of the book is preserved (Node never touches the book directly).
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../..");

export function enginePath(): string | null {
  const candidates = [process.env.MERIDIAN_ENGINE_PATH, path.join(repoRoot, "engine", "build", process.platform === "win32" ? "meridian.exe" : "meridian")].filter(Boolean) as string[];
  return candidates.find((p) => fs.existsSync(p)) ?? null;
}

export const IMPLS = ["map_list", "pooled_map", "ladder"] as const;
export const PROFILES = ["balanced", "deep", "aggressive"] as const;
export type Impl = (typeof IMPLS)[number];

export interface BenchParams { impl: Impl | "all"; orders: number; seed: number; producers: number; repeat: number; profile: (typeof PROFILES)[number] }

let running = false; // one benchmark at a time: they compete for the same CPU and would distort each other

function run(args: string[], input: string | null, timeoutMs: number): Promise<string> {
  const bin = enginePath();
  if (!bin) return Promise.reject(new Error("The C++ engine isn't built on this server (engine/build/meridian missing)."));
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    let out = ""; let err = "";
    const timer = setTimeout(() => { p.kill(); reject(new Error("Engine timed out")); }, timeoutMs);
    p.stdout.on("data", (d) => { out += d; if (out.length > 5_000_000) p.kill(); });
    p.stderr.on("data", (d) => { err += d; });
    p.on("error", (e) => { clearTimeout(timer); reject(e); });
    p.on("close", (code) => { clearTimeout(timer); code === 0 ? resolve(out) : reject(new Error(err.trim() || `engine exited with code ${code}`)); });
    if (input !== null) p.stdin.end(input); else p.stdin.end();
  });
}

export async function runBenchmark(b: BenchParams) {
  if (running) throw new Error("Another benchmark is running — try again in a few seconds.");
  running = true;
  try {
    // Each implementation runs in its OWN process so memory measurements don't contaminate each other.
    const impls = b.impl === "all" ? [...IMPLS] : [b.impl];
    const results = [];
    for (const impl of impls) {
      const out = await run(["bench", "--impl", impl, "--orders", String(b.orders), "--seed", String(b.seed), "--producers", String(b.producers), "--repeat", String(b.repeat), "--profile", b.profile], null, 180_000);
      results.push(JSON.parse(out.trim().split("\n").pop()!));
    }
    return { results, machine: { platform: `${os.type()} ${os.arch()}`, cpus: os.cpus().length, cpuModel: os.cpus()[0]?.model ?? "unknown", node: process.version } };
  } finally { running = false; }
}

/** Price range (1-cent ticks each side of the reference) the ladder book pre-allocates: ±50%, capped at ±200,000 ticks (≈ 30 MB). */
export const ladderBand = (refTicks: number) => Math.min(200_000, Math.max(100, Math.round(refTicks * 0.5)));

/** Run a short scripted session through `meridian serve` and return every engine event + the final book. */
export interface PlaygroundOrder { action?: "new" | "cancel" | "modify"; id?: number; owner: number; side: "buy" | "sell"; type: "limit" | "market"; price?: number; qty: number }
export async function runPlayground(orders: PlaygroundOrder[], impl: Impl = "ladder") {
  const toTicks = (p: number) => Math.round(p * 100);
  const ref = toTicks(orders.find((o) => o.price)?.price ?? 100);
  let nextId = 1;
  const lines: string[] = []; const ids: number[] = [];
  for (const o of orders) {
    if (o.action === "cancel") { lines.push(`CXL ${o.id}`); ids.push(o.id ?? 0); continue; }
    if (o.action === "modify") { lines.push(`MOD ${o.id} ${toTicks(o.price ?? 0)} ${Math.floor(o.qty)}`); ids.push(o.id ?? 0); continue; }
    const id = nextId++;
    ids.push(id);
    lines.push(`NEW ${id} ${o.owner} ${o.side === "buy" ? "B" : "S"} ${o.type === "market" ? "M" : "L"} ${o.type === "market" ? 0 : toTicks(o.price ?? 0)} ${Math.floor(o.qty)}`);
  }
  lines.push("BOOK 20");
  const out = await run(["serve", "--impl", impl, "--ref", String(ref), "--band", String(ladderBand(ref))], lines.join("\n") + "\n", 10_000);
  // Parse replies: events accumulate until the OK/REJ line that closes each command.
  const steps: { orderId: number; command: string; trades: any[]; stpCancelled: number[]; result: any }[] = [];
  let cur = { trades: [] as any[], stp: [] as number[] };
  const bids: { price: number; qty: number }[] = []; const asks: { price: number; qty: number }[] = [];
  let i = 0;
  for (const raw of out.split("\n")) {
    const p = raw.trim().split(" ");
    if (p[0] === "T") cur.trades.push({ buyId: +p[1], sellId: +p[2], price: +p[3] / 100, qty: +p[4], aggressor: p[5] === "B" ? "buy" : "sell" });
    else if (p[0] === "X") cur.stp.push(+p[1]);
    else if (p[0] === "OK" || p[0] === "REJ") {
      steps.push({ orderId: ids[i], command: lines[i], trades: cur.trades, stpCancelled: cur.stp, result: p[0] === "OK" ? { status: "ok", filled: +p[2], remaining: +p[3], rested: p[4] === "1" } : { status: "rejected", reason: p[2] } });
      cur = { trades: [], stp: [] }; i++;
    } else if (p[0] === "B") bids.push({ price: +p[1] / 100, qty: +p[2] });
    else if (p[0] === "A") asks.push({ price: +p[1] / 100, qty: +p[2] });
  }
  return { impl, steps, book: { bids, asks } };
}

/** Market-making laboratory (`meridian mm`): 4 strategies × regimes × sessions through the real C++ matching engine. */
export interface MMParams { price: number; volDaily: number; sessions: number; steps: number; regime: string; gamma: number; k: number; lambda: number; seed: number; pathRegime: string }
export async function runMarketMaking(p: MMParams) {
  if (running) throw new Error("The engine is busy with another job — try again in a few seconds.");
  running = true;
  try {
    const out = await run(["mm", "--price", String(p.price), "--vol", String(p.volDaily), "--sessions", String(p.sessions), "--steps", String(p.steps), "--regime", p.regime,
      "--gamma", String(p.gamma), "--k", String(p.k), "--lambda", String(p.lambda), "--seed", String(p.seed), "--path-regime", p.pathRegime], null, 120_000);
    return JSON.parse(out.trim());
  } finally { running = false; }
}

/**
 * MERIDIAN simulated depth for a real symbol. A deterministic market-maker ladder is built around the
 * live reference price (spread and level spacing scale with price), submitted through the C++ engine,
 * and the engine's aggregated book is returned. This is NOT the real exchange's order book — free data
 * plans don't include full depth — and the API labels it as simulated.
 */
const bookCache = new Map<string, { at: number; data: any }>();
export async function simulatedDepth(symbol: string, reference: number, levels = 8) {
  const key = `${symbol}:${reference.toFixed(2)}:${levels}`;
  const c = bookCache.get(key);
  if (c && Date.now() - c.at < 5000) return c.data;
  // The engine works in integer cents. Sub-dollar coins (DOGE, SHIB…) are scaled up so they still get
  // distinct price levels, and expensive instruments (BTC) trade in fractional lots — then scaled back.
  // Very expensive instruments (BTC ≈ $59k, BRK.A ≈ $712k) are scaled down to below $10,000 the same way, so
  // the ladder never needs more than a few hundred thousand levels.
  const pxScale = reference < 1 ? 10 ** (Math.ceil(-Math.log10(reference)) + 3) : reference > 10_000 ? 10 ** -Math.ceil(Math.log10(reference / 10_000)) : 1;
  const lot = reference < 1 ? 10 ** Math.ceil(Math.log10(100 / reference)) : reference >= 1000 ? 10 ** Math.floor(Math.log10(5000 / reference)) : 1;
  const ref = reference * pxScale;
  const tick = 0.01;
  const halfSpread = Math.max(tick, Math.round((ref * 0.0001) / tick) * tick);
  const step = Math.max(tick, Math.round((ref * 0.0003) / tick) * tick);
  // Deterministic sizes per symbol + minute, so the ladder is stable between refreshes.
  let seed = [...`${symbol}${Math.floor(Date.now() / 60000)}`].reduce((h, ch) => (Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0), 2166136261);
  const rnd = () => { seed = (Math.imul(seed ^ (seed >>> 15), 2246822507) >>> 0); seed = (Math.imul(seed ^ (seed >>> 13), 3266489909) >>> 0); return ((seed ^ (seed >>> 16)) >>> 0) / 4294967296; };
  const orders: PlaygroundOrder[] = [];
  for (let i = 0; i < levels; i++) {
    const depthBoost = 1 + i * 0.35;   // more size further from the touch, like real books
    for (let k = 0; k < 2; k++) {       // two orders per level → shows aggregation by the engine
      orders.push({ owner: 10 + k, side: "buy", type: "limit", price: +(ref - halfSpread - i * step).toFixed(2), qty: Math.round((1 + rnd() * 4) * depthBoost) * 50 });
      orders.push({ owner: 20 + k, side: "sell", type: "limit", price: +(ref + halfSpread + i * step).toFixed(2), qty: Math.round((1 + rnd() * 4) * depthBoost) * 50 });
    }
  }
  const out = await runPlayground(orders, "ladder");
  const unscale = (l: any) => ({ ...l, price: +(l.price / pxScale).toPrecision(8), qty: +(l.qty * lot).toPrecision(10) });
  const data = { symbol, reference, bids: out.book.bids.slice(0, levels).map(unscale), asks: out.book.asks.slice(0, levels).map(unscale), source: "MERIDIAN C++ engine — simulated market-maker liquidity around the live reference price (not the real exchange book)", dataType: "simulated" };
  bookCache.set(key, { at: Date.now(), data });
  if (bookCache.size > 500) bookCache.delete(bookCache.keys().next().value!);
  return data;
}
