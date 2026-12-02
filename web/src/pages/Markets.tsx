import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useApi } from "../lib/hooks";
import { compact, money, pct, cls, ago, px } from "../lib/format";
import { Panel, Chip, DataBadge, Loading, Seg, Badge } from "../components/ui";

export function Markets() {
  const ov = useApi<any>("/market/overview", { poll: 6000 });
  const secs = useApi<any[]>("/market/securities");
  const syms = useMemo(() => (secs.data ?? []).map((s) => s.symbol), [secs.data]);
  const quotes = useApi<Record<string, any>>(syms.length ? `/market/quotes?symbols=${syms.map(encodeURIComponent).join(",")}` : null, { poll: 6000, deps: [syms.length] });
  const [filter, setFilter] = useState<"all" | "equity" | "etf" | "index">("all");
  const [country, setCountry] = useState("all");
  const [sort, setSort] = useState<{ k: string; d: 1 | -1 }>({ k: "symbol", d: 1 });
  const nav = useNavigate();
  const o = ov.data;
  const rows = (secs.data ?? []).filter((s) => (filter === "all" || s.asset_type === filter) && (country === "all" || s.country === country)).map((s) => ({ ...s, q: quotes.data?.[s.symbol] }))
    .sort((a, b) => { const v = (x: any) => sort.k === "symbol" ? x.symbol : sort.k === "chg" ? Number(x.q?.changePct ?? 0) : sort.k === "vol" ? x.q?.volume ?? 0 : Number(x.q?.price ?? 0); return (v(a) > v(b) ? 1 : -1) * sort.d; });
  const countries = [...new Set((secs.data ?? []).map((s) => s.country))];
  const th = (k: string, l: string, num = true) => <th className={`sortable ${num ? "num" : ""}`} onClick={() => setSort({ k, d: sort.k === k ? (-sort.d as 1 | -1) : -1 })}>{l}{sort.k === k ? (sort.d === 1 ? " ↑" : " ↓") : ""}</th>;
  return (
    <>
      <div className="page-title"><h1>Markets</h1><DataBadge dataType={o?.dataType} source={o?.source} asOf={o?.asOf} />{o && <span className="small faint">{o.source}</span>}</div>
      <div className="grid g4" style={{ marginBottom: 12 }}>
        {(o?.indices ?? []).map((i: any) => <Panel key={i.symbol}><Link to={`/terminal/${encodeURIComponent(i.symbol)}`} className="stat" style={{ display: "block", padding: 0 }}><div className="k">{i.name}{i.proxyFor && <span className="faint"> · via {i.symbol}</span>}</div><div className="v">{Number(i.price).toLocaleString("en-US", { maximumFractionDigits: 2 })}</div><div className={`s ${cls(i.changePct)}`}>{Number(i.change).toFixed(2)} ({pct(i.changePct)})</div></Link></Panel>)}
      </div>
      <div className="grid g3" style={{ marginBottom: 12 }}>
        <Panel title="International indices" flush>{!o ? <Loading /> : <table className="t"><tbody>{o.international.map((i: any) => <tr key={i.symbol} className="click" onClick={() => nav(`/terminal/${encodeURIComponent(i.symbol)}`)}><td><span className="sym">{i.symbol}</span> <span className="faint small">{i.proxyFor ?? i.name}</span></td><td><Badge>{i.country}</Badge></td><td className="num mono">{Number(i.price).toLocaleString("en-US", { maximumFractionDigits: 2 })}</td><td className="num"><Chip v={i.changePct} /></td></tr>)}</tbody></table>}</Panel>
        <Panel title="Volatility">{o?.volatility ? <div className="col"><div className="row between"><span className="muted">{o.volatility.proxyFor ?? "CBOE VIX (simulated)"}</span><span className="mono bold" style={{ fontSize: 22 }}>{Number(o.volatility.price).toFixed(2)}</span></div><Chip v={o.volatility.changePct} /><div className="small faint">{o.mode === "real" ? "VIXY tracks short-term VIX futures; a rising price means traders are paying more for volatility protection." : Number(o.volatility.price) > 25 ? "Elevated volatility regime — wider swings, consider smaller position sizes." : Number(o.volatility.price) < 15 ? "Calm regime — volatility is low relative to history." : "Normal volatility regime."}</div></div> : <Loading />}</Panel>
        <Panel title="Sectors" flush>{!o ? <Loading /> : <table className="t"><tbody>{o.sectors.map((s: any) => <tr key={s.sector}><td>{s.sector}</td><td className="num"><div className="bar" style={{ width: 80, display: "inline-block" }}><span style={{ width: `${Math.min(100, Math.abs(Number(s.changePct)) * 40)}%`, background: Number(s.changePct) >= 0 ? "var(--up)" : "var(--down)" }} /></div></td><td className="num"><Chip v={s.changePct} /></td></tr>)}</tbody></table>}</Panel>
      </div>
      <Panel title="All securities" flush right={<><Seg value={filter} onChange={setFilter} options={[{ v: "all", l: "All" }, { v: "equity", l: "Stocks" }, { v: "etf", l: "ETFs" }, { v: "index", l: "Indices" }]} /><select value={country} onChange={(e) => setCountry(e.target.value)}><option value="all">All countries</option>{countries.map((c) => <option key={c}>{c}</option>)}</select></>}>
        <div className="scroll-y" style={{ maxHeight: 560 }}>
          <table className="t"><thead><tr>{th("symbol", "Symbol", false)}<th>Name</th><th>Exchange</th><th>Sector</th>{th("price", "Price")}{th("chg", "Change")}{th("vol", "Volume")}<th className="num">Data</th></tr></thead>
            <tbody>{rows.map((s) => <tr key={s.symbol} className="click" onClick={() => nav(`/terminal/${encodeURIComponent(s.symbol)}`)}><td className="sym">{s.symbol}</td><td className="ellipsis" style={{ maxWidth: 260 }}>{s.name}</td><td className="muted">{s.exchange}</td><td className="muted">{s.sector ?? "—"}</td><td className="num mono">{s.q ? px(s.q.price, s.q.currency ?? "USD") : "—"}</td><td className="num">{s.q ? <Chip v={s.q.changePct} /> : "—"}</td><td className="num mono">{s.q ? compact(s.q.volume) : "—"}</td><td className="num"><DataBadge dataType={s.q?.dataType} /></td></tr>)}</tbody></table>
        </div>
      </Panel>
    </>
  );
}

export function News() {
  const [sym, setSym] = useState("");
  const news = useApi<any[]>(`/market/news${sym ? `?symbol=${encodeURIComponent(sym)}` : ""}`, { poll: 30000, deps: [sym] });
  const markets = useApi<any[]>("/virtual/markets");
  const vm = markets.data?.[0];
  const vEvents = useApi<any>(vm ? `/virtual/markets/${vm.id}` : null, { poll: 15000 });
  return (
    <>
      <div className="page-title"><h1>News</h1></div>
      <div className="grid g2">
        <Panel title="Market news" right={<input placeholder="Filter by symbol" className="mono" value={sym} onChange={(e) => setSym(e.target.value.toUpperCase())} style={{ width: 140 }} />}>
          {!news.data ? <Loading /> : news.data.length === 0 ? <div className="empty">No news.</div> : news.data.map((n) => (
            <article key={n.id} style={{ padding: "10px 0", borderBottom: "1px solid var(--border)" }}>
              <div className="row between" style={{ alignItems: "flex-start" }}>{n.image && <img src={n.image} alt="" style={{ width: 64, height: 44, objectFit: "cover", borderRadius: 3, flex: "none" }} loading="lazy" />}<div className="bold grow">{n.url ? <a href={n.url} target="_blank" rel="noreferrer noopener">{n.headline}</a> : n.headline}</div><DataBadge dataType={n.dataType} source={n.sourceLabel} /></div>
              <div className="small muted" style={{ margin: "4px 0" }}>{n.summary}</div>
              <div className="row small faint">{n.symbols.map((s: string) => <Link key={s} to={`/terminal/${s}`} className="badge">{s}</Link>)}<span>{ago(n.publishedAt)}</span><span>· {n.sourceLabel}</span>{n.sentiment !== "neutral" && <Badge kind={n.sentiment === "positive" ? "up" : "down"}>{n.sentiment}</Badge>}</div>
            </article>))}
          <div className="tiny faint" style={{ marginTop: 8 }}>Headlines open the original publisher. In simulated mode (no API keys) headlines are generated from simulated price moves and labelled as such.</div>
        </Panel>
        <Panel title={`Virtual economy events${vm ? ` — ${vm.name}` : ""}`} right={vm && <Link className="btn sm ghost" to={`/virtual/${vm.id}`}>Open market →</Link>}>
          {!vEvents.data ? <Loading /> : vEvents.data.events.map((e: any) => (
            <article key={e.id} style={{ padding: "10px 0", borderBottom: "1px solid var(--border)" }}>
              <div className="row between"><div className="bold">{e.headline}</div><Badge kind="blue">fictional</Badge></div>
              <div className="small muted">{e.body}</div>
              <div className="tiny faint">{e.ticker ? `${e.ticker} · ` : ""}{ago(e.created_at)} · rule: {e.impact.rule}{e.impact.fairValuePct !== undefined ? ` · fair value ${pct(Number(e.impact.fairValuePct) * (Math.abs(e.impact.fairValuePct) < 1 && e.template !== "earnings" ? 100 : 1))}` : ""}</div>
            </article>))}
        </Panel>
      </div>
    </>
  );
}
