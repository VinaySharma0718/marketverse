import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { PieChart, Pie, Cell, Tooltip, ResponsiveContainer, BarChart, Bar, XAxis, YAxis, CartesianGrid } from "recharts";
import { api } from "../api";
import { useApi, useMeta } from "../lib/hooks";
import { money, pct, cls, signed, time, titleCase, num, compact, px, priceDp, signedPx } from "../lib/format";
import { Panel, Stat, Chip, DataBadge, Loading, Empty, Tabs, Seg, Sparkline } from "../components/ui";
import { OrderTicket } from "../components/OrderTicket";
import { OrdersTable } from "./Terminal";
import { LineChart } from "../components/PriceChart";

const PALETTE = ["#3b82f6", "#22c55e", "#f59e0b", "#a78bfa", "#ef4444", "#14b8a6", "#e879f9", "#64748b", "#facc15", "#38bdf8", "#fb7185", "#84cc16"];

export function Trading() {
  const [tab, setTab] = useState<"open" | "all" | "fills" | "ledger">("open");
  const orders = useApi<any[]>("/orders", { poll: 4000 });
  const fills = useApi<any[]>("/fills", { poll: 8000 });
  const ledger = useApi<any[]>("/ledger", { poll: 10000 });
  const verify = useApi<any>("/ledger/verify", { poll: 30000 });
  const cfg = useApi<any>("/trading/config");
  const open = (orders.data ?? []).filter((o) => ["open", "partially_filled", "pending"].includes(o.status));
  return (
    <>
      <div className="page-title"><h1>Trading</h1><span className="small faint">Market · Limit · Stop · Stop-limit · Trailing stop · Take-profit</span></div>
      <div className="split" style={{ gridTemplateColumns: "300px minmax(0,1fr)" }}>
        <div className="col" style={{ gap: 6 }}>
          <Panel title="Order ticket"><OrderTicket onPlaced={() => { orders.reload(); fills.reload(); ledger.reload(); }} /></Panel>
          <Panel title="Execution model">{cfg.data && <div className="small col" style={{ gap: 4 }}>
            <div className="row between"><span className="muted">Commission</span><span className="mono">${cfg.data.fees.perShare}/sh, min ${cfg.data.fees.minimum}</span></div>
            <div className="row between"><span className="muted">Max fee</span><span className="mono">{Number(cfg.data.fees.maxPctOfNotional) * 100}% notional</span></div>
            <div className="row between"><span className="muted">Slippage</span><span className="mono">{cfg.data.slippage.baseBps}bp + up to {cfg.data.slippage.impactBps}bp impact</span></div>
            <div className="row between"><span className="muted">Liquidity cap / tick</span><span className="mono">{Number(cfg.data.maxParticipation) * 100}% of volume</span></div>
            <div className="row between"><span className="muted">Market hours</span><span>{cfg.data.enforceMarketHours ? "NYSE enforced" : "Always open (sim)"}</span></div>
            <div className="faint tiny">Orders need an idempotency key — retries never double-execute. Cash is reserved for working buy orders; shares for working sells. No short selling.</div>
          </div>}</Panel>
        </div>
        <section className="panel">
          <Tabs value={tab} onChange={setTab} tabs={[{ v: "open", l: `Working orders (${open.length})` }, { v: "all", l: "Order history" }, { v: "fills", l: "Executions" }, { v: "ledger", l: "Cash ledger" }]} />
          <div className="scroll-y" style={{ maxHeight: "calc(100vh - 150px)" }}>
            {tab === "open" && <OrdersTable rows={open} onChange={orders.reload} />}
            {tab === "all" && <OrdersTable rows={orders.data ?? []} onChange={orders.reload} />}
            {tab === "fills" && (!fills.data?.length ? <Empty>No executions yet</Empty> : <table className="t blotter"><thead><tr><th>Time</th><th>Symbol</th><th>Side</th><th className="num">Qty</th><th className="num">Price</th><th className="num">Ref</th><th className="num">Slippage</th><th className="num">Fee</th><th className="num">Realized P&L</th></tr></thead>
              <tbody>{fills.data.map((x) => <tr key={x.id}><td>{time(x.executed_at)}</td><td className="sym">{x.symbol}</td><td className={x.side === "buy" ? "up" : "down"}>{x.side.toUpperCase()}</td><td className="num">{x.quantity}</td><td className="num">{num(x.price, 4)}</td><td className="num faint">{num(x.reference_price, 4)}</td><td className="num">{money(x.slippage)}</td><td className="num">{money(x.fee)}</td><td className={`num ${cls(x.realized_pnl)}`}>{x.side === "sell" ? signed(x.realized_pnl) : "—"}</td></tr>)}</tbody></table>)}
            {tab === "ledger" && <>
              <div className="row" style={{ padding: 8 }}>{verify.data && <span className={verify.data.ok ? "ok-msg" : "err"}>{verify.data.ok ? `Ledger verified: ${verify.data.entries} entries replay to ${money(verify.data.replayedBalance)}` : `Ledger mismatch at seq ${verify.data.mismatchedSeqs.join(", ")}`}</span>}</div>
              <table className="t blotter"><thead><tr><th>#</th><th>Time</th><th>Type</th><th>Memo</th><th className="num">Amount</th><th className="num">Balance</th></tr></thead><tbody>{ledger.data?.map((l) => <tr key={l.id}><td className="faint">{l.seq}</td><td>{time(l.created_at)}</td><td>{titleCase(l.type)}</td><td className="muted" style={{ fontFamily: "var(--sans)" }}>{l.memo}</td><td className={`num ${cls(l.amount)}`}>{signed(l.amount)}</td><td className="num">{money(l.balance_after)}</td></tr>)}</tbody></table>
            </>}
          </div>
        </section>
      </div>
    </>
  );
}

export function Portfolio() {
  const pf = useApi<any>("/portfolio", { poll: 5000 });
  const meta = useMeta();
  const [bmSel, setBm] = useState<string | null>(null);
  const bm = bmSel ?? meta?.benchmark ?? "";
  const bench = useApi<any>(bm ? `/portfolio/benchmark?symbol=${encodeURIComponent(bm)}` : null, { poll: 60000, deps: [bm] });
  const contrib = useApi<any[]>("/portfolio/contributions", { poll: 15000 });
  const ledger = useApi<any[]>("/ledger");
  const nav = useNavigate();
  const t = pf.data?.totals;
  const sectorData = useMemo(() => Object.entries(pf.data?.allocation.sectors ?? {}).map(([name, v]) => ({ name, value: Number(v) })), [pf.data]);
  const assetData = useMemo(() => Object.entries(pf.data?.allocation.assetTypes ?? {}).map(([name, v]) => ({ name: name === "etf" ? "ETFs" : titleCase(name), value: Number(v) })), [pf.data]);
  const series = useMemo(() => bench.data ? [{ name: "Portfolio", color: "#22c55e", data: bench.data.portfolio }, { name: meta?.featured.benchmarks.find((b) => b.symbol === bm)?.name ?? bm, color: "#3b82f6", data: bench.data.benchmark }] : [], [bench.data, bm]);
  const divs = (ledger.data ?? []).filter((l) => l.type === "dividend");
  if (!pf.data) return <Loading />;
  return (
    <>
      <div className="page-title"><h1>Portfolio</h1><span className="small faint">{pf.data.account.name}</span></div>
      <div className="grid g6" style={{ marginBottom: 6 }}>
        <Panel><Stat k="Total value" v={money(t.equity)} s={`${signedPx(t.dayChange)} (${pct(t.dayChangePct)}) today`} sClass={cls(t.dayChange)} /></Panel>
        <Panel><Stat k="Cash available" v={money(t.buyingPower)} s={`Cash ${money(t.cash)}`} sClass="faint" /></Panel>
        <Panel><Stat k="Invested capital" v={money(t.investedCapital)} s={`Market value ${money(t.marketValue)}`} sClass="faint" /></Panel>
        <Panel><Stat k="Total return" v={<span className={cls(t.totalReturn)}>{signedPx(t.totalReturn)}</span>} s={pct(t.totalReturnPct)} sClass={cls(t.totalReturn)} /></Panel>
        <Panel><Stat k="Realized / Unrealized" v={<span className={cls(t.unrealizedPnl)}>{signedPx(t.unrealizedPnl)}</span>} s={`Realized ${signedPx(t.realizedPnl)}`} sClass={cls(t.realizedPnl)} /></Panel>
        <Panel><Stat k="Dividends / Fees" v={<span className="up">{money(t.dividendIncome)}</span>} s={`Fees ${money(t.feesPaid)}`} sClass="faint" /></Panel>
      </div>
      <div className="grid g3" style={{ marginBottom: 6 }}>
        <Panel title="Performance vs benchmark (indexed = 100)" className="span2" right={<>{meta && <Seg value={bm} onChange={setBm} options={meta.featured.benchmarks.map((b) => ({ v: b.symbol, l: b.name }))} />}<DataBadge dataType={bench.data?.dataType} /></>} flush>
          {series.length && bench.data.portfolio.length > 1 ? <LineChart series={series} height={250} percent /> : <Empty>Performance history builds up as snapshots are recorded (every minute while the server runs).</Empty>}
        </Panel>
        <Panel title="Risk distribution">
          <div className="col small" style={{ gap: 6 }}>
            {[["Positions", pf.data.risk.positions], ["Effective positions (1/HHI)", pf.data.risk.effectivePositions], ["Concentration (HHI)", pf.data.risk.concentrationHHI], ["Largest position", `${pf.data.risk.largestWeightPct}%`], ["Cash weight", `${pf.data.risk.cashPct}%`]].map(([k, v]) => <div key={k} className="row between"><span className="muted">{k}</span><span className="mono">{v}</span></div>)}
            <div className="faint tiny">HHI = Σ weight². Lower is more diversified.</div>
            <ResponsiveContainer width="100%" height={110}><PieChart><Pie data={assetData} dataKey="value" nameKey="name" innerRadius={30} outerRadius={50} stroke="none">{assetData.map((_, i) => <Cell key={i} fill={PALETTE[i % PALETTE.length]} />)}</Pie><Tooltip formatter={(v: number) => money(v)} contentStyle={{ background: "#0d0f12", border: "1px solid #2a303a" }} /></PieChart></ResponsiveContainer>
            <div className="row wrap">{assetData.map((a, i) => <span key={a.name} className="tiny"><span className="dot" style={{ background: PALETTE[i % PALETTE.length] }} /> {a.name}</span>)}</div>
          </div>
        </Panel>
        <Panel title="Sector concentration">
          {sectorData.length ? <><ResponsiveContainer width="100%" height={180}><PieChart><Pie data={sectorData} dataKey="value" nameKey="name" innerRadius={45} outerRadius={75} stroke="none">{sectorData.map((_, i) => <Cell key={i} fill={PALETTE[i % PALETTE.length]} />)}</Pie><Tooltip formatter={(v: number) => money(v)} contentStyle={{ background: "#0d0f12", border: "1px solid #2a303a" }} /></PieChart></ResponsiveContainer>
            <div className="col" style={{ gap: 3 }}>{sectorData.map((s, i) => <div key={s.name} className="row between small"><span><span className="dot" style={{ background: PALETTE[i % PALETTE.length] }} /> {s.name}</span><span className="mono">{pct((s.value / Number(t.equity)) * 100, 1, false)}</span></div>)}</div></> : <Empty>No positions</Empty>}
        </Panel>
        <Panel title="Contribution to P&L" className="span2">
          {contrib.data?.length ? <ResponsiveContainer width="100%" height={220}><BarChart data={contrib.data.map((c) => ({ ...c, pnl: Number(c.pnl) }))}><CartesianGrid stroke="#1c2027" vertical={false} /><XAxis dataKey="symbol" stroke="#6b7480" fontSize={10} /><YAxis stroke="#6b7480" fontSize={10} /><Tooltip formatter={(v: number) => money(v)} contentStyle={{ background: "#0d0f12", border: "1px solid #2a303a" }} /><Bar dataKey="pnl">{contrib.data.map((c, i) => <Cell key={i} fill={Number(c.pnl) >= 0 ? "#22c55e" : "#ef4444"} />)}</Bar></BarChart></ResponsiveContainer> : <Empty>No P&L yet</Empty>}
        </Panel>
      </div>
      <Panel title="Positions" flush>
        {pf.data.positions.length === 0 ? <Empty>No open positions. <Link to="/trading" className="ai">Place a trade →</Link></Empty> :
          <table className="t"><thead><tr><th>Symbol</th><th>Sector</th><th className="num">Qty</th><th className="num">Avg cost (USD)</th><th className="num">Price</th><th className="num">Value</th><th className="num">Weight</th><th className="num">Day</th><th className="num">Unrealized</th><th className="num">Realized</th><th>Data</th></tr></thead>
            <tbody>{pf.data.positions.map((p: any) => <tr key={p.symbol} className="click" onClick={() => nav(`/terminal/${p.symbol}`)}><td><span className="sym">{p.symbol}</span> <span className="faint small">{p.name}</span></td><td className="muted">{p.sector}</td><td className="num mono">{p.quantity}{Number(p.reservedQty) > 0 && <span className="faint"> ({p.reservedQty} rsv)</span>}</td><td className="num mono">{money(p.avgCost)}</td><td className="num mono">{px(p.price, p.currency ?? "USD")}{p.currency && p.currency !== "USD" && <div className="tiny faint">{money(p.priceUsd)}</div>}</td><td className="num mono">{money(p.marketValue)}</td><td className="num mono">{pct(p.weight, 1, false)}</td><td className={`num mono ${cls(p.dayChange)}`}>{signedPx(p.dayChange)}</td><td className={`num mono ${cls(p.unrealizedPnl)}`}>{signedPx(p.unrealizedPnl)} ({pct(p.unrealizedPct)})</td><td className={`num mono ${cls(p.realizedPnl)}`}>{signedPx(p.realizedPnl)}</td><td><DataBadge dataType={p.dataType} /></td></tr>)}</tbody></table>}
      </Panel>
      <div className="grid g2" style={{ marginTop: 6 }}>
        <Panel title="Dividend income" flush>{divs.length ? <table className="t"><tbody>{divs.map((d) => <tr key={d.id}><td>{time(d.created_at)}</td><td className="muted">{d.memo}</td><td className="num mono up">{money(d.amount)}</td></tr>)}</tbody></table> : <Empty>No dividends received yet. Dividend-paying holdings credit cash on their ex-dates.</Empty>}</Panel>
        <Panel title="Recent transactions" flush right={<Link to="/trading" className="btn sm ghost">Full ledger →</Link>}><table className="t"><tbody>{(ledger.data ?? []).slice(0, 10).map((l) => <tr key={l.id}><td>{time(l.created_at)}</td><td>{titleCase(l.type)}</td><td className="muted ellipsis" style={{ maxWidth: 220 }}>{l.memo}</td><td className={`num mono ${cls(l.amount)}`}>{signed(l.amount)}</td></tr>)}</tbody></table></Panel>
      </div>
    </>
  );
}

export function Watchlists() {
  const wl = useApi<any[]>("/watchlists");
  const [active, setActive] = useState<string | null>(null);
  const [add, setAdd] = useState("");
  const current = wl.data?.find((w) => w.id === active) ?? wl.data?.[0];
  const quotes = useApi<Record<string, any>>(current?.symbols.length ? `/market/quotes?symbols=${current.symbols.map(encodeURIComponent).join(",")}` : null, { poll: 4000, deps: [current?.id, current?.symbols.length] });
  const [hist, setHist] = useState<Record<string, number[]>>({});
  useMemo(() => { current?.symbols.forEach((s: string) => { if (!hist[s]) api<any>(`/market/history/${encodeURIComponent(s)}?range=1M`).then((h) => setHist((x) => ({ ...x, [s]: h.bars.map((b: any) => b.close) }))).catch(() => {}); }); /* eslint-disable-next-line */ }, [current?.symbols.join()]);
  const nav = useNavigate();
  const save = async (symbols: string[]) => { await api(`/watchlists/${current.id}`, { method: "PUT", body: { symbols } }); wl.reload(); };
  return (
    <>
      <div className="page-title"><h1>Watchlists</h1></div>
      <div className="split" style={{ gridTemplateColumns: "220px minmax(0,1fr)" }}>
        <Panel title="Lists" right={<button className="btn sm" onClick={async () => { const name = prompt("Watchlist name"); if (!name) return; const r = await api<any>("/watchlists", { body: { name, symbols: [] } }); await wl.reload(); setActive(r.id); }}>+ New</button>}>
          <div className="col" style={{ gap: 2 }}>{wl.data?.map((w) => <div key={w.id} className="row"><button className={`btn ghost grow ${current?.id === w.id ? "active" : ""}`} style={{ justifyContent: "flex-start", background: current?.id === w.id ? "var(--bg-3)" : undefined }} onClick={() => setActive(w.id)}>{w.name} <span className="faint">({w.symbols.length})</span></button><button className="btn sm ghost" onClick={async () => { if (confirm(`Delete ${w.name}?`)) { await api(`/watchlists/${w.id}`, { method: "DELETE" }); setActive(null); wl.reload(); } }}>✕</button></div>)}</div>
        </Panel>
        <Panel title={current?.name ?? "Watchlist"} flush right={current && <form className="row" onSubmit={(e) => { e.preventDefault(); if (add) save([...current.symbols, add]); setAdd(""); }}><input className="mono" placeholder="Add symbol" value={add} onChange={(e) => setAdd(e.target.value.toUpperCase())} style={{ width: 110 }} /><button className="btn sm primary">Add</button></form>}>
          {!current ? <Empty>Create a watchlist</Empty> : !current.symbols.length ? <Empty>Empty list — add symbols above.</Empty> :
            <table className="t"><thead><tr><th>Symbol</th><th className="num">Last</th><th className="num">Change</th><th className="num">Bid / Ask</th><th className="num">Volume</th><th className="num">52W range</th><th>1M</th><th>Data</th><th></th></tr></thead>
              <tbody>{current.symbols.map((s: string) => { const q = quotes.data?.[s]; return <tr key={s} className="click" onClick={() => nav(`/terminal/${encodeURIComponent(s)}`)}><td className="sym">{s}</td><td className="num mono">{q ? px(q.price, q.currency ?? "USD") : "—"}</td><td className="num">{q ? <><span className={`mono ${cls(q.change)}`}>{signedPx(q.change, q.currency ?? "USD")}</span> <Chip v={q.changePct} /></> : "—"}</td><td className="num mono faint">{q ? `${px(q.bid, q.currency ?? "USD")} / ${px(q.ask, q.currency ?? "USD")}` : "—"}</td><td className="num mono">{q ? compact(q.volume) : "—"}</td><td className="num mono faint">{q?.week52Low ? `${px(q.week52Low, q.currency ?? "USD")}–${px(q.week52High, q.currency ?? "USD")}` : "—"}</td><td><Sparkline values={hist[s] ?? []} /></td><td><DataBadge dataType={q?.dataType} /></td><td><button className="btn sm ghost" onClick={(e) => { e.stopPropagation(); save(current.symbols.filter((x: string) => x !== s)); }}>Remove</button></td></tr>; })}</tbody></table>}
        </Panel>
      </div>
    </>
  );
}
