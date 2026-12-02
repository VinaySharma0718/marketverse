import { randomUUID, randomBytes } from "node:crypto";
export const uid = () => randomUUID();
export const shortCode = (n = 6) => randomBytes(n).toString("base64url").replace(/[^A-Za-z0-9]/g, "").slice(0, n).toUpperCase();
export const nowIso = () => new Date().toISOString();
