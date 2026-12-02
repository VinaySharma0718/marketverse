import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { api, newIdempotencyKey } from "../api";
import { useApi, useLocal } from "../lib/hooks";
import { compact, money, pct, cls, px, qtyFmt } from "../lib/format";
import { Badge, DataBadge, Empty, Loading, Seg } from "../components/ui";

/* ═════════════════════════════ World Markets ═════════════════════════════ */

/**
 * Every major exchange on one screen: headline index (real level), open/closed, and a few leaders.
 * Data: Yahoo Finance (delayed on many exchanges). Click any stock to trade it in the Trading Arena —
 * it settles in USD at the live FX rate.
 */
export function WorldMarkets() {
  const w = useApi<any>("/market/world", { poll: 30000 });
  const nav = useNavigate();
  const [region, setRegion] = useLocal("vq_world_region", "All");
  const [q, setQ] = useState(""); const [hits, setHits] = useState<any[] | null>(null);
  useEffect(() => {
    if (q.trim().length < 2) { setHits(null); return; }
    const t = setTimeout(async () => { try { setHits(await api<any[]>(`/market/search?q=${encodeURIComponent(q.trim())}`)); } catch { setHits([]); } }, 300);
    return () => clearTimeout(t);
  }, [q]);
  const regions = ["All", "Americas", "Europe", "Asia-Pacific", "Middle East & Africa"];
  const markets = (w.data?.markets ?? []).filter((m: any) => region === "All" || m.region === region);
  const open = (w.data?.markets ?? []).filter((m: any) => m.open).length;

  return (
    <div className="col" style={{ gap: 14 }}>
      <div className="page-title"><h1>World Markets</h1>{w.data?.available && <Badge kind="blue">{open} market{open === 1 ? "" : "s"} open now</Badge>}<span className="grow" /><span className="tiny faint">{w.data?.source}</span></div>
      {w.data && !w.data.available && <div className="panel panel-b">{w.data.reason}</div>}

      <section className="panel panel-b col" style={{ gap: 8 }}>
        <input placeholder="Search any stock worldwide — e.g. Tata Motors, Toyota, HSBC, Siemens, BHP…" value={q} onChange={(e) => setQ(e.target.value)} />
        {hits && (hits.length ? <table className="t"><tbody>{hits.slice(0, 10).map((h) => (
          <tr key={h.symbol} className="click" onClick={() => nav(`/?symbol=${encodeURIComponent(h.symbol)}`)}><td className="sym">{h.symbol}</td><td>{h.name}</td><td className="muted small">{h.exchange}</td><td className="num">{h.tradable ? <Badge kind="up">tradable</Badge> : <Badge>index · view only</Badge>}</td></tr>
        ))}</tbody></table> : <div className="small faint">No matches.</div>)}
      </section>

      <Seg value={region} onChange={setRegion} options={regions} />
      {!w.data ? <Loading what="Loading world markets" /> : (
        <div className="world-grid">
          {markets.map((m: any) => (
            <section key={m.id} className="panel" style={{ minWidth: 0 }}>
              <div className="panel-h"><h3>{m.name}</h3><span className={`badge ${m.open ? "up" : ""}`}>{m.open === null ? "—" : m.open ? "Open" : "Closed"}</span></div>
              <div className="panel-b col" style={{ gap: 8 }}>
                <div className="row between">
                  <div><div className="small muted">{m.index.name}</div><div className="mono bold" style={{ fontSize: 20 }}>{m.index.price ? Number(m.index.price).toLocaleString("en-US", { maximumFractionDigits: 2 }) : "—"}</div></div>
                  <div className={`mono ${cls(m.index.changePct)}`} style={{ textAlign: "right" }}>{pct(m.index.changePct)}<div className="tiny faint">{m.index.currency}</div></div>
                </div>
                {m.stocks.length > 0 && <table className="t"><tbody>{m.stocks.map((s: any) => (
                  <tr key={s.symbol} className="click" onClick={() => nav(`/?symbol=${encodeURIComponent(s.symbol)}`)}>
                    <td className="sym" style={{ width: 90 }}>{s.symbol}</td><td className="ellipsis small" style={{ maxWidth: 140 }}>{s.name}</td>
                    <td className="num mono">{s.price ? px(s.price, s.currency) : "—"}</td><td className={`num mono ${cls(s.changePct)}`}>{s.price ? pct(s.changePct) : ""}</td>
                  </tr>))}</tbody></table>}
              </div>
            </section>
          ))}
        </div>
      )}
      {w.data?.fx?.length > 0 && (
        <section className="panel"><div className="panel-h"><h3>Currencies</h3><span className="tiny faint">used to convert world stocks to your USD account</span></div>
          <div className="row wrap" style={{ gap: 18, padding: 14 }}>{w.data.fx.map((f: any) => <div key={f.symbol}><div className="small muted">{f.name}</div><div className="mono">{f.price ? Number(f.price).toFixed(4) : "—"} <span className={`small ${cls(f.changePct)}`}>{f.price ? pct(f.changePct) : ""}</span></div></div>)}</div>
        </section>
      )}
      <div className="tiny faint">World prices come from Yahoo Finance's public endpoints (no official API) and are delayed on many exchanges — typically 15–20 minutes. Index levels are view-only; stocks are tradable with virtual money during each exchange's own hours.</div>
    </div>
  );
}

/* ═════════════════════════════ Crypto ═════════════════════════════ */

export function Crypto() {
  const c = useApi<any>("/market/crypto", { poll: 5000 });
  const nav = useNavigate();
  return (
    <div className="col" style={{ gap: 14 }}>
      <div className="page-title"><h1>Crypto</h1><Badge kind="blue">24/7</Badge><Badge>fractional</Badge>{c.data?.coins?.[0] && <DataBadge dataType={c.data.coins[0].dataType} source={c.data.source} asOf={c.data.coins[0].asOf} />}<span className="grow" /><span className="tiny faint">{c.data?.source}</span></div>
      <section className="panel" style={{ minWidth: 0, overflowX: "auto" }}>
        {!c.data ? <Loading /> : !c.data.coins.length ? <Empty>{c.data.mode === "real" ? c.data.source : "No crypto data."}</Empty> :
          <table className="t"><thead><tr><th>Coin</th><th className="num">Price</th><th className="num">Change</th><th className="num">Day high</th><th className="num">Day low</th><th className="num">Volume</th><th /></tr></thead>
            <tbody>{c.data.coins.map((x: any) => (
              <tr key={x.symbol} className="click" onClick={() => nav(`/?symbol=${x.symbol}`)}>
                <td><span className="sym">{x.symbol.replace("-USD", "")}</span> <span className="muted small">{x.name}</span></td>
                <td className="num mono bold">{px(x.price)}</td><td className={`num mono ${cls(x.changePct)}`}>{pct(x.changePct)}</td>
                <td className="num mono">{x.high ? px(x.high) : "—"}</td><td className="num mono">{x.low ? px(x.low) : "—"}</td><td className="num mono">{compact(x.volume)}</td>
                <td className="num"><button className="btn sm buy" onClick={(e) => { e.stopPropagation(); nav(`/?symbol=${x.symbol}`); }}>Trade</button></td>
              </tr>))}</tbody></table>}
      </section>
      <div className="tiny faint">Crypto trades around the clock with virtual money, in fractions down to 0.00000001. Fee: 0.25% of the trade value (a typical exchange taker fee). The daily change is measured from 00:00 UTC. Prices come from Alpaca's crypto venue and can differ slightly from aggregated sites like CoinMarketCap.</div>
    </div>
  );
}

/* ═════════════════════════════ Options ═════════════════════════════ */

type Side = { symbol: string; bid: number; ask: number; last: number | null; mid: number; iv: number | null; delta: number | null; volume: number };
const f2 = (v: number | null | undefined, dp = 2) => (v === null || v === undefined || !isFinite(v) ? "—" : v.toFixed(dp));

export function Options() {
  const [params, setParams] = useSearchParams();
  const [sym, setSym] = useState((params.get("symbol") ?? "AAPL").toUpperCase());
  const [input, setInput] = useState(sym);
  const [exp, setExp] = useState<string | undefined>(undefined);
  const [width, setWidth] = useLocal<"10" | "20" | "all">("vq_opt_width", "10");
  const [sel, setSel] = useState<{ side: Side; right: "call" | "put"; strike: number; action: "buy" | "sell" } | null>(null);
  const chain = useApi<any>(`/options/chain/${encodeURIComponent(sym)}${exp ? `?expiration=${exp}` : ""}`, { poll: 15000, deps: [sym, exp] });
  const pf = useApi<any>("/portfolio", { poll: 10000 });
  const C = chain.data;
  useEffect(() => { setExp(undefined); setSel(null); }, [sym]);

  const rows = useMemo(() => {
    if (!C) return [];
    if (width === "all") return C.rows;
    const n = Number(width); const i = C.rows.findIndex((r: any) => r.strike >= C.underlyingPrice);
    const mid = i < 0 ? C.rows.length - 1 : i;
    return C.rows.slice(Math.max(0, mid - n), mid + n);
  }, [C, width]);
  const myOptions = (pf.data?.positions ?? []).filter((p: any) => p.assetClass === "option");

  // In-the-money cells are shaded (calls below the price, puts above it), like a broker's chain.
  const cell = (s: Side | null, right: "call" | "put", strike: number, itm: boolean) => {
    const x = itm ? " itm" : "";
    if (!s) return <>{[0, 1, 2, 3, 4].map((i) => <td key={i} className={`num faint${x}`}>—</td>)}</>;
    const pick = (action: "buy" | "sell") => setSel({ side: s, right, strike, action });
    const on = sel?.side.symbol === s.symbol;
    return <>
      <td className={`num mono click${x} ${on && sel?.action === "sell" ? "sel" : ""}`} onClick={() => pick("sell")} title="Sell at the bid (you must own the contract)">{f2(s.bid)}</td>
      <td className={`num mono click${x} ${on && sel?.action === "buy" ? "sel" : ""}`} onClick={() => pick("buy")} title="Buy at the ask">{f2(s.ask)}</td>
      <td className={`num mono${x}`}>{f2(s.last)}</td>
      <td className={`num mono${x}`}>{s.iv ? `${(s.iv * 100).toFixed(1)}%` : "—"}</td>
      <td className={`num mono${x}`}>{f2(s.delta)}</td>
    </>;
  };

  return (
    <div className="col" style={{ gap: 14 }}>
      <div className="page-title"><h1>Options</h1><Badge kind="blue">US equity options</Badge>{C && <DataBadge dataType={C.dataType} source={C.sourceLabel} asOf={C.asOf} />}</div>
      <section className="panel panel-b row wrap" style={{ gap: 10 }}>
        <form className="row" style={{ gap: 6 }} onSubmit={(e) => { e.preventDefault(); const s = input.trim().toUpperCase(); if (s) { setSym(s); setParams({ symbol: s }); } }}>
          <input value={input} onChange={(e) => setInput(e.target.value)} placeholder="Underlying, e.g. AAPL" style={{ width: 140 }} /><button className="btn">Load chain</button>
        </form>
        {C && <>
          <label className="row small" style={{ gap: 6 }}>Expiration<select value={C.expiration} onChange={(e) => { setExp(e.target.value); setSel(null); }}>{C.expirations.map((d: string) => <option key={d} value={d}>{d}</option>)}</select></label>
          <span className="small muted">{C.daysToExpiry} day{C.daysToExpiry === 1 ? "" : "s"} to expiry</span>
          <span className="grow" />
          <span className="small">{sym} <span className="mono bold">{money(C.underlyingPrice)}</span></span>
          <Seg value={width} onChange={setWidth} options={[{ v: "10", l: "±10 strikes" }, { v: "20", l: "±20" }, { v: "all", l: "All" }]} />
        </>}
      </section>

      <div className="opt-layout">
        <section className="panel" style={{ minWidth: 0, overflowX: "auto" }}>
          {chain.error ? <Empty>{chain.error}</Empty> : !C ? <Loading what="Loading option chain" /> : (
            <table className="t chain">
              <thead>
                <tr><th colSpan={5} className="center up">CALLS</th><th /><th colSpan={5} className="center down">PUTS</th></tr>
                <tr><th className="num">Bid</th><th className="num">Ask</th><th className="num">Last</th><th className="num">IV</th><th className="num">Delta</th><th className="center">Strike</th><th className="num">Bid</th><th className="num">Ask</th><th className="num">Last</th><th className="num">IV</th><th className="num">Delta</th></tr>
              </thead>
              <tbody>{rows.map((r: any) => (
                <tr key={r.strike}>
                  {cell(r.call, "call", r.strike, r.strike < C.underlyingPrice)}
                  <td className="center mono bold strike">{r.strike}</td>
                  {cell(r.put, "put", r.strike, r.strike > C.underlyingPrice)}
                </tr>))}</tbody>
            </table>
          )}
        </section>
        <section className="panel ticket"><OptionTicket sel={sel} underlying={sym} uPrice={C?.underlyingPrice} expiration={C?.expiration} onDone={() => pf.reload()} held={myOptions} /></section>
      </div>

      <section className="panel">
        <div className="panel-h"><h3>Your option positions</h3><span className="tiny faint">cash-settled automatically after expiry</span></div>
        {!myOptions.length ? <Empty>No option positions yet. Click an Ask price in the chain to buy a contract.</Empty> :
          <table className="t"><thead><tr><th>Contract</th><th className="num">Contracts</th><th className="num">Avg cost / contract</th><th className="num">Value / contract</th><th className="num">Market value</th><th className="num">P/L</th></tr></thead>
            <tbody>{myOptions.map((p: any) => (
              <tr key={p.symbol}><td>{p.name ?? p.symbol}<div className="tiny faint mono">{p.symbol}</div></td><td className="num mono">{qtyFmt(p.quantity)}</td><td className="num mono">{money(p.avgCost)}</td><td className="num mono">{px(p.price, p.currency ?? "USD")}{p.currency && p.currency !== "USD" && <div className="tiny faint">{money(p.priceUsd)}</div>}</td><td className="num mono">{money(p.marketValue)}</td><td className={`num mono ${cls(p.unrealizedPnl)}`}>{money(p.unrealizedPnl)} ({pct(p.unrealizedPct, 1)})</td></tr>))}</tbody></table>}
      </section>
      <div className="tiny faint">One contract controls 100 shares; prices are per share, so a $3.10 premium costs $310 per contract (+ $0.65 commission). You can buy calls and puts and sell what you own; writing (shorting) options is not enabled, so your maximum loss is the premium you paid. At expiry, in-the-money contracts are cash-settled at intrinsic value using the underlying's official close; out-of-the-money contracts expire worthless. {C?.source === "alpaca-options" && "Data: Alpaca's free indicative options feed — quotes are indicative (not exact exchange quotes) and trades are 15 minutes delayed."}</div>
    </div>
  );
}

function OptionTicket({ sel, underlying, uPrice, expiration, onDone, held }: { sel: { side: Side; right: "call" | "put"; strike: number; action: "buy" | "sell" } | null; underlying: string; uPrice?: number; expiration?: string; onDone: () => void; held: any[] }) {
  const [action, setAction] = useState<"buy" | "sell">("buy");
  const [qty, setQty] = useState("1");
  const [limit, setLimit] = useState("");
  const [busy, setBusy] = useState(false); const [msg, setMsg] = useState<{ ok: boolean; t: string } | null>(null);
  const key = useRef(newIdempotencyKey());
  useEffect(() => { if (sel) { setAction(sel.action); setLimit((sel.action === "buy" ? sel.side.ask || sel.side.mid : sel.side.bid || sel.side.mid).toFixed(2)); setMsg(null); key.current = newIdempotencyKey(); } }, [sel?.side.symbol, sel?.action]); // eslint-disable-line
  if (!sel) return <div className="panel-b col" style={{ gap: 8 }}><h3 style={{ margin: 0 }}>Trade a contract</h3><div className="small muted">Click an <b>Ask</b> price to buy a call or put, or a <b>Bid</b> to sell one you own.</div></div>;
  const n = Number(qty) || 0; const L = Number(limit) || 0;
  const cost = n * L * 100; const fee = n * 0.65;
  const breakeven = sel.right === "call" ? sel.strike + L : sel.strike - L;
  const own = held.find((p) => p.symbol === sel.side.symbol);
  async function place() {
    setBusy(true); setMsg(null);
    try {
      const r = await api<any>("/orders", { body: { symbol: sel!.side.symbol, side: action, type: "limit", quantity: qty, limitPrice: limit }, headers: { "Idempotency-Key": key.current } });
      const o = r.order;
      if (o.status === "rejected") setMsg({ ok: false, t: o.reject_reason });
      else { setMsg({ ok: true, t: o.status === "filled" ? `Done: ${o.side === "buy" ? "bought" : "sold"} ${o.filled_qty} contract(s) @ $${Number(o.avg_fill_price).toFixed(2)} per share` : `Order placed, waiting: ${o.side} ${o.quantity} contract(s). Options trade 9:30–16:00 New York time; it fills when the market is open and the premium reaches your limit. Cancel any time under Orders & history.` }); key.current = newIdempotencyKey(); }
      onDone();
    } catch (e) { setMsg({ ok: false, t: (e as Error).message }); } finally { setBusy(false); }
  }
  return (
    <div className="panel-b col" style={{ gap: 10 }}>
      <div><div className="bold">{underlying} ${sel.strike} {sel.right === "call" ? "Call" : "Put"}</div><div className="tiny faint mono">{sel.side.symbol} · exp {expiration}</div></div>
      <div className="seg buysell" style={{ display: "grid", gridTemplateColumns: "1fr 1fr" }}>
        <button className={action === "buy" ? "on b" : ""} onClick={() => setAction("buy")} style={{ padding: 8, fontWeight: 600 }}>Buy</button>
        <button className={action === "sell" ? "on s" : ""} onClick={() => setAction("sell")} style={{ padding: 8, fontWeight: 600 }}>Sell</button>
      </div>
      <div className="row between small"><span className="faint">Bid / Ask</span><span className="mono">{f2(sel.side.bid)} / {f2(sel.side.ask)}</span></div>
      <label className="f">Limit price (per share)<div className="stepper"><input className="mono" value={limit} onChange={(e) => setLimit(e.target.value)} /><button onClick={() => setLimit(Math.max(0.01, L - 0.05).toFixed(2))}>−</button><button onClick={() => setLimit((L + 0.05).toFixed(2))}>+</button></div></label>
      <label className="f">Contracts (100 shares each)<div className="stepper"><input className="mono" value={qty} onChange={(e) => setQty(e.target.value.replace(/\D/g, ""))} /><button onClick={() => setQty(String(Math.max(1, n - 1)))}>−</button><button onClick={() => setQty(String(n + 1))}>+</button></div></label>
      <div className="row between"><span className="muted">{action === "buy" ? "Premium" : "Proceeds"}</span><span className="mono bold">{money(cost)}</span></div>
      <div className="row between small"><span className="faint">Commission</span><span className="mono">{money(fee)}</span></div>
      {action === "buy" ? <>
        <div className="row between small"><span className="faint">Breakeven at expiry</span><span className="mono">{money(breakeven)}</span></div>
        <div className="row between small"><span className="faint">Max loss</span><span className="mono down">{money(cost + fee)}</span></div>
        <Payoff right={sel.right} strike={sel.strike} premium={L} qty={n} spot={uPrice} />
      </> : <div className="row between small"><span className="faint">You own</span><span className="mono">{own ? qtyFmt(own.quantity) : 0} contracts</span></div>}
      <button className={`btn block ${action}`} style={{ height: 40, fontWeight: 600 }} disabled={busy || !n || !L} onClick={place}>{busy ? "Placing…" : `${action === "buy" ? "Buy" : "Sell"} ${n} contract${n === 1 ? "" : "s"}`}</button>
      {msg && <div className={msg.ok ? "ok-msg" : "err"}>{msg.t}</div>}
      <div className="tiny faint">Limit order: fills when the {action === "buy" ? "ask falls to" : "bid rises to"} your price during US market hours.</div>
    </div>
  );
}

/** Profit/loss at expiry across underlying prices (long call or put). */
function Payoff({ right, strike, premium, qty, spot }: { right: "call" | "put"; strike: number; premium: number; qty: number; spot?: number }) {
  if (!qty || !premium) return null;
  const lo = strike * 0.8, hi = strike * 1.2, W = 260, H = 90;
  const pl = (S: number) => ((right === "call" ? Math.max(0, S - strike) : Math.max(0, strike - S)) - premium) * 100 * qty;
  const pts = Array.from({ length: 41 }, (_, i) => lo + ((hi - lo) * i) / 40).map((S) => [S, pl(S)] as const);
  const ys = pts.map((p) => p[1]); const ymin = Math.min(...ys), ymax = Math.max(...ys, 1);
  const X = (S: number) => ((S - lo) / (hi - lo)) * W, Y = (v: number) => H - ((v - ymin) / (ymax - ymin || 1)) * H;
  return (
    <div><div className="tiny faint">P/L at expiry</div>
      <svg width="100%" viewBox={`0 0 ${W} ${H}`} style={{ display: "block" }}>
        <line x1={0} x2={W} y1={Y(0)} y2={Y(0)} stroke="var(--border-strong)" strokeDasharray="3 3" />
        {spot && spot > lo && spot < hi && <line x1={X(spot)} x2={X(spot)} y1={0} y2={H} stroke="var(--accent)" strokeDasharray="2 3" />}
        <polyline fill="none" stroke="var(--up)" strokeWidth={2} points={pts.map(([S, v]) => `${X(S)},${Y(v)}`).join(" ")} />
      </svg>
      <div className="row between tiny faint"><span>{money(lo, 0)}</span><span>{spot ? `now ${money(spot)}` : ""}</span><span>{money(hi, 0)}</span></div>
    </div>
  );
}
