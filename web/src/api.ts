/** Thin API client. All financial calculations happen server-side; the client only renders results. */
const store = {
  get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string | null) => { try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* storage unavailable */ } },
};

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public body?: any) { super(message); }
}

let token = store.get("mv_token");
let accountId = store.get("mv_account");
const listeners = new Set<() => void>();
export const auth = {
  get token() { return token; },
  get accountId() { return accountId; },
  setToken(t: string | null) { token = t; store.set("mv_token", t); listeners.forEach((l) => l()); },
  setAccount(id: string | null) { accountId = id; store.set("mv_account", id); listeners.forEach((l) => l()); },
  subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; },
};

export async function api<T = any>(path: string, opts: { method?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<T> {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = `Bearer ${token}`;
  if (accountId) headers["X-Account-Id"] = accountId;
  const res = await fetch(`/api${path}`, { method: opts.method ?? (opts.body ? "POST" : "GET"), headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    if (res.status === 401 && token) auth.setToken(null);
    if (res.status === 403 && accountId && data?.error?.message?.includes("account")) auth.setAccount(null);
    if (res.status === 422 && data?.order) return data as T; // rejected order is a valid, auditable result
    throw new ApiError(res.status, data?.error?.code ?? "error", data?.error?.message ?? res.statusText, data);
  }
  return data as T;
}

export const newIdempotencyKey = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
