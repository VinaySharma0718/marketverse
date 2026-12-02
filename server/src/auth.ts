import { scryptSync, randomBytes, timingSafeEqual, createHash } from "node:crypto";
import type { Request, Response, NextFunction } from "express";
import type { DB } from "./db/db.js";
import { get, run } from "./db/db.js";
import { AppError, forbidden } from "./lib/errors.js";
import { uid } from "./lib/ids.js";
import { config } from "./config.js";

export function hashPassword(pw: string) {
  const salt = randomBytes(16).toString("hex");
  return `scrypt:${salt}:${scryptSync(pw, salt, 64).toString("hex")}`;
}
export function verifyPassword(pw: string, stored: string) {
  const [, salt, hash] = stored.split(":");
  if (!salt || !hash) return false;
  const a = Buffer.from(hash, "hex"); const b = scryptSync(pw, salt, 64);
  return a.length === b.length && timingSafeEqual(a, b);
}
/** Basic password policy: length, not trivially guessable, not the email. */
export function passwordProblem(pw: string, email: string): string | null {
  if (pw.length < 10) return "Password must be at least 10 characters";
  if (pw.length > 200) return "Password is too long";
  if (pw.toLowerCase().includes(email.split("@")[0].toLowerCase()) && email.split("@")[0].length >= 4) return "Password must not contain your email name";
  if (/^(.)\1+$/.test(pw) || ["password123", "1234567890", "qwertyuiop"].includes(pw.toLowerCase())) return "Password is too easy to guess";
  if (!/[a-zA-Z]/.test(pw) || !/[0-9\W]/.test(pw)) return "Use letters plus at least one number or symbol";
  return null;
}

/** Tokens are random 256-bit values; only their SHA-256 hash is stored server-side. */
export const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");

export function createSession(db: DB, userId: string) {
  const token = randomBytes(32).toString("base64url");
  const now = new Date();
  run(db, "INSERT INTO sessions(token,user_id,created_at,expires_at) VALUES (?,?,?,?)", hashToken(token), userId, now.toISOString(), new Date(now.getTime() + 30 * 864e5).toISOString());
  return token;
}

/** One-time token for email verification or password reset. */
export function issueAuthToken(db: DB, userId: string, kind: "verify" | "reset", ttlMs: number) {
  const token = randomBytes(32).toString("base64url");
  run(db, "UPDATE auth_tokens SET used_at = ? WHERE user_id = ? AND kind = ? AND used_at IS NULL", new Date().toISOString(), userId, kind);
  run(db, "INSERT INTO auth_tokens(id,token_hash,user_id,kind,expires_at,created_at) VALUES (?,?,?,?,?,?)", uid(), hashToken(token), userId, kind, new Date(Date.now() + ttlMs).toISOString(), new Date().toISOString());
  return token;
}
export function consumeAuthToken(db: DB, token: string, kind: "verify" | "reset") {
  const row = get(db, "SELECT * FROM auth_tokens WHERE token_hash = ? AND kind = ? AND used_at IS NULL AND expires_at > ?", hashToken(token), kind, new Date().toISOString());
  if (!row) throw new AppError(400, "invalid_token", "This link is invalid or has expired. Request a new one.");
  run(db, "UPDATE auth_tokens SET used_at = ? WHERE id = ?", new Date().toISOString(), row.id);
  return row.user_id as string;
}

export interface AuthedRequest extends Request { user: { id: string; email: string; display_name: string; role: string; settings: string; email_verified_at: string | null }; accountId: string }

export function requireAuth(db: DB) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const h = req.headers.authorization ?? "";
    const token = h.startsWith("Bearer ") ? h.slice(7) : "";
    const s = token ? get(db, "SELECT s.*, u.id AS uid, u.email, u.display_name, u.role, u.settings, u.email_verified_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND s.expires_at > ?", hashToken(token), new Date().toISOString()) : undefined;
    if (!s) return next(new AppError(401, "unauthorized", "Sign in required"));
    const r = req as AuthedRequest;
    r.user = { id: s.uid, email: s.email, display_name: s.display_name, role: s.role, settings: s.settings, email_verified_at: s.email_verified_at };
    // Account scoping: callers may select one of THEIR accounts; default is the primary account.
    const want = (req.headers["x-account-id"] as string) || (req.query.accountId as string) || "";
    const acct = want ? get(db, "SELECT id FROM accounts WHERE id = ? AND user_id = ?", want, s.uid) : get(db, "SELECT id FROM accounts WHERE user_id = ? AND kind = 'primary' ORDER BY created_at LIMIT 1", s.uid);
    if (want && !acct) return next(forbidden("That account does not belong to you"));
    r.accountId = acct?.id;
    next();
  };
}

/** Blocks state-changing actions until the user confirms their email (when required by config). */
export function requireVerified(req: Request, _res: Response, next: NextFunction) {
  const u = (req as AuthedRequest).user;
  if (config.requireEmailVerification && !u?.email_verified_at) return next(new AppError(403, "email_unverified", "Please verify your email address to start trading."));
  next();
}
