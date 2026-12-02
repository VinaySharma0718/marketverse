import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api } from "../api";
import { useApi, useLocal } from "../lib/hooks";
import { compact, money, num, pct, cls, ago, signed, time, titleCase , px, bigMoney, signedPx } from "../lib/format";
import { Panel, DataBadge, Chip, Seg, Tabs, Loading, Empty } from "../components/ui";
import { PriceChart, type ChartType, type Drawing, type Indicators } from "../components/PriceChart";
import { OrderTicket } from "../components/OrderTicket";

const RANGES = ["1D", "5D", "1M", "3M", "6M", "YTD", "1Y", "2Y", "5Y"];
const DEFAULT_IND: Indicators = { sma20: true, sma50: false, ema20: false, bb: false, volume: true, rsi: true, macd: false };

export function Terminal() {
  const { symbol = "AAPL" } = useParams();
  const sym = symbol.toUpperCase();
  const nav = useNavigate();
  const [range, setRange] = useLocal("mv_range", "6M");
  const [type, setType] = useLocal<ChartType>("mv_ctype", "candles");
  const [ind, setInd] = useLocal<Indicators>("mv_ind", DEFAULT_IND);
  const [drawMode, setDrawMode] = useState<"none" | "hline" | "trend">("none");
  const [drawings, setDrawings] = useState<Drawing[]>([]);
  const [cmpSym, setCmpSym] = useState("");
  const [tab, setTab] = useState<"financials" | "earnings" | "profile">("financials");
  const [btab, setBtab] = useState<"positions" | "orders" | "fills">("positions");
  useEffect(() => { setDrawings([]); }, [sym]);

  const quote = useApi<any>(`/market/quote/${encodeURIComponent(sym)}`, { poll: 3000 });
  const hist = useApi<any>(`/market/history/${encodeURIComponent(sym)}?range=${range}`, { poll: range === "1D" ? 15000 : 60000 });
  const cmp = useApi<any>(cmpSym ? `/market/history/${encodeURIComponent(cmpSym)}?range=${range}` : null, { deps: [range] });
  const fund = useApi<any>(`/market/fundamentals/${encodeURIComponent(sym)}`);
  const news = useApi<any[]>(`/market/news?symbol=${encodeURIComponent(sym)}`, { poll: 30000 });
  const ov = useApi<any>("/market/overview", { poll: 8000 });
  const pf = useApi<any>("/portfolio", { poll: 5000 });
  const orders = useApi<any[]>("/orders", { poll: 5000 });
  const fills = useApi<any[]>("/fills", { poll: 8000 });
  const layouts = useApi<any[]>("/layouts");
  const secQ = useApi<any>(`/market/security/${encodeURIComponent(sym)}`, { deps: [sym] });
  const sec = secQ.data;
  const q = quote.data; const f = fund.data;
  const bars = hist.data?.bars ?? [];
  const compare = useMemo(() => (cmpSym && cmp.data ? { symbol: cmpSym, bars: cmp.data.bars } : null), [cmpSym, cmp.data]);

  async function saveLayout() {
    const name = prompt("Layout name", `${sym} ${range}`); if (!name) return;
    await api("/layouts", { body: { name, symbol: sym, layout: { range, type, ind, drawings, compare: cmpSym } } }); layouts.reload();
  }
  function loadLayout(id: string) {
    const l = layouts.data?.find((x) => x.id === id); if (!l) return;
    const L = l.layout; setRange(L.range ?? range); setType(L.type ?? type); setInd({ ...DEFAULT_IND, ...L.ind }); setCmpSym(L.compare ?? ""); setTimeout(() => setDrawings(L.drawings ?? []), 0);
    if (l.symbol && l.symbol !== sym) nav(`/terminal/${encodeURIComponent(l.symbol)}`);
  }
  const toggle = (k: keyof Indicators) => setInd({ ...ind, [k]: !ind[k] });
  const movers = ov.data ? [...ov.data.gainers, ...ov.data.losers].sort((a: any, b: any) => Math.abs(b.changePct) - Math.abs(a.changePct)) : [];

  return (
    <>
      {/* Quote header strip */}
      <div className="panel" style={{ marginBottom: 6 }}>
        <div className="row wrap" style={{ padding: "6px 10px", gap: 16 }}>
          {f?.logo && <img src={f.logo} alt="" style={{ width: 22, height: 22, borderRadius: 4, background: "#fff" }} />}<div><span className="mono bold" style={{ fontSize: 18 }}>{sym}</span> <span className="muted">{sec?.name}</span> <span className="faint small">· {sec?.exchange} · {sec?.currency}</span></div>
          <div className="mono bold" style={{ fontSize: 18 }}>{q ? px(q.price, q.currency ?? "USD") : "—"}</div>
          {q && <span className={`mono ${cls(q.change)}`}>{signedPx(q.change, q.currency ?? "USD")} ({pct(q.changePct)})</span>}
          {q && [["Open", num(q.open)], ["High", num(q.high)], ["Low", num(q.low)], ["Prev", num(q.prevClose)], ["Bid", num(q.bid)], ["Ask", num(q.ask)], ["Vol", compact(q.volume)], ["52W", `${num(q.week52Low)}–${num(q.week52High)}`]].map(([k, v]) => <span key={k} className="small"><span className="faint">{k} </span><span className="mono">{v}</span></span>)}
          <div className="grow" />
          <DataBadge dataType={q?.dataType} source={q?.sourceLabel} asOf={q?.asOf} />
          {q && <span className="tiny faint">as of {new Date(q.asOf).toLocaleTimeString()}</span>}
        </div>
      </div>

      <div className="ws">
        {/* Main chart */}
        <section className="panel wide">
          <div className="chart-toolbar">
            <Seg value={range} onChange={setRange} options={RANGES} />
            <Seg value={type} onChange={setType} options={[{ v: "candles", l: "Candles" }, { v: "line", l: "Line" }, { v: "area", l: "Area" }]} />
            {(["sma20", "sma50", "ema20", "bb", "volume", "rsi", "macd"] as (keyof Indicators)[]).map((k) => <label key={k} className="checkbox small"><input type="checkbox" checked={ind[k]} onChange={() => toggle(k)} />{({ sma20: "SMA20", sma50: "SMA50", ema20: "EMA20", bb: "BB", volume: "Vol", rsi: "RSI", macd: "MACD" })[k]}</label>)}
            <span className="faint">|</span>
            <Seg value={drawMode} onChange={setDrawMode} options={[{ v: "none", l: "✥" }, { v: "trend", l: "╱ Trend" }, { v: "hline", l: "— H-Line" }]} />
            {drawings.length > 0 && <button className="btn sm ghost" onClick={() => setDrawings([])}>Clear ({drawings.length})</button>}
            <input className="mono" placeholder="Compare…" value={cmpSym} onChange={(e) => setCmpSym(e.target.value.toUpperCase())} style={{ width: 90 }} />
            <div className="grow" />
            <select value="" onChange={(e) => loadLayout(e.target.value)} style={{ width: 120 }}><option value="">Layouts…</option>{layouts.data?.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select>
            <button className="btn sm" onClick={saveLayout}>Save layout</button>
          </div>
          {hist.loading && !bars.length ? <Loading /> : bars.length ? <PriceChart currency={q?.currency ?? "USD"} bars={bars} type={type} ind={ind} compare={compare} drawings={drawings} drawMode={drawMode} onDraw={(d) => setDrawings((x) => [...x, d])} height={380} /> : <Empty>No history</Empty>}
          <div className="row between tiny faint" style={{ padding: "4px 10px" }}><span>{hist.data?.interval} bars · scroll to zoom, drag to pan, crosshair for OHLC{compare ? ` · comparing % change vs ${compare.symbol}` : ""}</span><span>{hist.data?.sourceLabel}</span></div>
        </section>

        {/* Right rail: order entry + feeds (like the reference's right column) */}
        <div className="rail">
          <Panel title="Order entry">{sec?.tradable ? <OrderTicket symbol={sym} compact onPlaced={() => { orders.reload(); pf.reload(); }} /> : <div className="small faint">{sym.startsWith("^") ? "Indices can't be traded directly — trade a tracking ETF (SPY, QQQ, IWM)." : secQ.error ? `${sym} isn't a tradable US-listed symbol. Use the search bar to find one.` : secQ.loading ? "Loading…" : `${sym} is not currently tradable.`}</div>}</Panel>
          <Panel title="Market alerts" flush right={<DataBadge dataType={ov.data?.dataType} />}>
            <div className="scroll-y" style={{ maxHeight: 300 }}>
              {movers.slice(0, 10).map((m: any) => <div key={m.symbol} className="feed-item"><Link to={`/terminal/${m.symbol}`} className={`tick ${cls(m.changePct) || "flat"}`}>{m.symbol} {pct(m.changePct, 1)}</Link><span className="hl">{Number(m.changePct) > 0 ? "Breaking higher" : "Under pressure"}</span><div className="faint small">{m.name} · {money(m.price)} · vol {compact(m.volume)}</div></div>)}
            </div>
          </Panel>
          <Panel title={`${sym} headlines`} flush>
            <div className="scroll-y" style={{ maxHeight: 260 }}>
              {(news.data ?? []).length === 0 ? <Empty>No headlines</Empty> : news.data!.map((n) => <div key={n.id} className="feed-item"><span className={`tick ${n.sentiment === "positive" ? "up" : n.sentiment === "negative" ? "down" : "flat"}`}>{n.symbols[0]}</span><span className="hl">{n.headline}</span><div className="faint tiny">{ago(n.publishedAt)} · {n.dataType === "simulated" ? "simulated" : n.sourceLabel}</div></div>)}
            </div>
          </Panel>
        </div>

        {/* Key stats */}
        <Panel title="Key statistics" right={<DataBadge dataType={f?.dataType} source={f?.sourceLabel} />}>
          {!f ? <div className="small faint">{fund.error ?? "Loading…"}</div> : (
            <table className="t"><tbody>
              {[["Market cap (USD)", bigMoney(f.marketCap)], [f.perHomeShare ? "Shares out (home market)" : "Shares out", compact(f.sharesOutstanding)], ["P/E (TTM)", f.peRatio ?? "n/a"], [f.perHomeShare ? `EPS (TTM, ${f.currency} per home share)` : "EPS (TTM)", px(f.eps, f.currency ?? "USD")], ["Dividend yield", f.dividendYield ? `${f.dividendYield}%` : "—"], ["Beta", f.beta || "—"], ["Revenue (TTM)", bigMoney(f.revenueTTM, f.currency ?? "USD")], ["Net income (TTM)", bigMoney(f.netIncomeTTM, f.currency ?? "USD")], ["Revenue growth (YoY)", f.revenueGrowthYoY ? `${f.revenueGrowthYoY}%` : "—"], ["Profit margin", f.profitMargin ? `${f.profitMargin}%` : "—"], ["Analyst consensus", f.analyst ? `${f.analyst.rating} (${f.analyst.strongBuy + f.analyst.buy}B / ${f.analyst.hold}H / ${f.analyst.sell + f.analyst.strongSell}S)` : "—"]].map(([k, v]) => <tr key={k}><td className="muted">{k}</td><td className="num mono">{v}</td></tr>)}
            </tbody></table>)}
          {f?.perHomeShare && <div className="tiny faint" style={{ marginTop: 6 }}>{sym} is a foreign company listed in the US. Its price and 52-week range are in USD for this listing; reported figures (EPS, revenue, statements) are in {f.currency}, per home-market share, as the company reports them. Market cap is converted to USD at the live exchange rate.</div>}
        </Panel>

        {/* Positions / orders / fills */}
        <section className="panel">
          <Tabs value={btab} onChange={setBtab} tabs={[{ v: "positions", l: `Positions (${pf.data?.positions.length ?? 0})` }, { v: "orders", l: `Orders (${orders.data?.filter((o) => ["open", "partially_filled"].includes(o.status)).length ?? 0})` }, { v: "fills", l: "History" }]} />
          <div className="scroll-y" style={{ maxHeight: 300 }}>
            {btab === "positions" && <table className="t"><thead><tr><th>Sym</th><th className="num">Qty</th><th className="num">Avg (USD)</th><th className="num">Last</th><th className="num">P&L</th></tr></thead><tbody>{pf.data?.positions.map((p: any) => <tr key={p.symbol} className="click" onClick={() => nav(`/terminal/${p.symbol}`)}><td className="sym">{p.symbol}</td><td className="num mono">{p.quantity}</td><td className="num mono">{money(p.avgCost)}</td><td className="num mono">{px(p.price, p.currency ?? "USD")}{p.currency && p.currency !== "USD" && <div className="tiny faint">{money(p.priceUsd)}</div>}</td><td className={`num mono ${cls(p.unrealizedPnl)}`}>{signedPx(p.unrealizedPnl)}</td></tr>)}</tbody></table>}
            {btab === "orders" && <OrdersTable rows={(orders.data ?? []).filter((o) => ["open", "partially_filled"].includes(o.status))} onChange={orders.reload} />}
            {btab === "fills" && <table className="t blotter"><thead><tr><th>Time</th><th>Sym</th><th>Side</th><th className="num">Qty</th><th className="num">Price</th><th className="num">Fee</th></tr></thead><tbody>{fills.data?.slice(0, 40).map((x) => <tr key={x.id}><td>{time(x.executed_at)}</td><td className="sym">{x.symbol}</td><td className={x.side === "buy" ? "up" : "down"}>{x.side.toUpperCase()}</td><td className="num">{x.quantity}</td><td className="num">{num(x.price)}</td><td className="num">{x.fee}</td></tr>)}</tbody></table>}
          </div>
        </section>

        {/* Financials */}
        <section className="panel wide">
          <Tabs value={tab} onChange={setTab} tabs={[{ v: "financials", l: "Financial statements" }, { v: "earnings", l: "Earnings history" }, { v: "profile", l: "Profile" }]} />
          <div className="panel-b">
            {!f ? <div className="small faint">Fundamentals are not available for indices.</div> : tab === "financials" ? (
              <div className="grid g3">
                <Statement title={`Income statement (${f.currency ?? "USD"})`} rows={f.incomeStatement} />
                <Statement title={`Balance sheet (${f.currency ?? "USD"})`} rows={f.balanceSheet} />
                <Statement title={`Cash flow (${f.currency ?? "USD"})`} rows={f.cashFlow} />
              </div>
            ) : tab === "earnings" ? (
              <table className="t"><thead><tr><th>Quarter</th><th>Reported</th><th className="num">EPS est. ({f.currency ?? "USD"}{f.perHomeShare ? (f.earningsPerAds ? ", per US share" : ", per home share") : ""})</th><th className="num">EPS actual ({f.currency ?? "USD"})</th><th className="num">Surprise</th><th className="num">Revenue</th></tr></thead><tbody>{f.earnings.slice().reverse().map((e: any) => <tr key={e.quarter}><td>{e.quarter}</td><td className="muted">{e.reportDate}</td><td className="num mono">{e.epsEstimate}</td><td className="num mono">{e.epsActual}</td><td className="num"><Chip v={e.surprisePct} /></td><td className="num mono">{compact(e.revenue)}</td></tr>)}</tbody></table>
            ) : <div className="small" style={{ maxWidth: 760 }}><p>{f.description}</p><p className="faint">Industry: {f.industry ?? sec?.industry ?? "—"} · Exchange: {sec?.exchange ?? "—"}{f.website && <> · <a className="ai" href={f.website} target="_blank" rel="noreferrer noopener">Company website ↗</a></>}</p>{f.analyst && <p className="small">Analyst recommendation trend ({f.analyst.period}): Strong buy {f.analyst.strongBuy} · Buy {f.analyst.buy} · Hold {f.analyst.hold} · Sell {f.analyst.sell} · Strong sell {f.analyst.strongSell}. <span className="faint">Consensus opinions are not predictions or advice.</span></p>}</div>}
            {f && <div className="tiny faint" style={{ marginTop: 6 }}>{f.dataType === "simulated" ? "Financial figures are generated by the simulation engine for education and are not the company's reported financials." : `Source: ${f.sourceLabel}. Annual statements are mapped from SEC filings (as reported); some line items may be unavailable for some companies.`}</div>}
          </div>
        </section>
      </div>
    </>
  );
}

function Statement({ title, rows }: { title: string; rows: any[] }) {
  if (!rows?.length) return <div className="small faint">{title}: n/a</div>;
  const keys = Object.keys(rows[0]).filter((k) => k !== "period");
  return (
    <div className="panel"><div className="panel-h"><h3>{title}</h3></div>
      <table className="t"><thead><tr><th></th>{rows.map((r) => <th key={r.period} className="num">{r.period}</th>)}</tr></thead>
        <tbody>{keys.map((k) => <tr key={k}><td className="muted">{titleCase(k.replace(/([A-Z])/g, " $1"))}</td>{rows.map((r) => <td key={r.period} className="num mono">{k === "eps" ? r[k] : compact(r[k])}</td>)}</tr>)}</tbody></table>
    </div>
  );
}

export function OrdersTable({ rows, onChange }: { rows: any[]; onChange?: () => void }) {
  if (!rows.length) return <Empty>No orders</Empty>;
  return (
    <table className="t"><thead><tr><th>Created</th><th>Sym</th><th>Side</th><th>Type</th><th className="num">Qty</th><th className="num">Filled</th><th className="num">Limit</th><th className="num">Stop</th><th>Status</th><th></th></tr></thead>
      <tbody>{rows.map((o) => <tr key={o.id}><td className="muted">{time(o.created_at)}</td><td className="sym">{o.symbol}</td><td className={o.side === "buy" ? "up" : "down"}>{o.side.toUpperCase()}</td><td>{titleCase(o.type)}{o.trail_percent ? ` ${o.trail_percent}%` : o.trail_amount ? ` $${o.trail_amount}` : ""}</td><td className="num mono">{o.quantity}</td><td className="num mono">{o.filled_qty}{o.avg_fill_price ? ` @ ${num(o.avg_fill_price)}` : ""}</td><td className="num mono">{o.limit_price ?? "—"}</td><td className="num mono">{o.stop_price ?? "—"}</td><td title={o.reject_reason ?? ""}><span className={`badge ${o.status === "filled" ? "up" : o.status === "rejected" ? "down" : o.status === "cancelled" || o.status === "expired" ? "" : "blue"}`}>{titleCase(o.status)}</span></td>
        <td>{["open", "partially_filled"].includes(o.status) && <button className="btn sm ghost" onClick={async () => { await api(`/orders/${o.id}`, { method: "DELETE" }); onChange?.(); }}>Cancel</button>}</td></tr>)}</tbody></table>
  );
}
