import { useEffect, useRef, useState } from "react";
import { api, newIdempotencyKey } from "../api";
import { useApi } from "../lib/hooks";
import { money, num, titleCase, px, qtyFmt } from "../lib/format";
import { Seg, DataBadge } from "./ui";

const TYPES = ["market", "limit", "stop", "stop_limit", "trailing_stop", "take_profit"] as const;
type OType = (typeof TYPES)[number];
const HELP: Record<OType, string> = {
  market: "Executes immediately at the best available price. Large orders may partially fill and incur slippage.",
  limit: "Executes only at your limit price or better. Rests in the book until filled or cancelled.",
  stop: "Becomes a market order when the price crosses the stop. Sell stops sit below the price, buy stops above.",
  stop_limit: "When the stop is crossed it becomes a limit order at your limit price — may not fill in fast moves.",
  trailing_stop: "Stop that follows the price by a % or $ amount and never moves against you.",
  take_profit: "Executes as a market order when price reaches your target (sell: above current, buy: below).",
};

export function OrderTicket({ symbol: initial, onPlaced, compact }: { symbol?: string; onPlaced?: () => void; compact?: boolean }) {
  const [symbol, setSymbol] = useState(initial ?? "AAPL");
  useEffect(() => { if (initial) setSymbol(initial); }, [initial]);
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [type, setType] = useState<OType>("market");
  const [qty, setQty] = useState("10");
  const [limitPrice, setLimit] = useState("");
  const [stopPrice, setStop] = useState("");
  const [trail, setTrail] = useState("5");
  const [trailMode, setTrailMode] = useState<"pct" | "amt">("pct");
  const [tif, setTif] = useState<"gtc" | "day">("gtc");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const key = useRef(newIdempotencyKey());
  const quote = useApi<any>(symbol ? `/market/quote/${encodeURIComponent(symbol)}` : null, { poll: 4000 });
  const pf = useApi<any>("/portfolio", { poll: 8000 });
  const q = quote.data;
  const held = pf.data?.positions.find((p: any) => p.symbol === symbol);
  const refPx = type === "limit" || type === "stop_limit" ? Number(limitPrice) : type === "stop" ? Number(stopPrice) : Number(side === "buy" ? q?.ask : q?.bid);
  // Prices are in the instrument's own currency; cash moves in USD: qty × price × FX × contract size.
  const cur = q?.currency ?? "USD"; const fx = Number(q?.fxToUsd ?? 1); const mult = Number(q?.multiplier ?? 1);
  const isCrypto = /^[A-Z0-9]{2,10}-USD$/.test(symbol); const isOption = /\d{6}[CP]\d{8}$/.test(symbol);
  const estLocal = Number(qty) * (refPx || 0) * mult;
  const est = estLocal * fx;

  useEffect(() => { if (q && !limitPrice) setLimit(Number(q.price).toFixed(2)); if (q && !stopPrice) setStop((Number(q.price) * (side === "buy" ? 1.03 : 0.95)).toFixed(2)); /* eslint-disable-next-line */ }, [q?.symbol]);

  async function submit(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setMsg(null);
    try {
      const body: any = { symbol, side, type, quantity: qty, timeInForce: tif };
      if (["limit", "stop_limit", "take_profit"].includes(type)) body.limitPrice = limitPrice;
      if (["stop", "stop_limit"].includes(type)) body.stopPrice = stopPrice;
      if (type === "trailing_stop") body[trailMode === "pct" ? "trailPercent" : "trailAmount"] = trail;
      const r = await api<any>("/orders", { body, headers: { "Idempotency-Key": key.current } });
      const o = r.order;
      if (o.status === "rejected") setMsg({ ok: false, text: `Rejected: ${o.reject_reason}` });
      else { setMsg({ ok: true, text: `${titleCase(o.status)} · ${o.side} ${o.filled_qty}/${o.quantity} ${o.symbol}${o.avg_fill_price ? ` @ ${px(o.avg_fill_price, cur)}` : ""}` }); key.current = newIdempotencyKey(); }
      onPlaced?.(); pf.reload();
    } catch (err) { setMsg({ ok: false, text: (err as Error).message }); }
    finally { setBusy(false); }
  }

  return (
    <form onSubmit={submit} className="col" style={{ gap: 10 }}>
      {!compact && <label className="f">Symbol<input className="mono" value={symbol} onChange={(e) => { setSymbol(e.target.value.toUpperCase()); setLimit(""); setStop(""); }} /></label>}
      <div className="row between">
        <div><span className="mono bold">{symbol}</span> <span className="mono">{q ? px(q.price, cur) : "—"}</span></div>
        <DataBadge dataType={q?.dataType} source={q?.sourceLabel} asOf={q?.asOf} />
      </div>
      <div className="row small muted between"><span>Bid <span className="mono">{q ? num(q.bid) : "—"}</span> · Ask <span className="mono">{q ? num(q.ask) : "—"}</span></span><span>Held: <span className="mono">{held ? qtyFmt(held.quantity) : 0}</span></span></div>
      <Seg className="buysell" value={side} onChange={setSide} options={[{ v: "buy", l: "Buy", c: "b" }, { v: "sell", l: "Sell", c: "s" }]} />
      <label className="f">Order type
        <select value={type} onChange={(e) => setType(e.target.value as OType)}>{TYPES.map((t) => <option key={t} value={t}>{titleCase(t)}</option>)}</select>
      </label>
      <div className="small faint">{HELP[type]}</div>
      <label className="f">{isOption ? "Contracts (100 shares each)" : isCrypto ? `Quantity (${symbol.replace("-USD", "")})` : "Quantity (shares)"}<input className="mono" inputMode="decimal" value={qty} onChange={(e) => setQty(isCrypto ? e.target.value.replace(/[^0-9.]/g, "") : e.target.value.replace(/[^0-9]/g, ""))} /></label>
      {["stop", "stop_limit"].includes(type) && <label className="f">Stop price ({cur})<input className="mono" value={stopPrice} onChange={(e) => setStop(e.target.value)} /></label>}
      {["limit", "stop_limit", "take_profit"].includes(type) && <label className="f">{type === "take_profit" ? `Target price (${cur})` : `Limit price (${cur}${isOption ? " per share" : ""})`}<input className="mono" value={limitPrice} onChange={(e) => setLimit(e.target.value)} /></label>}
      {type === "trailing_stop" && (
        <div className="row"><label className="f grow">Trail {trailMode === "pct" ? "(%)" : `(${cur})`}<input className="mono" value={trail} onChange={(e) => setTrail(e.target.value)} /></label>
          <Seg value={trailMode} onChange={setTrailMode} options={[{ v: "pct", l: "%" }, { v: "amt", l: cur === "USD" ? "$" : cur }]} /></div>
      )}
      <label className="f">Time in force<select value={tif} onChange={(e) => setTif(e.target.value as any)}><option value="gtc">Good 'til cancelled</option><option value="day">Day</option></select></label>
      <div className="row between small"><span className="muted">Est. {side === "buy" ? "cost" : "proceeds"} (before fees/slippage)</span><span className="mono">{money(est)}</span></div>
      {cur !== "USD" && <div className="row between small"><span className="faint">In {cur} at {fx.toPrecision(5)} USD/{cur}</span><span className="mono">{px(estLocal, cur)}</span></div>}
      <div className="row between small"><span className="muted">Buying power</span><span className="mono">{money(pf.data?.totals.buyingPower)}</span></div>
      <button className={`btn block ${side}`} disabled={busy || !Number(qty)}>{busy ? "Submitting…" : `${side === "buy" ? "Buy" : "Sell"} ${qty || 0} ${symbol}`}</button>
      {msg && <div className={msg.ok ? "ok-msg" : "err"}>{msg.text}</div>}
      <div className="tiny faint">Simulated trading with virtual money. Final price, fees and fills are determined server-side.</div>
    </form>
  );
}
