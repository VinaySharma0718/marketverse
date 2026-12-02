export const n = (v: unknown) => (v === null || v === undefined || v === "" ? NaN : Number(v));
export function money(v: unknown, dp = 2) { const x = n(v); if (!isFinite(x)) return "—"; return x.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: dp, maximumFractionDigits: dp }); }
export function num(v: unknown, dp = 2) { const x = n(v); if (!isFinite(x)) return "—"; return x.toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp }); }
export function pct(v: unknown, dp = 2, sign = true) { const x = n(v); if (!isFinite(x)) return "—"; return `${sign && x > 0 ? "+" : ""}${x.toFixed(dp)}%`; }
export function signed(v: unknown, dp = 2) { const x = n(v); if (!isFinite(x)) return "—"; return `${x > 0 ? "+" : ""}${x.toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp })}`; }
export function compact(v: unknown) { const x = n(v); if (!isFinite(x)) return "—"; const a = Math.abs(x); const s = x < 0 ? "-" : ""; if (a >= 1e12) return `${s}${(a / 1e12).toFixed(2)}T`; if (a >= 1e9) return `${s}${(a / 1e9).toFixed(2)}B`; if (a >= 1e6) return `${s}${(a / 1e6).toFixed(2)}M`; if (a >= 1e3) return `${s}${(a / 1e3).toFixed(1)}K`; return `${x.toFixed(0)}`; }
export const cls = (v: unknown) => (n(v) > 0 ? "up" : n(v) < 0 ? "down" : "");
export const time = (iso: string) => new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
export const ago = (iso: string) => { const s = (Date.now() - Date.parse(iso)) / 1000; if (s < 60) return `${Math.floor(s)}s ago`; if (s < 3600) return `${Math.floor(s / 60)}m ago`; if (s < 86400) return `${Math.floor(s / 3600)}h ago`; return `${Math.floor(s / 86400)}d ago`; };
export const titleCase = (s: string) => s.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

/** Decimals that make sense for a price: 2 for normal prices, more for sub-dollar coins (DOGE 0.1834, SHIB 0.00001234). */
export function priceDp(v: unknown) { const x = Math.abs(n(v)); if (!isFinite(x) || x === 0) return 2; if (x >= 1) return 2; if (x >= 0.01) return 4; return Math.min(10, Math.ceil(-Math.log10(x)) + 3); }
/** A price in its own currency: £12.69, ¥3,384, ₹1,380.00, $0.00001234. */
export function px(v: unknown, currency = "USD") {
  const x = n(v); if (!isFinite(x)) return "—";
  const zeroDp = ["JPY", "KRW", "IDR", "CLP", "VND"].includes(currency) && Math.abs(x) >= 100;
  const dp = zeroDp ? 0 : priceDp(x);
  try { return x.toLocaleString("en-US", { style: "currency", currency, minimumFractionDigits: dp, maximumFractionDigits: dp }); }
  catch { return `${x.toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp })} ${currency}`; }
}
/** Signed amount with its currency sign: "+₹12.30", "-$1.20", "+¥45". */
export function signedPx(v: unknown, currency = "USD") { const x = n(v); if (!isFinite(x)) return "—"; const s = px(Math.abs(x), currency); return x > 0 ? `+${s}` : x < 0 ? `-${s}` : s; }
/** Large amount with its currency code: "$440.3B", "INR 4.29T", "JPY 65.5T". */
export function bigMoney(v: unknown, currency = "USD") { const c = compact(v); if (c === "—") return c; return currency === "USD" ? `$${c}` : `${currency} ${c}`; }
/** Quantity: whole shares/contracts, or up to 8 decimals for crypto. */
export function qtyFmt(v: unknown) { const x = n(v); if (!isFinite(x)) return "—"; return Number.isInteger(x) ? x.toLocaleString("en-US") : x.toLocaleString("en-US", { maximumFractionDigits: 8 }); }
