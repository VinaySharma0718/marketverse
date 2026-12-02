import { useMemo, useState } from "react";
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, Legend } from "recharts";
import { api } from "../api";
import { useApi } from "../lib/hooks";
import { money, num, pct, cls, time } from "../lib/format";
import { Panel, Loading, Empty, Badge, Seg, Stat, DataBadge } from "../components/ui";
import { LineChart } from "../components/PriceChart";

const IMPL_LABEL: Record<string, string> = { map_list: "A · std::map + std::list", pooled_map: "B · std::map + object pool", ladder: "C · price ladder (array)" };
const IMPL_COLOR: Record<string, string> = { map_list: "#64748b", pooled_map: "#3b82f6", ladder: "#22c55e" };
const tip = { background: "#0d0f12", border: "1px solid #2a303a" };
const fmtNs = (ns: number) => (ns >= 1e6 ? `${(ns / 1e6).toFixed(1)} ms` : ns >= 1000 ? `${(ns / 1000).toFixed(2)} µs` : `${ns} ns`);
const fmtBytes = (b: number) => (b >= 1 << 20 ? `${(b / (1 << 20)).toFixed(1)} MB` : `${(b / 1024).toFixed(0)} KB`);

// ───────────────────────────── Exchange Engine playground ─────────────────────────────
interface Row { side: "buy" | "sell"; type: "limit" | "market"; price: string; qty: string; owner: string; label: string }
const SPEC_EXAMPLE: Row[] = [
  { label: "Alice", owner: "1", side: "buy", type: "limit", price: "200", qty: "100" },
  { label: "Bob", owner: "2", side: "buy", type: "limit", price: "202", qty: "150" },
  { label: "Charlie", owner: "3", side: "buy", type: "limit", price: "201", qty: "200" },
  { label: "David", owner: "4", side: "sell", type: "limit", price: "201", qty: "100" },
  { label: "Emma", owner: "5", side: "sell", type: "limit", price: "202", qty: "150" },
  { label: "Ryan", owner: "6", side: "sell", type: "limit", price: "203", qty: "100" },
];

export function MeridianEngine() {
  const status = useApi<any>("/meridian/status");
  const [rows, setRows] = useState<Row[]>(SPEC_EXAMPLE);
  const [impl, setImpl] = useState("ladder");
  const [res, setRes] = useState<any>(null); const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const set = (i: number, k: keyof Row, v: string) => setRows(rows.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  async function runIt() {
    setBusy(true); setErr(null);
    try { setRes(await api("/meridian/playground", { body: { impl, orders: rows.map((r) => ({ owner: Number(r.owner) || 1, side: r.side, type: r.type, price: r.type === "limit" ? Number(r.price) : undefined, qty: Number(r.qty) })) } })); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }
  const maxQ = res ? Math.max(1, ...res.book.bids.map((b: any) => b.qty), ...res.book.asks.map((a: any) => a.qty)) : 1;
  return (
    <>
      <div className="page-title"><h1>MERIDIAN · Exchange Engine</h1><Badge kind="blue">C++ matching engine</Badge>{status.data && <Badge kind={status.data.engineAvailable ? "up" : "down"}>{status.data.engineAvailable ? "engine online" : "engine not built"}</Badge>}</div>
      <div className="split" style={{ gridTemplateColumns: "minmax(0,1fr) 380px" }}>
        <div className="col" style={{ gap: 6 }}>
          <Panel title="Order script (processed top to bottom = arrival order)" right={<><Seg value={impl} onChange={setImpl} options={Object.keys(IMPL_LABEL).map((k) => ({ v: k, l: k }))} /><button className="btn sm" onClick={() => setRows(SPEC_EXAMPLE)}>Load example</button><button className="btn primary sm" disabled={busy} onClick={runIt}>{busy ? "Running…" : "Run through engine"}</button></>} flush>
            <table className="t"><thead><tr><th>#</th><th>Trader</th><th>Owner id</th><th>Side</th><th>Type</th><th className="num">Price $</th><th className="num">Qty</th><th></th></tr></thead>
              <tbody>{rows.map((r, i) => (
                <tr key={i}><td className="faint">{i + 1}</td><td><input value={r.label} onChange={(e) => set(i, "label", e.target.value)} style={{ width: 90 }} /></td>
                  <td><input className="mono" value={r.owner} onChange={(e) => set(i, "owner", e.target.value.replace(/\D/g, ""))} style={{ width: 60 }} /></td>
                  <td><select value={r.side} onChange={(e) => set(i, "side", e.target.value)}><option value="buy">Buy</option><option value="sell">Sell</option></select></td>
                  <td><select value={r.type} onChange={(e) => set(i, "type", e.target.value)}><option value="limit">Limit</option><option value="market">Market</option></select></td>
                  <td className="num"><input className="mono" value={r.price} disabled={r.type === "market"} onChange={(e) => set(i, "price", e.target.value)} style={{ width: 80 }} /></td>
                  <td className="num"><input className="mono" value={r.qty} onChange={(e) => set(i, "qty", e.target.value.replace(/\D/g, ""))} style={{ width: 70 }} /></td>
                  <td><button className="btn sm ghost" onClick={() => setRows(rows.filter((_, j) => j !== i))}>✕</button></td></tr>))}</tbody></table>
            <div className="panel-b row"><button className="btn sm" onClick={() => setRows([...rows, { label: `Trader ${rows.length + 1}`, owner: String(rows.length + 1), side: "buy", type: "limit", price: rows.at(-1)?.price ?? "100", qty: "100" }])}>+ Add order</button>
              <span className="small faint">Orders from the same owner never trade with each other (self-trade prevention cancels the resting one).</span></div>
          </Panel>
          {err && <div className="err">{err}</div>}
          {res && <Panel title="What the engine did, step by step" flush>
            <table className="t"><thead><tr><th>#</th><th>Order</th><th>Result</th><th>Trades (resting order's price)</th></tr></thead>
              <tbody>{res.steps.map((s: any, i: number) => (
                <tr key={i}><td className="faint">{i + 1}</td><td>{rows[i]?.label} <span className="faint mono small">{s.command}</span></td>
                  <td>{s.result.status === "ok" ? <span>{s.result.filled > 0 ? <Badge kind="up">filled {s.result.filled}</Badge> : null} {s.result.rested ? <Badge kind="blue">rests {s.result.remaining}</Badge> : null}{!s.result.filled && !s.result.rested ? <Badge>no fill</Badge> : null}</span> : <Badge kind="down">{s.result.reason}</Badge>}</td>
                  <td className="mono small">{s.trades.length ? s.trades.map((t: any, k: number) => <div key={k}>{t.qty} @ ${t.price.toFixed(2)} — buy #{t.buyId} ⇄ sell #{t.sellId}</div>) : <span className="faint">—</span>}{s.stpCancelled.length ? <div className="down">self-trade: cancelled #{s.stpCancelled.join(", #")}</div> : null}</td></tr>))}</tbody></table>
          </Panel>}
        </div>
        <div className="col" style={{ gap: 6 }}>
          <Panel title="Final order book" flush>
            {!res ? <Empty>Run the script to see the book</Empty> : <>
              <div className="book-row tiny faint"><span>Price</span><span style={{ textAlign: "right" }}>Quantity</span><span /></div>
              {[...res.book.asks].reverse().map((a: any) => <div key={`a${a.price}`} className="book-row down"><span className="depth" style={{ width: `${(a.qty / maxQ) * 100}%`, background: "var(--down)" }} /><span>{a.price.toFixed(2)}</span><span style={{ textAlign: "right" }}>{a.qty}</span><span className="tiny faint" style={{ textAlign: "right" }}>ask</span></div>)}
              <div className="book-row" style={{ background: "var(--bg-3)" }}><span className="tiny faint">spread</span><span className="mono" style={{ textAlign: "right" }}>{res.book.asks[0] && res.book.bids[0] ? (res.book.asks[0].price - res.book.bids[0].price).toFixed(2) : "—"}</span><span /></div>
              {res.book.bids.map((b: any) => <div key={`b${b.price}`} className="book-row up"><span className="depth" style={{ width: `${(b.qty / maxQ) * 100}%`, background: "var(--up)" }} /><span>{b.price.toFixed(2)}</span><span style={{ textAlign: "right" }}>{b.qty}</span><span className="tiny faint" style={{ textAlign: "right" }}>bid</span></div>)}
            </>}
          </Panel>
          <Panel title="How matching works">
            <div className="small muted col" style={{ gap: 6 }}>
              <div><b>Price priority:</b> the highest bid and the lowest ask trade first.</div>
              <div><b>Time priority:</b> at the same price, the order that arrived first trades first.</div>
              <div><b>Trade price:</b> the resting order's price (the one already in the book).</div>
              <div><b>Partial fills:</b> one order can trade against several resting orders; any remainder rests (limit) or is cancelled (market).</div>
              <div className="faint tiny">This page runs the actual C++ engine (engine/) on the server. The same engine powers the Stress Lab.</div>
            </div>
          </Panel>
        </div>
      </div>
    </>
  );
}

// ───────────────────────────── Stress Lab ─────────────────────────────
export function StressLab() {
  const status = useApi<any>("/meridian/status");
  const history = useApi<any[]>("/meridian/runs?kind=benchmark");
  const [orders, setOrders] = useState("100000"); const [profile, setProfile] = useState("balanced");
  const [producers, setProducers] = useState("0"); const [repeat, setRepeat] = useState("3");
  const [res, setRes] = useState<any>(null); const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  async function runIt() {
    setBusy(true); setErr(null);
    try { setRes(await api("/meridian/bench", { body: { impl: "all", orders: Number(orders), profile, producers: Number(producers), repeat: Number(repeat), seed: 42 } })); history.reload(); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }
  const rows = res?.results ?? [];
  const chartTp = rows.map((r: any) => ({ name: r.impl, "orders/sec": r.throughputPerSec }));
  const chartLat = rows.map((r: any) => ({ name: r.impl, p50: r.latencyNs.p50, p95: r.latencyNs.p95, p99: r.latencyNs.p99 }));
  const sameChecksum = rows.length > 1 && new Set(rows.map((r: any) => r.checksum)).size === 1;
  return (
    <>
      <div className="page-title"><h1>MERIDIAN · Exchange Stress Lab</h1><Badge kind="blue">real measurements, not estimates</Badge></div>
      <div className="split" style={{ gridTemplateColumns: "300px minmax(0,1fr)" }}>
        <div className="col" style={{ gap: 6 }}>
          <Panel title="Workload">
            <div className="col">
              <label className="f">Orders<Seg value={orders} onChange={setOrders} options={[{ v: "1000", l: "1K" }, { v: "10000", l: "10K" }, { v: "100000", l: "100K" }, { v: "1000000", l: "1M" }]} /></label>
              <label className="f">Order-flow profile<select value={profile} onChange={(e) => setProfile(e.target.value)}><option value="balanced">Balanced — many cancels, small book</option><option value="deep">Deep book — mostly passive orders</option><option value="aggressive">Aggressive — lots of crossing orders</option></select></label>
              <label className="f">Producer threads<select value={producers} onChange={(e) => setProducers(e.target.value)}><option value="0">0 — call engine directly (pure engine latency)</option><option value="2">2 — via sequencing queue</option><option value="4">4 — via sequencing queue</option></select></label>
              <label className="f">Repeats (median reported)<Seg value={repeat} onChange={setRepeat} options={["1", "3", "5"]} /></label>
              <button className="btn primary" disabled={busy || status.data?.engineAvailable === false} onClick={runIt}>{busy ? "Running all 3 engines…" : "Run stress test"}</button>
              {status.data?.engineAvailable === false && <div className="err">The C++ engine isn't built on this server.</div>}
              {err && <div className="err">{err}</div>}
              <div className="tiny faint">The same seeded order stream is sent to all three order-book designs, each in its own process. Results depend on the server's CPU (a free cloud instance is much slower than a laptop).</div>
            </div>
          </Panel>
          <Panel title="Recent runs" flush>{!history.data?.length ? <Empty>No runs yet</Empty> : <table className="t"><tbody>{history.data.map((h) => <tr key={h.id} className="click" onClick={() => setRes(h.summary)}><td className="small">{time(h.created_at)}</td><td className="small">{Number(h.params.orders).toLocaleString()} · {h.params.profile}{h.params.producers ? ` · ${h.params.producers}P` : ""}</td></tr>)}</tbody></table>}</Panel>
        </div>
        <div className="col" style={{ gap: 6 }}>
          {!res ? <Panel><Empty>Choose a workload and run the stress test to compare the three order-book implementations.</Empty></Panel> : <>
            <div className="grid g4">
              {rows.map((r: any) => <Panel key={r.impl}><Stat k={IMPL_LABEL[r.impl]} v={`${num(r.throughputPerSec, 0)}/s`} s={`p99 ${fmtNs(r.latencyNs.p99)} · book ${fmtBytes(r.bookMemoryBytes)}`} sClass="faint" /></Panel>)}
              <Panel><Stat k="Determinism" v={sameChecksum ? "✓ identical" : rows.length > 1 ? (rows[0].deterministic ? "✗ differ" : "n/a (threads)") : "—"} s={rows[0] ? `checksum ${rows[0].checksum.slice(0, 8)}… · ${num(rows[0].trades, 0)} trades` : ""} sClass={sameChecksum ? "up" : "faint"} /></Panel>
            </div>
            <div className="grid g2">
              <Panel title="Throughput (median of repeats)"><ResponsiveContainer width="100%" height={220}><BarChart data={chartTp}><CartesianGrid stroke="#1c2027" vertical={false} /><XAxis dataKey="name" stroke="#6b7480" fontSize={11} /><YAxis stroke="#6b7480" fontSize={10} tickFormatter={(v) => `${(v / 1e6).toFixed(1)}M`} /><Tooltip contentStyle={tip} formatter={(v: number) => `${v.toLocaleString()} orders/s`} /><Bar isAnimationActive={false} dataKey="orders/sec" fill="#22c55e" /></BarChart></ResponsiveContainer></Panel>
              <Panel title="Latency percentiles (ns)"><ResponsiveContainer width="100%" height={220}><BarChart data={chartLat}><CartesianGrid stroke="#1c2027" vertical={false} /><XAxis dataKey="name" stroke="#6b7480" fontSize={11} /><YAxis stroke="#6b7480" fontSize={10} /><Tooltip contentStyle={tip} formatter={(v: number) => fmtNs(v)} /><Legend /><Bar isAnimationActive={false} dataKey="p50" fill="#3b82f6" /><Bar isAnimationActive={false} dataKey="p95" fill="#f59e0b" /><Bar isAnimationActive={false} dataKey="p99" fill="#ef4444" /></BarChart></ResponsiveContainer></Panel>
            </div>
            <Panel title="Full results" flush>
              <table className="t"><thead><tr><th>Implementation</th><th className="num">Orders/sec (min–max)</th><th className="num">Avg</th><th className="num">P50</th><th className="num">P95</th><th className="num">P99</th><th className="num">P99.9</th><th className="num">Max</th><th className="num">Trades</th><th className="num">Resting</th><th className="num">Book mem</th><th className="num">CPU</th></tr></thead>
                <tbody>{rows.map((r: any) => <tr key={r.impl}><td><span className="dot" style={{ background: IMPL_COLOR[r.impl] }} /> {IMPL_LABEL[r.impl]}</td><td className="num mono">{num(r.throughputPerSec, 0)} <span className="faint">({num(r.throughputMin, 0)}–{num(r.throughputMax, 0)})</span></td><td className="num mono">{fmtNs(Math.round(r.latencyNs.avg))}</td><td className="num mono">{fmtNs(r.latencyNs.p50)}</td><td className="num mono">{fmtNs(r.latencyNs.p95)}</td><td className="num mono">{fmtNs(r.latencyNs.p99)}</td><td className="num mono">{fmtNs(r.latencyNs.p999)}</td><td className="num mono">{fmtNs(r.latencyNs.max)}</td><td className="num mono">{num(r.trades, 0)}</td><td className="num mono">{num(r.restingOrders, 0)}</td><td className="num mono">{fmtBytes(r.bookMemoryBytes)}</td><td className="num mono">{num(r.cpuMs, 0)} ms</td></tr>)}</tbody></table>
              <div className="panel-b tiny faint">
                {res.machine && <>Machine: {res.machine.cpuModel} · {res.machine.cpus} vCPU · {res.machine.platform}. </>}
                {rows[0]?.producers > 0 ? "With producer threads, latency is END-TO-END (time waiting in the queue + matching). Producers enqueue faster than one engine thread can match, so queueing delay dominates — this shows why exchanges need back-pressure." : "Latency = time to process one command inside the engine (timer resolution ~100 ns on Windows, ~25 ns on Linux)."}
                {" "}Rejects ({num(rows[0]?.rejects ?? 0, 0)}) are cancels/modifies of orders that had already filled — realistic, and they are cheap operations.
              </div>
            </Panel>
          </>}
        </div>
      </div>
    </>
  );
}

// ───────────────────────────── QuantLab ─────────────────────────────
type StratType = "buy_and_hold" | "sma_cross" | "mean_reversion" | "momentum" | "rsi";
const COLORS = ["#22c55e", "#3b82f6", "#f59e0b"];

export function QuantLab() {
  const info = useApi<Record<string, { name: string; description: string; defaults: Record<string, number> }>>("/quantlab/strategies");
  const [symbol, setSymbol] = useState("SPY"); const [range, setRange] = useState("2Y");
  const [capital, setCapital] = useState("100000"); const [slip, setSlip] = useState("5"); const [comm, setComm] = useState("0.005");
  const [strats, setStrats] = useState<{ type: StratType; params: Record<string, string> }[]>([
    { type: "sma_cross", params: { fast: "20", slow: "50" } },
    { type: "mean_reversion", params: { lookback: "20", entryZ: "-1.5", exitZ: "0" } },
  ]);
  const [res, setRes] = useState<any>(null); const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const setType = (i: number, t: StratType) => setStrats(strats.map((s, j) => (j === i ? { type: t, params: Object.fromEntries(Object.entries(info.data?.[t]?.defaults ?? {}).map(([k, v]) => [k, String(v)])) } : s)));
  const setParam = (i: number, k: string, v: string) => setStrats(strats.map((s, j) => (j === i ? { ...s, params: { ...s.params, [k]: v } } : s)));
  async function runIt() {
    setBusy(true); setErr(null);
    try {
      setRes(await api("/quantlab/backtest", { body: { symbol, range, capital: Number(capital), slippageBps: Number(slip), commissionPerShare: Number(comm), strategies: strats.map((s) => ({ type: s.type, ...Object.fromEntries(Object.entries(s.params).map(([k, v]) => [k, Number(v)])) })) } }));
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }
  const series = useMemo(() => !res ? [] : [...res.runs.map((r: any, i: number) => ({ name: `${i + 1}`, color: COLORS[i], data: r.equity })), { name: "B&H", color: "#64748b", data: res.benchmark.equity }], [res]);
  const metricRows: [string, string, (m: any) => string, boolean?][] = [
    ["Total return", "totalReturnPct", (m) => pct(m.totalReturnPct)], ["CAGR", "cagrPct", (m) => (m.cagrPct === null ? "—" : pct(m.cagrPct))],
    ["Sharpe ratio", "sharpe", (m) => (m.sharpe ?? "—").toString()], ["Sortino ratio", "sortino", (m) => (m.sortino ?? "—").toString()],
    ["Max drawdown", "maxDrawdownPct", (m) => `-${m.maxDrawdownPct}%`, true], ["Volatility (ann.)", "volatilityPct", (m) => `${m.volatilityPct}%`, true],
    ["Trades", "totalTrades", (m) => String(m.totalTrades)], ["Win rate", "winRatePct", (m) => (m.winRatePct === null ? "—" : `${m.winRatePct}%`)],
    ["Profit factor", "profitFactor", (m) => (m.profitFactor ?? "—").toString()], ["Avg trade", "avgTradeReturnPct", (m) => (m.avgTradeReturnPct === null ? "—" : pct(m.avgTradeReturnPct))],
    ["Time in market", "exposurePct", (m) => `${m.exposurePct}%`], ["Fees + slippage", "feesPaid", (m) => money((m.feesPaid ?? 0) + (m.slippagePaid ?? 0))],
    ["Final equity", "finalEquity", (m) => money(m.finalEquity)],
  ];
  return (
    <>
      <div className="page-title"><h1>MERIDIAN · QuantLab</h1><Badge kind="ai">backtesting</Badge>{res && <DataBadge dataType={res.dataType} source={res.source} />}</div>
      <div className="split" style={{ gridTemplateColumns: "340px minmax(0,1fr)" }}>
        <div className="col" style={{ gap: 6 }}>
          <Panel title="Market & costs">
            <div className="col">
              <div className="row"><label className="f grow">Symbol<input className="mono" value={symbol} onChange={(e) => setSymbol(e.target.value.toUpperCase())} /></label><label className="f">Period<Seg value={range} onChange={setRange} options={["6M", "1Y", "2Y", "5Y"]} /></label></div>
              <div className="row"><label className="f grow">Capital ($)<input className="mono" value={capital} onChange={(e) => setCapital(e.target.value.replace(/\D/g, ""))} /></label><label className="f grow">Slippage (bps)<input className="mono" value={slip} onChange={(e) => setSlip(e.target.value)} /></label><label className="f grow">$/share fee<input className="mono" value={comm} onChange={(e) => setComm(e.target.value)} /></label></div>
            </div>
          </Panel>
          {strats.map((s, i) => (
            <Panel key={i} title={<span style={{ color: COLORS[i] }}>Strategy {i + 1}</span>} right={strats.length > 1 && <button className="btn sm ghost" onClick={() => setStrats(strats.filter((_, j) => j !== i))}>✕</button>}>
              <div className="col">
                <select value={s.type} onChange={(e) => setType(i, e.target.value as StratType)}>{info.data && Object.entries(info.data).map(([k, v]) => <option key={k} value={k}>{v.name}</option>)}</select>
                <div className="small faint">{info.data?.[s.type]?.description}</div>
                <div className="grid g3">{Object.keys(s.params).map((k) => <label key={k} className="f">{k}<input className="mono" value={s.params[k]} onChange={(e) => setParam(i, k, e.target.value)} /></label>)}</div>
              </div>
            </Panel>
          ))}
          {strats.length < 3 && <button className="btn" onClick={() => setStrats([...strats, { type: "momentum", params: { lookback: "60", threshold: "5" } }])}>+ Compare another strategy</button>}
          <button className="btn primary" disabled={busy} onClick={runIt}>{busy ? "Backtesting…" : "Run backtest"}</button>
          {err && <div className="err">{err}</div>}
          <div className="tiny faint">Signals use the close of day t and execute at the open of day t+1 (no look-ahead). Commission, minimum fee and slippage apply to every fill. Long-only, whole shares. Past performance — real or simulated — doesn't predict future results.</div>
        </div>
        <div className="col" style={{ gap: 6 }}>
          {!res ? <Panel><Empty>Pick a symbol and strategies, then run the backtest. All strategies are tested on the identical price history.</Empty></Panel> : <>
            <Panel title={`Equity curves — ${res.symbol}, ${res.bars} ${res.interval} bars (${new Date(res.from * 1000).toLocaleDateString()} → ${new Date(res.to * 1000).toLocaleDateString()})`} flush>
              <LineChart series={series} height={300} />
              <div className="panel-b row wrap small">{res.runs.map((r: any, i: number) => <span key={i}><span className="dot" style={{ background: COLORS[i] }} /> {i + 1}: {r.label}</span>)}<span><span className="dot" style={{ background: "#64748b" }} /> B&H: {res.benchmark.label}</span></div>
            </Panel>
            <Panel title="Metrics comparison" flush>
              <table className="t"><thead><tr><th>Metric</th>{res.runs.map((r: any, i: number) => <th key={i} className="num" style={{ color: COLORS[i] }}>{i + 1}. {r.label}</th>)}<th className="num">Buy & hold</th></tr></thead>
                <tbody>{metricRows.map(([label, key, f, lowerBetter]) => {
                  const vals = res.runs.map((r: any) => r.metrics[key]).filter((v: any) => typeof v === "number");
                  const best = vals.length > 1 ? (lowerBetter ? Math.min(...vals) : Math.max(...vals)) : null;
                  return <tr key={label}><td className="muted">{label}</td>{res.runs.map((r: any, i: number) => <td key={i} className={`num mono ${r.metrics[key] === best ? "bold" : ""} ${key.includes("Return") ? cls(r.metrics[key]) : ""}`}>{f(r.metrics)}{r.metrics[key] === best ? " ★" : ""}</td>)}<td className="num mono faint">{f(res.benchmark.metrics)}</td></tr>;
                })}<tr><td className="muted">Backtest run time</td>{res.runs.map((r: any, i: number) => <td key={i} className="num mono faint">{r.runtimeMs} ms</td>)}<td /></tr></tbody></table>
            </Panel>
            <Panel title="Trades" flush>
              <div className="scroll-y" style={{ maxHeight: 280 }}><table className="t blotter"><thead><tr><th>Strategy</th><th>Entry</th><th>Exit</th><th className="num">Shares</th><th className="num">Entry $</th><th className="num">Exit $</th><th className="num">Fees</th><th className="num">P&L</th><th className="num">Return</th></tr></thead>
                <tbody>{res.runs.flatMap((r: any, i: number) => r.trades.map((t: any, k: number) => <tr key={`${i}-${k}`}><td style={{ color: COLORS[i] }}>{i + 1}</td><td>{new Date(t.entryTime * 1000).toLocaleDateString()}</td><td>{t.exitTime ? new Date(t.exitTime * 1000).toLocaleDateString() : "open"}</td><td className="num">{t.shares}</td><td className="num">{num(t.entryPrice)}</td><td className="num">{t.exitPrice ? num(t.exitPrice) : "—"}</td><td className="num">{num(t.fees)}</td><td className={`num ${cls(t.pnl)}`}>{num(t.pnl)}</td><td className={`num ${cls(t.returnPct)}`}>{pct(t.returnPct)}</td></tr>))}</tbody></table></div>
            </Panel>
          </>}
        </div>
      </div>
    </>
  );
}
