import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api";
import { useApi } from "../lib/hooks";
import { compact, money, pct, num , px, bigMoney } from "../lib/format";
import { Panel, Chip, DataBadge, Loading, Empty } from "../components/ui";

type F = Record<string, any>;
const NUMS: [string, string][] = [["marketCapMin", "Mkt cap ≥ ($)"], ["marketCapMax", "Mkt cap ≤ ($)"], ["priceMin", "Price ≥"], ["priceMax", "Price ≤"], ["changeMin", "Day chg ≥ %"], ["changeMax", "Day chg ≤ %"], ["volumeMin", "Volume ≥"], ["peMin", "P/E ≥"], ["peMax", "P/E ≤"], ["epsMin", "EPS ≥"], ["dividendMin", "Div yield ≥ %"], ["revenueGrowthMin", "Rev growth ≥ %"], ["profitMarginMin", "Margin ≥ %"], ["betaMin", "Beta ≥"], ["betaMax", "Beta ≤"], ["rsiMin", "RSI ≥"], ["rsiMax", "RSI ≤"]];
const PRESETS: Record<string, F> = { "Dividend value": { dividendMin: 2, peMax: 25, assetTypes: ["equity"] }, "Large-cap growth": { marketCapMin: 2e11, revenueGrowthMin: 10 }, "Oversold (RSI<35)": { rsiMax: 35 }, "Low beta defensives": { betaMax: 0.7, assetTypes: ["equity"] }, "Uptrend (above SMA50)": { aboveSma50: true, changeMin: 0 } };

export function Screener() {
  const [f, setF] = useState<F>({ sort: "marketCap", dir: "desc" });
  const [res, setRes] = useState<any>(null); const [err, setErr] = useState<string | null>(null);
  const saved = useApi<any[]>("/screener/saved");
  const nav = useNavigate();
  const run = async (filters = f) => { try { setErr(null); setRes(await api("/screener/run", { body: filters })); } catch (e) { setErr((e as Error).message); } };
  useEffect(() => { run(); /* eslint-disable-next-line */ }, []);
  const set = (k: string, v: any) => setF((x) => { const n = { ...x }; if (v === "" || v === undefined) delete n[k]; else n[k] = v; return n; });
  const sortBy = (k: string) => { const n = { ...f, sort: k, dir: f.sort === k && f.dir === "desc" ? "asc" : "desc" }; setF(n); run(n); };
  const th = (k: string, l: string) => <th className="num sortable" onClick={() => sortBy(k)}>{l}{f.sort === k ? (f.dir === "asc" ? " ↑" : " ↓") : ""}</th>;
  return (
    <>
      <div className="page-title"><h1>Stock screener</h1><DataBadge dataType={res?.dataType} /></div>
      <div className="split" style={{ gridTemplateColumns: "300px minmax(0,1fr)" }}>
        <div className="col" style={{ gap: 6 }}>
          <Panel title="Filters" right={<button className="btn sm ghost" onClick={() => { const n = { sort: "marketCap", dir: "desc" }; setF(n); run(n); }}>Reset</button>}>
            <div className="col">
              <label className="f">Sector<select value={f.sectors?.[0] ?? ""} onChange={(e) => set("sectors", e.target.value ? [e.target.value] : undefined)}><option value="">Any</option>{res?.sectors?.map((s: string) => <option key={s}>{s}</option>)}</select></label>
              <label className="f">Asset type<select value={f.assetTypes?.[0] ?? ""} onChange={(e) => set("assetTypes", e.target.value ? [e.target.value] : undefined)}><option value="">Any</option><option value="equity">Stocks</option><option value="etf">ETFs</option></select></label>
              <div className="grid g2">{NUMS.map(([k, l]) => <label key={k} className="f">{l}<input className="mono" value={f[k] ?? ""} onChange={(e) => set(k, e.target.value === "" ? undefined : Number(e.target.value))} /></label>)}</div>
              <label className="checkbox"><input type="checkbox" checked={f.aboveSma50 === true} onChange={(e) => set("aboveSma50", e.target.checked ? true : undefined)} />Price above 50-day SMA</label>
              <button className="btn primary" onClick={() => run()}>Run screen</button>
              <button className="btn" onClick={async () => { const name = prompt("Save screen as"); if (!name) return; const { sort, dir, ...rest } = f; await api("/screener/saved", { body: { name, filters: { ...rest, sort, dir } } }); saved.reload(); }}>Save screen</button>
              {err && <div className="err">{err}</div>}
            </div>
          </Panel>
          <Panel title="Presets & saved">
            <div className="col">{Object.entries(PRESETS).map(([n, p]) => <button key={n} className="btn sm" onClick={() => { const x = { ...p, sort: "marketCap", dir: "desc" }; setF(x); run(x); }}>{n}</button>)}
              {saved.data?.map((s) => <div key={s.id} className="row"><button className="btn sm grow" onClick={() => { setF(s.filters); run(s.filters); }}>★ {s.name}</button><button className="btn sm ghost" onClick={async () => { await api(`/screener/saved/${s.id}`, { method: "DELETE" }); saved.reload(); }}>✕</button></div>)}</div>
          </Panel>
        </div>
        <Panel title={`Results${res ? ` (${res.count})` : ""}`} flush right={res && <span className="tiny faint">{res.universe}{res.warming ? ` · loading fundamentals for ${res.warming} symbols (rate-limited) — run again shortly` : ""}</span>}>
          {!res ? <Loading /> : !res.rows.length ? <Empty>No securities match these filters.</Empty> :
            <div className="scroll-y" style={{ maxHeight: "calc(100vh - 140px)" }}><table className="t"><thead><tr><th>Symbol</th><th>Sector</th>{th("price", "Price")}{th("changePct", "Chg")}{th("marketCap", "Mkt cap")}{th("volume", "Volume")}{th("pe", "P/E")}{th("eps", "EPS")}{th("dividendYield", "Div %")}{th("revenueGrowth", "Rev gr %")}{th("profitMargin", "Margin %")}{th("beta", "Beta")}{th("rsi14", "RSI")}<th>Trend</th></tr></thead>
              <tbody>{res.rows.map((r: any) => <tr key={r.symbol} className="click" onClick={() => nav(`/terminal/${r.symbol}`)}><td><span className="sym">{r.symbol}</span> <span className="faint small">{r.name.slice(0, 22)}</span></td><td className="muted">{r.sector}</td><td className="num mono">{px(r.price, r.currency ?? "USD")}</td><td className="num"><Chip v={r.changePct} /></td><td className="num mono">{compact(r.marketCap)}</td><td className="num mono">{compact(r.volume)}</td><td className="num mono">{r.pe ?? "—"}</td><td className="num mono">{num(r.eps)}</td><td className="num mono">{num(r.dividendYield)}</td><td className="num mono">{num(r.revenueGrowth, 1)}</td><td className="num mono">{num(r.profitMargin, 1)}</td><td className="num mono">{num(r.beta)}</td><td className="num mono">{r.rsi14 ?? "—"}</td><td>{r.aboveSma50 === null ? "—" : r.aboveSma50 ? <span className="up">▲ SMA50</span> : <span className="down">▼ SMA50</span>}</td></tr>)}</tbody></table></div>}
        </Panel>
      </div>
    </>
  );
}

/** Research: side-by-side fundamental comparison. */
export function Research() {
  const [input, setInput] = useState("AAPL, MSFT, GOOGL, NVDA");
  const [syms, setSyms] = useState(["AAPL", "MSFT", "GOOGL", "NVDA"]);
  const [data, setData] = useState<Record<string, any>>({});
  useEffect(() => { Promise.all(syms.map((s) => Promise.all([api(`/market/fundamentals/${s}`).catch(() => null), api(`/market/quote/${s}`).catch(() => null)]).then(([f, q]) => [s, { f, q }] as const))).then((e) => setData(Object.fromEntries(e))); }, [syms]);
  const rows: [string, (d: any) => string][] = [["Price", (d) => px(d.q?.price, d.q?.currency ?? "USD")], ["Day change", (d) => pct(d.q?.changePct)], ["Market cap (USD)", (d) => bigMoney(d.f?.marketCap)], ["P/E", (d) => d.f?.peRatio ?? "n/a"], ["EPS", (d) => (d.f?.eps ? px(d.f.eps, d.f.currency ?? "USD") + (d.f.perHomeShare ? " (home share)" : "") : "—")], ["Dividend yield", (d) => (d.f ? `${d.f.dividendYield}%` : "—")], ["Beta", (d) => d.f?.beta ?? "—"], ["Revenue (TTM)", (d) => bigMoney(d.f?.revenueTTM, d.f?.currency ?? "USD")], ["Net income (TTM)", (d) => bigMoney(d.f?.netIncomeTTM, d.f?.currency ?? "USD")], ["Revenue growth", (d) => (d.f ? `${d.f.revenueGrowthYoY}%` : "—")], ["Profit margin", (d) => (d.f ? `${d.f.profitMargin}%` : "—")], ["52-week range", (d) => (d.q?.week52Low ? `${px(d.q.week52Low, d.q.currency ?? "USD")} – ${px(d.q.week52High, d.q.currency ?? "USD")}` : "—")], ["Last EPS surprise", (d) => (d.f?.earnings?.length ? pct(d.f.earnings.at(-1).surprisePct) : "—")]];
  const anyF = Object.values(data).find((d: any) => d.f)?.f;
  return (
    <>
      <div className="page-title"><h1>Research — company comparison</h1><DataBadge dataType={anyF?.dataType} source={anyF?.sourceLabel} /></div>
      <Panel title="Compare" right={<><input className="mono" value={input} onChange={(e) => setInput(e.target.value.toUpperCase())} style={{ width: 280 }} /><button className="btn primary sm" onClick={() => setSyms(input.split(/[ ,]+/).filter(Boolean).slice(0, 6))}>Compare</button></>} flush>
        <table className="t"><thead><tr><th>Metric</th>{syms.map((s) => <th key={s} className="num">{s}</th>)}</tr></thead><tbody>{rows.map(([l, fn]) => <tr key={l}><td className="muted">{l}</td>{syms.map((s) => <td key={s} className="num mono">{data[s] ? fn(data[s]) : "…"}</td>)}</tr>)}</tbody></table>
      </Panel>
      <div className="note small" style={{ marginTop: 6 }}>Tip: ask the AI Mentor “Explain {syms[0]}'s financial statements” for a guided walkthrough. Analyst estimates appear only when a licensed provider is configured.</div>
    </>
  );
}
