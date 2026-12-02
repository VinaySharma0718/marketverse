import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { api, auth } from "../api";

/** Fetch + optional polling. Re-runs when deps or the active account change. */
export function useApi<T = any>(path: string | null, opts: { poll?: number; deps?: unknown[] } = {}) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(!!path);
  const acct = useAuth().accountId;
  const mounted = useRef(true);
  const load = useCallback(async () => {
    if (!path) return;
    try { const d = await api<T>(path); if (mounted.current) { setData(d); setError(null); } }
    catch (e) { if (mounted.current) setError((e as Error).message); }
    finally { if (mounted.current) setLoading(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, acct, ...(opts.deps ?? [])]);
  useEffect(() => {
    mounted.current = true; setLoading(!!path); load();
    if (!opts.poll) return () => { mounted.current = false; };
    const t = setInterval(load, opts.poll);
    return () => { mounted.current = false; clearInterval(t); };
  }, [load, opts.poll]);
  return { data, error, loading, reload: load, setData };
}

export function useAuth() {
  useSyncExternalStore(auth.subscribe, () => `${auth.token}|${auth.accountId}`, () => "");
  return { token: auth.token, accountId: auth.accountId };
}

export function useLocal<T>(key: string, initial: T): [T, (v: T) => void] {
  const [v, setV] = useState<T>(() => { try { const s = localStorage.getItem(key); return s ? JSON.parse(s) : initial; } catch { return initial; } });
  const set = (x: T) => { setV(x); try { localStorage.setItem(key, JSON.stringify(x)); } catch { /* ignore */ } };
  return [v, set];
}

/** Market meta (data mode, featured instruments, benchmarks) — fetched once per page load. */
let metaPromise: Promise<any> | null = null;
export function useMeta() {
  const [m, setM] = useState<any>(null);
  useEffect(() => {
    metaPromise ??= fetch("/api/market/meta").then((r) => r.json()).catch(() => { metaPromise = null; return null; });
    metaPromise.then(setM);
  }, []);
  return m as null | { mode: "real" | "simulated"; benchmark: string; featured: { benchmarks: { symbol: string; name: string }[]; indices: any[]; international: any[]; sectors: any[]; volatility: any }; session: any; providers: { label: string }[] };
}
