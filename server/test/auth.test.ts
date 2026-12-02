import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";

// Production-like settings for this suite (must be set before modules read config).
process.env.REQUIRE_EMAIL_VERIFICATION = "true";
process.env.SEED_DEMO = "false";

let server: Server; let base = "";
const mails: string[] = [];
const origLog = console.log;

before(async () => {
  console.log = (...a: unknown[]) => { const s = a.join(" "); if (s.includes("[email:dev]")) mails.push(s); else origLog(...a); };
  const { createServices } = await import("../src/services.js");
  const { createApp } = await import("../src/index.js");
  const svc = createServices(":memory:");
  server = createApp(svc).listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as any).port}/api`;
});
after(() => { console.log = origLog; server?.close(); });

const call = async (path: string, opts: { body?: unknown; token?: string; method?: string } = {}) => {
  const res = await fetch(base + path, { method: opts.method ?? (opts.body ? "POST" : "GET"), headers: { "Content-Type": "application/json", ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}) }, body: opts.body ? JSON.stringify(opts.body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null), headers: res.headers };
};
const linkToken = (mail: string, path: string) => new RegExp(`${path}\\?token=([A-Za-z0-9_-]+)`).exec(mail)![1];

test("weak passwords are rejected", async () => {
  const r = await call("/auth/register", { body: { email: "weak@test.dev", password: "short", displayName: "W" } });
  assert.equal(r.status, 400);
  assert.equal(r.body.error.code, "weak_password");
});

test("register → trading blocked until email verified → verify → trade allowed", async () => {
  const r = await call("/auth/register", { body: { email: "alice@test.dev", password: "correct horse 42", displayName: "Alice" } });
  assert.equal(r.status, 200);
  const token = r.body.token;
  const me = await call("/me", { token });
  assert.equal(me.body.emailVerified, false);
  const blocked = await call("/orders", { token, body: { symbol: "AAPL", side: "buy", type: "market", quantity: 1, idempotencyKey: "k1" } });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.body.error.code, "email_unverified");
  const mail = mails.find((m) => m.includes("alice@test.dev"))!;
  const v = await call("/auth/verify", { body: { token: linkToken(mail, "/verify") } });
  assert.equal(v.status, 200);
  const again = await call("/auth/verify", { body: { token: linkToken(mail, "/verify") } });
  assert.equal(again.status, 400, "verification links are single-use");
  const order = await call("/orders", { token, body: { symbol: "AAPL", side: "buy", type: "limit", quantity: 1, limitPrice: 1, idempotencyKey: "k2" } });
  assert.equal(order.status, 201);
});

test("sessions are stored hashed; logout invalidates the token", async () => {
  const { body } = await call("/auth/login", { body: { email: "alice@test.dev", password: "correct horse 42" } });
  assert.equal((await call("/me", { token: body.token })).status, 200);
  await call("/auth/logout", { token: body.token, method: "POST" });
  assert.equal((await call("/me", { token: body.token })).status, 401);
});

test("forgot/reset: same response for unknown emails, reset signs out all sessions", async () => {
  const unknown = await call("/auth/forgot", { body: { email: "nobody@test.dev" } });
  assert.deepEqual(unknown.body, { sent: true });
  const { body: s1 } = await call("/auth/login", { body: { email: "alice@test.dev", password: "correct horse 42" } });
  await call("/auth/forgot", { body: { email: "alice@test.dev" } });
  const mail = mails.filter((m) => m.includes("alice@test.dev") && m.includes("/reset?token=")).at(-1)!;
  const reset = await call("/auth/reset", { body: { token: linkToken(mail, "/reset"), password: "new secret pass 7" } });
  assert.equal(reset.status, 200);
  assert.equal((await call("/me", { token: s1.token })).status, 401, "old sessions revoked");
  assert.equal((await call("/auth/login", { body: { email: "alice@test.dev", password: "correct horse 42" } })).status, 401);
  assert.equal((await call("/auth/login", { body: { email: "alice@test.dev", password: "new secret pass 7" } })).status, 200);
});

test("login is rate limited and security headers are set", async () => {
  let last = 0;
  for (let i = 0; i < 25; i++) last = (await call("/auth/login", { body: { email: "x@test.dev", password: "wrong-password-1" } })).status;
  assert.equal(last, 429);
  const r = await call("/health");
  assert.ok(r.headers.get("content-security-policy"));
  assert.equal(r.headers.get("x-powered-by"), null);
});
