import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { api, newIdempotencyKey } from "../api";
import { useApi, useLocal } from "../lib/hooks";
import { compact, money, num, pct, cls, signed, px, priceDp, qtyFmt, signedPx } from "../lib/format";
import { DataBadge, Empty, Seg, Sparkline, Badge } from "../components/ui";
import { PriceChart, type ChartType, type Indicators } from "../components/PriceChart";

const TF: { v: string; l: string }[] = [{ v: "1D", l: "1D" }, { v: "5D", l: "1W" }, { v: "1M", l: "1M" }, { v: "3M", l: "3M" }, { v: "1Y", l: "1Y" }, { v: "5Y", l: "ALL" }];
const DEFAULT_IND: Indicators = { sma20: false, sma50: false, ema20: false, bb: false, volume: true, rsi: false, macd: false };
const FEED = ["AAPL", "NVDA", "MSFT", "TSLA", "AMZN", "META", "GOOGL", "SPY", "QQQ", "AMD", "JPM", "NFLX"];

/** Trading Arena — the VirtuaQuest home screen: chart, simulated depth, order entry, portfolio, QuantLab, feed, leaderboard. Works for US & world stocks, crypto and option contracts. */
export function Arena() {
  const [params, setParams] = useSearchParams();
  const [lastSym, setLastSym] = useLocal("mv_arena_symbol", "AAPL");
  // Option contracts expire, so the home screen only remembers stocks, world stocks and crypto.
  const isContract = (s: string) => /\d{6}[CP]\d{8}$/.test(s);
  const symbol = (params.get("symbol") ?? (isContract(lastSym) ? "AAPL" : lastSym)).toUpperCase();
  useEffect(() => { if (symbol !== lastSym && !isContract(symbol)) setLastSym(symbol); }, [symbol]); // eslint-disable-line
  const [range, setRange] = useLocal("mv_arena_range", "1D");
  const [ctype, setCtype] = useLocal<ChartType>("mv_arena_ctype", "candles");
  const [ind, setInd] = useLocal<Indicators>("mv_arena_ind", DEFAULT_IND);
  const [indOpen, setIndOpen] = useState(false);

  const q = useApi<any>(`/market/quote/${encodeURIComponent(symbol)}`, { poll: 3000, deps: [symbol] });
  const f = useApi<any>(`/market/fundamentals/${encodeURIComponent(symbol)}`, { deps: [symbol] });
  const sec = useApi<any>(`/market/security/${encodeURIComponent(symbol)}`, { deps: [symbol] });
  const hist = useApi<any>(`/market/history/${encodeURIComponent(symbol)}?range=${range}`, { poll: range === "1D" ? 15000 : 60000, deps: [symbol, range] });
  const book = useApi<any>(`/meridian/book/${encodeURIComponent(symbol)}?levels=7`, { poll: 5000, deps: [symbol] });
  const cross = useApi<any>(`/market/cross-listing/${encodeURIComponent(symbol)}`, { poll: 30000, deps: [symbol] });
  const Q = q.data; const F = f.data;
  const cur = Q?.currency ?? "USD";
  const bars = hist.data?.bars ?? [];

  return (
    <div className="arena">
      {/* ── Chart card ── */}
      <section className="panel chart-card" style={{ minWidth: 0 }}>
        <div className="sym-head">
          <div className="row" style={{ gap: 12 }}>
            <div className="logo">{F?.logo ? <img src={F.logo} alt="" style={{ width: "100%", height: "100%", objectFit: "contain" }} /> : symbol[0]}</div>
            <div><div className="bold" style={{ fontSize: 18 }}>{symbol}</div><div className="small muted ellipsis" style={{ maxWidth: 180 }}>{sec.data?.name ?? Q?.name ?? "—"}</div></div>
          </div>
          <div><div className="mono bold" style={{ fontSize: 24 }}>{Q ? px(Q.price, cur) : "—"}</div>{Q && <div className={`mono small ${cls(Q.change)}`}>{Number(Q.change) >= 0 ? "▲" : "▼"} {signedPx(Q.change, cur)} ({pct(Q.changePct)})</div>}</div>
          {Q?.exchange && <div className="metric"><div className="k">Market</div><div className="v small">{Q.exchange}{Q.marketOpen !== undefined && <span className={Q.marketOpen ? "up" : "faint"}> · {Q.marketOpen ? "open" : "closed"}</span>}</div></div>}
          {Q?.option && <div className="metric"><div className="k">Option</div><div className="v small">{Q.option.right.toUpperCase()} ${Q.option.strike} · exp {Q.option.expiration}{Q.option.iv ? ` · IV ${(Q.option.iv * 100).toFixed(1)}%` : ""}</div></div>}
          {Number(Q?.volume) > 0 && <div className="metric"><div className="k">Volume</div><div className="v">{compact(Q.volume)}</div></div>}
          {Number(F?.marketCap) > 0 && <div className="metric"><div className="k">Market Cap</div><div className="v">${compact(F.marketCap)}</div></div>}
          {Q?.week52High && <div className="metric"><div className="k">52W High</div><div className="v">{px(Q.week52High, cur)}</div></div>}
          {Q?.week52Low && <div className="metric"><div className="k">52W Low</div><div className="v">{px(Q.week52Low, cur)}</div></div>}
          <div className="grow" />
          <DataBadge dataType={Q?.dataType} source={Q?.sourceLabel} asOf={Q?.asOf} />
        </div>
        {cross.data && !cross.data.none && <CrossListingStrip x={cross.data} />}
        <div className="row wrap" style={{ padding: "8px 12px", gap: 8, borderBottom: "1px solid var(--border)" }}>
          <Seg value={range} onChange={setRange} options={TF} />
          <div style={{ position: "relative" }}>
            <button className="btn sm" onClick={() => setIndOpen(!indOpen)}>Indicators ▾</button>
            {indOpen && <div className="popover" style={{ left: 0, right: "auto", width: 200, padding: 10 }} onMouseLeave={() => setIndOpen(false)}>
              {([["sma20", "SMA 20"], ["sma50", "SMA 50"], ["ema20", "EMA 20"], ["bb", "Bollinger Bands"], ["volume", "Volume"], ["rsi", "RSI (14)"], ["macd", "MACD"]] as [keyof Indicators, string][]).map(([k, l]) => <label key={k} className="checkbox" style={{ display: "flex", padding: "3px 0" }}><input type="checkbox" checked={ind[k]} onChange={() => setInd({ ...ind, [k]: !ind[k] })} />{l}</label>)}
            </div>}
          </div>
          <Seg value={ctype} onChange={setCtype} options={[{ v: "candles", l: "Candles" }, { v: "line", l: "Line" }, { v: "area", l: "Area" }]} />
          <div className="grow" />
          <Link className="btn sm ghost" to={`/terminal/${encodeURIComponent(symbol)}`}>Full terminal ↗</Link>
        </div>
        {Q?.option ? <Empty>Option contracts have no chart here — see the full chain on the <Link to={`/options?symbol=${Q.option.underlying}`}>Options page</Link>.</Empty> : bars.length ? <PriceChart currency={cur} bars={bars} type={ctype} ind={ind} drawings={[]} height={330} /> : <Empty>{hist.loading ? "Loading chart…" : "No price history"}</Empty>}
      </section>

      {/* ── Order book (MERIDIAN simulated depth) ── */}
      <section className="panel book" style={{ display: "flex", flexDirection: "column" }}>
        <div className="panel-h"><h3>Order Book</h3><Badge kind="sim">MERIDIAN sim</Badge></div>
        <OrderBook data={book.data} quote={Q} />
        <div className="tiny faint" style={{ padding: "8px 12px" }}>Depth is generated by MERIDIAN's C++ engine around the live price. Real full-depth data isn't included in free data plans.</div>
      </section>

      {/* ── Order entry ── */}
      <section className="panel ticket"><ArenaTicket symbol={symbol} quote={Q} tradable={sec.data ? !!sec.data.tradable : !!Q} /* if the security lookup failed, a live quote is enough: the server still validates every order */ /></section>

      {/* ── Bottom row ── */}
      <div className="bottom">
        <PortfolioCard />
        <QuantLabCard symbol={symbol} />
        <MarketFeed />
        <LeaderboardCard />
      </div>
    </div>
  );
}

/** Links a company's other listing (e.g. HDFCBANK.NS ↔ HDB) and compares home price × FX × ADR ratio with the US price. */
function CrossListingStrip({ x }: { x: any }) {
  const nav = useNavigate();
  const other = x.viewing === "us" ? x.home : x.us;
  const p = x.parity;
  return (
    <div className="cross-strip">
      <span className="small"><b>{x.name}</b> also trades as{" "}
        <button className="linkish mono" onClick={() => nav(`/?symbol=${encodeURIComponent(other.symbol)}`)}>{other.symbol}</button>
        {other.price && <> at <b className="mono">{px(other.price, other.currency)}</b> <span className={`small ${cls(other.changePct)}`}>{pct(other.changePct)}</span></>}
        {other.exchange && <span className="faint"> · {other.exchange}</span>}
      </span>
      {p && <span className="small muted">
        1 {x.us.symbol} = {x.ratio} {x.home.symbol} share{x.ratio === 1 ? "" : "s"} → {px(x.home.price, x.home.currency)} × {x.ratio} = <b className="mono">{money(p.homeInUsd)}</b> vs <b className="mono">{money(x.us.price)}</b> in New York
        {" "}(<span className={Math.abs(p.premiumPct) < 0.5 ? "" : p.premiumPct > 0 ? "up" : "down"}>{p.premiumPct > 0 ? "+" : ""}{p.premiumPct.toFixed(2)}% {p.premiumPct >= 0 ? "premium" : "discount"}</span>)
      </span>}
      <span className="tiny faint" title={x.note}>Why different? ⓘ</span>
    </div>
  );
}

function OrderBook({ data, quote }: { data: any; quote: any }) {
  if (!data) return <Empty>Loading depth…</Empty>;
  let cum = 0;
  const asks = data.asks.map((a: any) => ({ ...a, total: (cum += a.qty * a.price) })).reverse();
  cum = 0;
  const bids = data.bids.map((b: any) => ({ ...b, total: (cum += b.qty * b.price) }));
  const max = Math.max(1e-12, ...data.asks.map((a: any) => a.qty), ...data.bids.map((b: any) => b.qty));
  const dp = priceDp(data.reference); const currency: string = quote?.currency ?? "USD";
  return (
    <div className="book-table">
      <div className="row-a tiny faint" style={{ color: "var(--text-3)" }}><span style={{ color: "var(--text-3)" }}>Price ({currency})</span><span style={{ textAlign: "right" }}>Quantity</span><span style={{ textAlign: "right" }}>Total</span></div>
      {asks.map((a: any) => <div key={`a${a.price}`} className="row-a"><span className="bar" style={{ width: `${(a.qty / max) * 100}%`, background: "var(--down)" }} /><span>{num(a.price, dp)}</span><span style={{ textAlign: "right" }}>{qtyFmt(a.qty)}</span><span style={{ textAlign: "right" }} className="muted">{num(a.total, 0)}</span></div>)}
      <div className="book-mid"><span className={cls(quote?.change)}>{quote ? px(quote.price, currency) : "—"}</span>{quote && <span className={`small ${cls(quote.changePct)}`}>{Number(quote.changePct) >= 0 ? "▲" : "▼"} {pct(quote.changePct)}</span>}</div>
      {bids.map((b: any) => <div key={`b${b.price}`} className="row-b"><span className="bar" style={{ width: `${(b.qty / max) * 100}%`, background: "var(--up)" }} /><span>{num(b.price, dp)}</span><span style={{ textAlign: "right" }}>{qtyFmt(b.qty)}</span><span style={{ textAlign: "right" }} className="muted">{num(b.total, 0)}</span></div>)}
    </div>
  );
}

const TYPES = [["market", "Market Order"], ["limit", "Limit Order"], ["stop", "Stop Order"], ["stop_limit", "Stop-Limit Order"], ["trailing_stop", "Trailing Stop"], ["take_profit", "Take Profit"]] as const;
function ArenaTicket({ symbol, quote, tradable }: { symbol: string; quote: any; tradable: boolean }) {
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [type, setType] = useState<string>("limit");
  const [price, setPrice] = useState(""); const [stop, setStop] = useState(""); const [trail, setTrail] = useState("5");
  const [qty, setQty] = useState("100");
  // Units: whole shares, whole option contracts (×100 shares), or fractional crypto.
  const isCrypto = /^[A-Z0-9]{2,10}-USD$/.test(symbol); const isOption = quote?.assetClass === "option" || /\d{6}[CP]\d{8}$/.test(symbol);
  const cur = quote?.currency ?? "USD"; const mult = Number(quote?.multiplier ?? 1); const fx = Number(quote?.fxToUsd ?? 1);
  const dp = priceDp(quote?.price); const tick = dp > 2 ? 10 ** -(dp - 1) : Number(quote?.price ?? 0) >= 1000 ? 1 : 0.05;
  const qStep = isCrypto ? (Number(quote?.price ?? 0) > 1000 ? 0.001 : Number(quote?.price ?? 0) > 1 ? 0.1 : 100) : isOption ? 1 : 10;
  // Default size once the price is known: ~1 share-lot of value for crypto (0.01 BTC, 1 SOL, 1,000 DOGE), 1 contract, 100 shares.
  useEffect(() => { if (quote?.symbol === symbol) setQty(isCrypto ? String(+(qStep * 10).toFixed(8)) : isOption ? "1" : "100"); }, [symbol, quote?.symbol]); // eslint-disable-line
  const [busy, setBusy] = useState(false); const [msg, setMsg] = useState<{ ok: boolean; t: string } | null>(null);
  const key = useRef(newIdempotencyKey());
  const pf = useApi<any>("/portfolio", { poll: 8000 });
  const held = pf.data?.positions.find((p: any) => p.symbol === symbol);
  useEffect(() => { if (quote) { setPrice(Number(quote.price).toFixed(dp)); setStop((Number(quote.price) * (side === "buy" ? 1.03 : 0.95)).toFixed(dp)); } }, [symbol, quote?.symbol, side]); // eslint-disable-line
  const needsLimit = ["limit", "stop_limit", "take_profit"].includes(type), needsStop = ["stop", "stop_limit"].includes(type);
  const ref = needsLimit ? Number(price) : needsStop ? Number(stop) : Number(quote?.price ?? 0);
  const totalLocal = Number(qty) * (ref || 0) * mult;
  const total = totalLocal * fx; // USD — what leaves your virtual account (before fees)
  const bump = (v: string, d: number, places = dp) => (Math.max(0, Number(v || 0) + d)).toFixed(places);
  const unitLabel = isOption ? "Contracts (100 shares each)" : isCrypto ? `Quantity (${symbol.replace("-USD", "")})` : "Quantity (shares)";
  const pxLabel = `${cur}${isOption ? " per share" : ""}`;
  async function place() {
    setBusy(true); setMsg(null);
    try {
      const body: any = { symbol, side, type, quantity: qty };
      if (needsLimit) body.limitPrice = price;
      if (needsStop) body.stopPrice = stop;
      if (type === "trailing_stop") body.trailPercent = trail;
      const r = await api<any>("/orders", { body, headers: { "Idempotency-Key": key.current } });
      const o = r.order;
      if (o.status === "rejected") setMsg({ ok: false, t: o.reject_reason });
      else {
        const unit = isOption ? "contract(s)" : isCrypto ? symbol.replace("-USD", "") : "shares";
        const t = o.status === "filled" ? `Done: ${o.side === "buy" ? "bought" : "sold"} ${qtyFmt(o.filled_qty)} ${unit} of ${o.symbol} @ ${px(o.avg_fill_price, cur)}`
          : Number(o.filled_qty) > 0 ? `Partly filled: ${qtyFmt(o.filled_qty)} of ${qtyFmt(o.quantity)} ${unit} @ ${px(o.avg_fill_price, cur)}; the rest is waiting.`
          : `Order placed, waiting: ${o.side} ${qtyFmt(o.quantity)} ${unit} of ${o.symbol} — ${quote?.marketOpen === false ? `fills when ${quote.exchange ?? "the market"} opens` : "fills when the market reaches your price"}. See Waiting orders below to cancel.`;
        setMsg({ ok: true, t }); key.current = newIdempotencyKey(); window.dispatchEvent(new Event("vq-orders-changed"));
      }
      pf.reload();
    } catch (e) { setMsg({ ok: false, t: (e as Error).message }); } finally { setBusy(false); }
  }
  return (
    <div className="panel-b col" style={{ gap: 12 }}>
      <div className="seg buysell" style={{ display: "grid", gridTemplateColumns: "1fr 1fr" }}>
        <button className={side === "buy" ? "on b" : ""} onClick={() => setSide("buy")} style={{ padding: 8, fontWeight: 600 }}>Buy</button>
        <button className={side === "sell" ? "on s" : ""} onClick={() => setSide("sell")} style={{ padding: 8, fontWeight: 600 }}>Sell</button>
      </div>
      <label className="f">Order Type<select value={type} onChange={(e) => setType(e.target.value)}>{TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
      {needsStop && <label className="f">Stop price ({pxLabel})<div className="stepper"><input className="mono" value={stop} onChange={(e) => setStop(e.target.value)} /><button onClick={() => setStop(bump(stop, -tick))}>−</button><button onClick={() => setStop(bump(stop, tick))}>+</button></div></label>}
      {needsLimit && <label className="f">{type === "take_profit" ? `Target price (${pxLabel})` : `Price (${pxLabel})`}<div className="stepper"><input className="mono" value={price} onChange={(e) => setPrice(e.target.value)} /><button onClick={() => setPrice(bump(price, -tick))}>−</button><button onClick={() => setPrice(bump(price, tick))}>+</button></div></label>}
      {type === "trailing_stop" && <label className="f">Trail (%)<div className="stepper"><input className="mono" value={trail} onChange={(e) => setTrail(e.target.value)} /><button onClick={() => setTrail(bump(trail, -0.5, 1))}>−</button><button onClick={() => setTrail(bump(trail, 0.5, 1))}>+</button></div></label>}
      {quote?.marketOpen === false && <div className="note small" style={{ borderLeft: "3px solid var(--warn, #f59e0b)", padding: "6px 10px" }}>
        <b>{quote.exchange ?? "This market"} is closed.</b> You can still place the order: it waits and fills when the market opens{needsLimit ? " and reaches your price" : ""}. The cost is set aside from your buying power until then; cancel any time under <b>Waiting orders</b>.{isCrypto ? "" : " Crypto trades 24/7."}
      </div>}
      {type === "market" && <div className="small muted">Executes at the best available price{quote ? ` (≈ ${px(side === "buy" ? quote.ask : quote.bid, cur)})` : ""}.</div>}
      <label className="f">{unitLabel}<div className="stepper"><input className="mono" value={qty} onChange={(e) => setQty(isCrypto ? e.target.value.replace(/[^\d.]/g, "") : e.target.value.replace(/\D/g, ""))} /><button onClick={() => setQty(String(+Math.max(isCrypto ? qStep : 1, Number(qty || 0) - qStep).toFixed(8)))}>−</button><button onClick={() => setQty(String(+(Number(qty || 0) + qStep).toFixed(8)))}>+</button></div></label>
      <div className="row between"><span className="muted">Total:</span><span className="mono bold" style={{ fontSize: 15 }}>{money(total)}</span></div>
      {cur !== "USD" && <div className="row between small"><span className="faint">In {cur} (at {fx.toPrecision(5)} USD per {cur})</span><span className="mono">{px(totalLocal, cur)}</span></div>}
      <div className="row between small"><span className="faint">Buying power</span><span className="mono">{money(pf.data?.totals.buyingPower)}</span></div>
      {side === "sell" && <div className="row between small"><span className="faint">You hold</span><span className="mono">{qtyFmt(held?.quantity ?? 0)} {isOption ? "contracts" : symbol}</span></div>}
      <button className={`btn block ${side}`} style={{ height: 42, fontSize: 14, fontWeight: 600 }} disabled={busy || !tradable || !Number(qty)} onClick={place}>{busy ? "Placing…" : !tradable ? "Not tradable" : `Place ${side === "buy" ? "Buy" : "Sell"} Order`}</button>
      {msg && <div className={msg.ok ? "ok-msg" : "err"}>{msg.t}</div>}
      <div className="tiny faint">Virtual money only. Price, fees and fills are decided by the server; limit orders wait until the market reaches your price.</div>
    </div>
  );
}

function PortfolioCard() {
  const pf = useApi<any>("/portfolio", { poll: 10000 });
  const nav = useNavigate();
  const t = pf.data?.totals;
  return (
    <section className="panel" style={{ minWidth: 0 }}>
      <div className="panel-h"><h3>Your Portfolio</h3><Link to="/portfolio" className="small" style={{ color: "var(--accent-2)" }}>View All →</Link></div>
      {!pf.data ? <Empty>Loading…</Empty> : !pf.data.positions.length ? <Empty>No positions yet — place your first order.</Empty> :
        <table className="t"><thead><tr><th>Asset</th><th className="num">Qty</th><th className="num">Avg cost (USD)</th><th className="num">Value/unit</th><th className="num">P/L</th></tr></thead>
          <tbody>{pf.data.positions.slice(0, 5).map((p: any) => <tr key={p.symbol} className="click" onClick={() => nav(`/?symbol=${p.symbol}`)}><td className="sym">{p.symbol}</td><td className="num mono">{qtyFmt(p.quantity)}</td><td className="num mono">{money(p.avgCost)}</td><td className="num mono">{px(p.price, p.currency ?? "USD")}{p.currency && p.currency !== "USD" && <div className="tiny faint">{money(p.priceUsd)}</div>}</td><td className={`num mono ${cls(p.unrealizedPct)}`}>{pct(p.unrealizedPct, 1)}</td></tr>)}</tbody></table>}
      <WaitingOrders onChange={pf.reload} />
      {t && <div className="row between" style={{ padding: "10px 14px", borderTop: "1px solid var(--border)" }}><span className="muted">Total Value</span><span className="mono bold">{money(t.equity)} <span className={cls(t.totalReturn)}>{pct(t.totalReturnPct, 1)}</span></span></div>}
    </section>
  );
}

/** Orders that are accepted but not yet filled (market closed, or limit price not reached) — with Cancel. */
function WaitingOrders({ onChange }: { onChange: () => void }) {
  const o = useApi<any[]>("/orders?status=open", { poll: 5000 });
  useEffect(() => { const f = () => o.reload(); window.addEventListener("vq-orders-changed", f); return () => window.removeEventListener("vq-orders-changed", f); }, []); // eslint-disable-line
  const [err, setErr] = useState<string | null>(null);
  const rows = o.data ?? [];
  if (!rows.length) return null;
  async function cancel(id?: string) {
    setErr(null);
    try { for (const r of id ? rows.filter((x) => x.id === id) : rows) await api(`/orders/${r.id}`, { method: "DELETE" }); } catch (e) { setErr((e as Error).message); }
    o.reload(); onChange();
  }
  return (
    <div style={{ borderTop: "1px solid var(--border)" }}>
      <div className="row between" style={{ padding: "8px 14px 4px" }}><span className="small bold">Waiting orders ({rows.length})</span>{rows.length > 1 && <button className="btn sm ghost" onClick={() => cancel()}>Cancel all</button>}</div>
      <table className="t"><tbody>{rows.slice(0, 6).map((r) => <tr key={r.id}>
        <td><span className={r.side === "buy" ? "up" : "down"}>{r.side.toUpperCase()}</span> <span className="sym">{r.symbol}</span></td>
        <td className="num mono">{qtyFmt(Number(r.quantity) - Number(r.filled_qty))}</td>
        <td className="small faint">{r.type.replace("_", " ")}{r.limit_price ? ` @ ${num(r.limit_price, priceDp(r.limit_price))}` : ""}</td>
        <td className="num"><button className="btn sm ghost" onClick={() => cancel(r.id)}>Cancel</button></td></tr>)}</tbody></table>
      {rows.length > 6 && <div className="tiny faint" style={{ padding: "0 14px 6px" }}>+{rows.length - 6} more on <Link to="/trading">Orders &amp; history</Link></div>}
      {err && <div className="err" style={{ margin: "0 14px 8px" }}>{err}</div>}
    </div>
  );
}

function QuantLabCard({ symbol }: { symbol: string }) {
  const [tab, setTab] = useState("popular");
  const [res, setRes] = useState<any>(null); const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const runs = useApi<any[]>(tab === "mine" ? "/meridian/runs?kind=backtest" : null, { deps: [tab] });
  useEffect(() => { setRes(null); }, [symbol]);
  async function runIt() {
    setBusy(true); setErr(null);
    try { setRes(await api("/quantlab/backtest", { body: { symbol, range: "1Y", strategies: [{ type: "sma_cross", fast: 20, slow: 50 }] } })); setTab("results"); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }
  const m = res?.runs[0]?.metrics;
  const curve = useMemo(() => (res ? res.runs[0].equity.map((e: any) => e.value) : []), [res]);
  return (
    <section className="panel" style={{ minWidth: 0 }}>
      <div className="panel-h"><h3>QuantLab</h3><Link to="/meridian/quantlab" className="small" style={{ color: "var(--accent-2)" }}>View All →</Link></div>
      <div className="panel-b col" style={{ gap: 10 }}>
        <Seg value={tab} onChange={setTab} options={[{ v: "popular", l: "Popular Strategies" }, { v: "mine", l: "My Backtests" }, { v: "results", l: "Results" }]} />
        {tab === "popular" && <div className="note" style={{ padding: 12 }}>
          <div className="bold">Moving Average Crossover</div>
          <div className="small muted">Buy when the 20-day MA crosses above the 50-day MA; sell when it crosses back below. Tested on {symbol}, 1 year, with fees and slippage.</div>
          <div className="row" style={{ marginTop: 10 }}><Link to="/quant/market-making" className="small" style={{ color: "var(--accent-2)" }}>More labs →</Link><div className="grow" /><button className="btn primary sm" disabled={busy} onClick={runIt}>{busy ? "Running…" : "Run Backtest"}</button></div>
          {err && <div className="err" style={{ marginTop: 8 }}>{err}</div>}
        </div>}
        {tab === "results" && (!m ? <Empty>Run a backtest first.</Empty> : <div className="note" style={{ padding: 12 }}>
          <div className="bold">MA Crossover · {res.symbol} · 1Y</div>
          <div className="row" style={{ gap: 18, marginTop: 8 }}>
            <div><div className={`mono bold ${cls(m.totalReturnPct)}`} style={{ fontSize: 16 }}>{pct(m.totalReturnPct, 1)}</div><div className="tiny faint">Total Return</div></div>
            <div><div className="mono bold" style={{ fontSize: 16 }}>{m.sharpe ?? "—"}</div><div className="tiny faint">Sharpe Ratio</div></div>
            <div><div className="mono bold" style={{ fontSize: 16 }}>{m.winRatePct === null ? "—" : `${m.winRatePct}%`}</div><div className="tiny faint">Win Rate</div></div>
            <div className="grow" /><Sparkline values={curve} width={110} height={36} />
          </div>
          <div className="tiny faint" style={{ marginTop: 6 }}>Buy & hold: {pct(res.benchmark.metrics.totalReturnPct, 1)} · max drawdown {m.maxDrawdownPct}% · {m.totalTrades} trades</div>
        </div>)}
        {tab === "mine" && (!runs.data?.length ? <Empty>No saved backtests yet.</Empty> : <div className="col" style={{ gap: 4 }}>{runs.data.slice(0, 4).map((r) => <div key={r.id} className="row between small"><span>{r.summary.symbol} · {r.summary.range}</span><span className="mono">{r.summary.results.map((x: any) => pct(x.metrics.totalReturnPct, 1)).join(" / ")}</span></div>)}</div>)}
      </div>
    </section>
  );
}

function MarketFeed() {
  const qs = useApi<Record<string, any>>(`/market/quotes?symbols=${FEED.join(",")}`, { poll: 4000 });
  const rows = Object.values(qs.data ?? {}).sort((a: any, b: any) => Date.parse(b.asOf) - Date.parse(a.asOf));
  const nav = useNavigate();
  return (
    <section className="panel" style={{ minWidth: 0 }}>
      <div className="panel-h"><h3>Live Market Feed</h3><span className="live-dot"><span className="dot on" /> Live</span></div>
      <div className="scroll-y" style={{ maxHeight: 250 }}>
        {rows.map((r: any) => <div key={r.symbol} className="feed-row click" style={{ cursor: "pointer" }} onClick={() => nav(`/?symbol=${r.symbol}`)}>
          <span className="faint">{new Date(r.asOf).toLocaleTimeString("en-US", { hour12: false })}</span>
          <span className="bold">{r.symbol}</span>
          <span style={{ textAlign: "right" }} className={cls(r.changePct)}>{r.lastSize ? `${num(r.lastSize, 0)} @ ` : ""}{px(r.price, r.currency ?? "USD")}</span>
        </div>)}
      </div>
      <div className="tiny faint" style={{ padding: "6px 14px" }}>Last trade per symbol · {rows[0] ? (rows[0] as any).sourceLabel : ""}</div>
    </section>
  );
}

function LeaderboardCard() {
  const lb = useApi<any>("/leaderboard", { poll: 60000 });
  const [tab, setTab] = useState("traders");
  const rows = tab === "traders" ? lb.data?.traders ?? [] : lb.data?.strategies ?? [];
  return (
    <section className="panel" style={{ minWidth: 0 }}>
      <div className="panel-h"><h3>🏆 Leaderboard</h3><Link to="/quant/tournament" className="small" style={{ color: "var(--accent-2)" }}>Arena →</Link></div>
      <div className="panel-b" style={{ paddingBottom: 6 }}><Seg value={tab} onChange={setTab} options={[{ v: "traders", l: "Traders" }, { v: "strategies", l: "Strategies" }]} /></div>
      {!rows.length ? <Empty>{tab === "traders" ? "No traders yet." : "No tournament entries yet."}</Empty> :
        <div className="col" style={{ gap: 0 }}>{rows.slice(0, 6).map((r: any, i: number) => <div key={i} className="row" style={{ padding: "6px 14px", borderBottom: "1px solid rgba(27,40,64,.6)" }}>
          <span className={`rank ${i === 0 ? "r1" : ""}`}>{i + 1}</span>
          <span className="grow ellipsis small">{tab === "traders" ? r.name : `${r.label} · ${r.by}`}</span>
          <span className={`mono small ${cls(r.returnPct)}`}>{tab === "traders" ? pct(r.returnPct, 1) : `S ${r.sharpe ?? "—"}`}</span>
        </div>)}</div>}
    </section>
  );
}
