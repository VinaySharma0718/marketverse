import { useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api, newIdempotencyKey } from "../api";
import { useApi } from "../lib/hooks";
import { compact, money, pct, cls, ago, num, signed, time } from "../lib/format";
import { Panel, Chip, Loading, Badge, Seg, Empty, Tabs, Stat } from "../components/ui";
import { PriceChart } from "../components/PriceChart";

export function VirtualHome() {
  const m = useApi<any[]>("/virtual/markets");
  const inst = useApi<any[]>("/institutions");
  const [name, setName] = useState(""); const [instId, setInstId] = useState(""); const [mod, setMod] = useState<"auto" | "manual">("auto"); const [err, setErr] = useState<string | null>(null);
  return (
    <>
      <div className="page-title"><h1>Virtual Markets</h1><Badge kind="blue">Fictional companies · separate exchange</Badge></div>
      <div className="split">
        <Panel title="Exchanges" flush>{!m.data ? <Loading /> : <table className="t"><thead><tr><th>Market</th><th>Scope</th><th className="num">Listed</th><th>Moderation</th><th className="num">Starting cash</th><th className="num">Sentiment</th><th className="num">Policy rate</th></tr></thead>
          <tbody>{m.data.map((x) => <tr key={x.id}><td><Link to={`/virtual/${x.id}`} className="bold">{x.name}</Link></td><td>{x.institution_name ? <Badge kind="ai">{x.institution_name}</Badge> : <Badge>Global</Badge>}</td><td className="num mono">{x.listed}</td><td>{x.moderation}</td><td className="num mono">{money(x.starting_cash, 0)}</td><td className={`num mono ${cls(x.sentiment)}`}>{num(x.sentiment)}</td><td className="num mono">{num(x.rate_level * 100)}%</td></tr>)}</tbody></table>}</Panel>
        <Panel title="Create a market">
          <form className="col" onSubmit={async (e) => { e.preventDefault(); setErr(null); try { await api("/virtual/markets", { body: { name, institutionId: instId || undefined, moderation: mod } }); setName(""); m.reload(); } catch (x) { setErr((x as Error).message); } }}>
            <label className="f">Name<input value={name} onChange={(e) => setName(e.target.value)} required /></label>
            <label className="f">Classroom (optional)<select value={instId} onChange={(e) => setInstId(e.target.value)}><option value="">Personal / global</option>{inst.data?.filter((i) => i.my_role !== "student").map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}</select></label>
            <label className="f">Listing moderation<select value={mod} onChange={(e) => setMod(e.target.value as any)}><option value="auto">Auto-approve</option><option value="manual">Instructor approval</option></select></label>
            {err && <div className="err">{err}</div>}<button className="btn primary">Create</button>
          </form>
          <div className="tiny faint" style={{ marginTop: 8 }}>Each virtual market has its own order book, cash, market-maker liquidity and event engine. Prices emerge from order flow.</div>
        </Panel>
      </div>
    </>
  );
}

export function VirtualMarket() {
  const { id = "" } = useParams();
  const d = useApi<any>(`/virtual/markets/${id}`, { poll: 4000 });
  const lb = useApi<any[]>(`/virtual/markets/${id}/leaderboard`, { poll: 15000 });
  const meta = useApi<any>("/virtual/meta");
  const [tab, setTab] = useState<"companies" | "create" | "events">("companies");
  const nav = useNavigate();
  if (d.error) return <div className="err">{d.error}</div>;
  if (!d.data) return <Loading />;
  const { market, companies, events, portfolio, canModerate } = d.data;
  return (
    <>
      <div className="page-title"><Link to="/virtual" className="faint">Virtual Markets</Link><span className="faint">/</span><h1>{market.name}</h1><Badge kind="blue">fictional</Badge><span className="small faint">sentiment {num(market.sentiment)} · policy rate {num(market.rate_level * 100)}%</span></div>
      <div className="grid g4" style={{ marginBottom: 6 }}>
        <Panel><Stat k="Your equity" v={money(portfolio.equity)} s={pct(portfolio.returnPct)} sClass={cls(portfolio.returnPct)} /></Panel>
        <Panel><Stat k="Cash" v={money(portfolio.cash)} s={`reserved ${money(portfolio.reservedCash)}`} sClass="faint" /></Panel>
        <Panel><Stat k="Holdings" v={portfolio.holdings.length} s={portfolio.holdings.map((h: any) => h.ticker).join(" ") || "—"} sClass="faint" /></Panel>
        <Panel><Stat k="Listed companies" v={companies.filter((c: any) => c.status === "listed").length} s={`${companies.filter((c: any) => c.status === "pending").length} pending approval`} sClass="faint" /></Panel>
      </div>
      <div className="ws">
        <section className="panel wide">
          <Tabs value={tab} onChange={setTab} tabs={[{ v: "companies", l: "Listed companies" }, { v: "create", l: "+ Create company" }, ...(canModerate ? [{ v: "events" as const, l: "Scenario engine" }] : [])]} />
          {tab === "companies" && <table className="t"><thead><tr><th>Company</th><th>Industry</th><th className="num">Price</th><th className="num">24h</th><th className="num">Mkt cap</th><th className="num">Volume 24h</th><th className="num">Fair value</th><th>Status</th></tr></thead>
            <tbody>{companies.map((c: any) => <tr key={c.id} className="click" onClick={() => nav(`/virtual/company/${c.id}`)}><td><span style={{ marginRight: 6 }}>{c.logo}</span><span className="sym">{c.ticker}</span> <span className="faint small">{c.name}</span></td><td className="muted">{c.industry}</td><td className="num mono">{money(c.last_price)}</td><td className="num"><Chip v={c.change24hPct} /></td><td className="num mono">{compact(c.marketCap)}</td><td className="num mono">{compact(c.volume24h)}</td><td className="num mono faint">{money(c.fair_value)}</td><td>{c.status === "pending" ? <span className="row"><Badge kind="sim">pending</Badge>{canModerate && <><button className="btn sm" onClick={async (e) => { e.stopPropagation(); await api(`/virtual/companies/${c.id}/moderate`, { body: { approve: true } }); d.reload(); }}>Approve</button><button className="btn sm ghost" onClick={async (e) => { e.stopPropagation(); await api(`/virtual/companies/${c.id}/moderate`, { body: { approve: false } }); d.reload(); }}>Reject</button></>}</span> : <Badge kind="up">listed</Badge>}</td></tr>)}</tbody></table>}
          {tab === "create" && <CreateCompany marketId={id} industries={meta.data?.industries ?? []} onDone={() => { setTab("companies"); d.reload(); }} />}
          {tab === "events" && canModerate && <ScenarioEngine marketId={id} meta={meta.data} companies={companies} onDone={d.reload} />}
        </section>
        <div className="rail">
          <Panel title="Economic & company events" flush><div className="scroll-y" style={{ maxHeight: 420 }}>{events.map((e: any) => <div key={e.id} className="feed-item"><span className={`tick ${e.impact.fairValuePct > 0 || e.impact.surprisePct > 0 ? "up" : e.impact.fairValuePct < 0 || e.impact.surprisePct < 0 ? "down" : "flat"}`}>{e.ticker ?? "MKT"}</span><span className="hl">{e.headline}</span><div className="faint tiny">{ago(e.created_at)} · rule <span className="mono">{e.impact.rule}</span>{e.impact.fairValueAfter ? ` · FV → ${money(e.impact.fairValueAfter)}` : ""}{e.impact.affected ? ` · ${e.impact.affected.length} companies` : ""}</div></div>)}</div></Panel>
          <Panel title="Leaderboard" flush>{lb.data?.length ? <table className="t"><tbody>{lb.data.map((r, i) => <tr key={r.userId}><td className="faint">{i + 1}</td><td>{r.name}</td><td className="num mono">{money(r.equity, 0)}</td><td className="num"><Chip v={r.returnPct} /></td></tr>)}</tbody></table> : <Empty>Trade to join the leaderboard</Empty>}</Panel>
        </div>
        <Panel title="Your holdings & orders" className="wide" flush>
          {portfolio.holdings.length ? <table className="t"><thead><tr><th>Ticker</th><th className="num">Qty</th><th className="num">Avg</th><th className="num">Price</th><th className="num">Value</th><th className="num">P&L</th></tr></thead><tbody>{portfolio.holdings.map((h: any) => <tr key={h.companyId} className="click" onClick={() => nav(`/virtual/company/${h.companyId}`)}><td className="sym">{h.ticker}</td><td className="num mono">{h.quantity}</td><td className="num mono">{money(h.avgCost)}</td><td className="num mono">{money(h.price)}</td><td className="num mono">{money(h.marketValue)}</td><td className={`num mono ${cls(h.pnl)}`}>{signed(h.pnl)}</td></tr>)}</tbody></table> : <Empty>No holdings yet — open a company to trade.</Empty>}
        </Panel>
      </div>
    </>
  );
}

function CreateCompany({ marketId, industries, onDone }: { marketId: string; industries: string[]; onDone: () => void }) {
  const [f, setF] = useState<any>({ name: "", ticker: "", industry: industries[0] ?? "Technology", logo: "🚀", description: "", headquarters: "", founders: "", initialValuation: 500000000, sharesOutstanding: 20000000, revenue: 50000000, netIncome: 5000000, growth: 0.15 });
  const [err, setErr] = useState<any>(null);
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  return (
    <form className="panel-b grid g3" onSubmit={async (e) => { e.preventDefault(); setErr(null); try { const c = await api<any>(`/virtual/markets/${marketId}/companies`, { body: { ...f, ticker: f.ticker.toUpperCase() } }); alert(c.status === "pending" ? "Submitted for instructor approval." : `${c.ticker} listed at ${money(c.initial_price)}`); onDone(); } catch (x: any) { setErr(x.body?.error?.details ? JSON.stringify(x.body.error.details.fieldErrors) : x.message); } }}>
      <label className="f">Company name<input value={f.name} onChange={set("name")} required /></label>
      <label className="f">Ticker (2–5 letters)<input className="mono" value={f.ticker} onChange={(e) => setF({ ...f, ticker: e.target.value.toUpperCase().replace(/[^A-Z]/g, "") })} maxLength={5} required /></label>
      <label className="f">Logo (emoji/letters)<input value={f.logo} onChange={set("logo")} maxLength={4} /></label>
      <label className="f">Industry<select value={f.industry} onChange={set("industry")}>{industries.map((i) => <option key={i}>{i}</option>)}</select></label>
      <label className="f">Headquarters<input value={f.headquarters} onChange={set("headquarters")} /></label>
      <label className="f">Founders<input value={f.founders} onChange={set("founders")} /></label>
      <label className="f span3">Description<textarea rows={2} value={f.description} onChange={set("description")} /></label>
      <label className="f">Initial valuation ($)<input className="mono" value={f.initialValuation} onChange={set("initialValuation")} /></label>
      <label className="f">Shares outstanding<input className="mono" value={f.sharesOutstanding} onChange={set("sharesOutstanding")} /></label>
      <div className="f"><span className="small muted">Initial share price</span><span className="mono bold" style={{ fontSize: 16 }}>{money(Number(f.initialValuation) / Number(f.sharesOutstanding || 1))}</span></div>
      <label className="f">Annual revenue ($)<input className="mono" value={f.revenue} onChange={set("revenue")} /></label>
      <label className="f">Net income ($)<input className="mono" value={f.netIncome} onChange={set("netIncome")} /></label>
      <label className="f">Expected growth (0.15 = 15%)<input className="mono" value={f.growth} onChange={set("growth")} /></label>
      {err && <div className="err span3">{err}</div>}
      <div className="span3 row"><button className="btn primary">List company</button><span className="small faint">Founders receive 10% of shares. Market makers provide initial liquidity; earnings and events update financials over time.</span></div>
    </form>
  );
}

function ScenarioEngine({ marketId, meta, companies, onDone }: { marketId: string; meta: any; companies: any[]; onDone: () => void }) {
  const [tpl, setTpl] = useState("ai_breakthrough"); const [cid, setCid] = useState(""); const [ind, setInd] = useState(""); const [fv, setFv] = useState(""); const [msg, setMsg] = useState<string | null>(null);
  const t = meta?.templates.find((x: any) => x.id === tpl);
  return (
    <div className="panel-b col">
      <div className="small muted">Trigger a scenario. Each template applies an explicit, recorded rule: fair-value shift × sector sensitivity and a sentiment change. Market makers and noise traders then re-price through the order book.</div>
      <div className="row wrap">
        <label className="f">Template<select value={tpl} onChange={(e) => setTpl(e.target.value)}>{meta?.templates.map((x: any) => <option key={x.id} value={x.id}>{x.title} ({x.scope})</option>)}</select></label>
        {t?.scope === "company" && <label className="f">Company<select value={cid} onChange={(e) => setCid(e.target.value)}><option value="">Random eligible</option>{companies.filter((c) => !t.industries.length || t.industries.includes(c.industry)).map((c) => <option key={c.id} value={c.id}>{c.ticker}</option>)}</select></label>}
        {t?.scope === "industry" && <label className="f">Industry<select value={ind} onChange={(e) => setInd(e.target.value)}><option value="">Random</option>{meta.industries.map((i: string) => <option key={i}>{i}</option>)}</select></label>}
        <label className="f">Override fair-value shift (e.g. -0.1)<input className="mono" value={fv} onChange={(e) => setFv(e.target.value)} placeholder={String(t?.effects.fairValuePct ?? "")} /></label>
        <button className="btn ai" style={{ alignSelf: "flex-end" }} onClick={async () => { const e = await api<any>(`/virtual/markets/${marketId}/events`, { body: { template: tpl, companyId: cid || undefined, industry: ind || undefined, fairValuePct: fv ? Number(fv) : undefined } }); setMsg(e.headline); onDone(); }}>Trigger event</button>
      </div>
      {t && <pre className="mono tiny faint" style={{ margin: 0 }}>Rule: {JSON.stringify({ effects: t.effects, sensitivity: t.sensitivity, rateDelta: t.rateDelta })}</pre>}
      {msg && <div className="ok-msg">Triggered: {msg}</div>}
    </div>
  );
}

export function VirtualCompany() {
  const { cid = "" } = useParams();
  const d = useApi<any>(`/virtual/companies/${cid}`, { poll: 3000 });
  const [side, setSide] = useState<"buy" | "sell">("buy"); const [type, setType] = useState<"market" | "limit">("limit"); const [qty, setQty] = useState("100"); const [price, setPrice] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; t: string } | null>(null); const key = useRef(newIdempotencyKey());
  const mk = useApi<any>(d.data ? `/virtual/markets/${d.data.market_id}` : null, { poll: 5000 });
  if (!d.data) return <Loading />;
  const c = d.data; const pf = mk.data?.portfolio;
  const held = pf?.holdings.find((h: any) => h.companyId === c.id);
  const maxQ = Math.max(1, ...c.book.bids.map((b: any) => b.qty), ...c.book.asks.map((a: any) => a.qty));
  return (
    <>
      <div className="page-title"><Link to={`/virtual/${c.market_id}`} className="faint">← Market</Link><span style={{ fontSize: 20 }}>{c.logo}</span><h1>{c.name}</h1><span className="mono bold">{c.ticker}</span><span className="mono bold" style={{ fontSize: 18 }}>{money(c.last_price)}</span><Badge kind="blue">fictional</Badge><span className="small faint">{c.industry} · {c.headquarters} · Founders: {c.founders}</span></div>
      <div className="ws">
        <Panel title="Price (1-minute bars from executed trades)" className="wide" flush>{c.candles.length > 0 ? <PriceChart bars={c.candles} type="candles" ind={{ sma20: true, sma50: false, ema20: false, bb: false, volume: true, rsi: false, macd: false }} drawings={[]} height={320} /> : <Empty>Waiting for trades…</Empty>}</Panel>
        <div className="rail">
          <Panel title="Order entry">
            <form className="col" onSubmit={async (e) => { e.preventDefault(); setMsg(null); try { const r = await api<any>(`/virtual/markets/${c.market_id}/orders`, { body: { companyId: c.id, side, type, quantity: Number(qty), price: type === "limit" ? Number(price || c.last_price) : undefined }, headers: { "Idempotency-Key": key.current } }); key.current = newIdempotencyKey(); setMsg({ ok: true, t: `${r.order.status} · ${r.order.quantity - r.order.remaining}/${r.order.quantity} filled` }); d.reload(); mk.reload(); } catch (x) { setMsg({ ok: false, t: (x as Error).message }); } }}>
              <Seg className="buysell" value={side} onChange={setSide} options={[{ v: "buy", l: "Buy", c: "b" }, { v: "sell", l: "Sell", c: "s" }]} />
              <Seg value={type} onChange={setType} options={[{ v: "limit", l: "Limit" }, { v: "market", l: "Market (IOC)" }]} />
              <label className="f">Quantity<input className="mono" value={qty} onChange={(e) => setQty(e.target.value.replace(/\D/g, ""))} /></label>
              {type === "limit" && <label className="f">Limit price<input className="mono" value={price} placeholder={c.last_price} onChange={(e) => setPrice(e.target.value)} /></label>}
              <div className="small muted row between"><span>Cash {money(pf?.cash)}</span><span>Held {held?.quantity ?? 0}</span></div>
              <button className={`btn block ${side}`}>{side === "buy" ? "Buy" : "Sell"} {c.ticker}</button>
              {msg && <div className={msg.ok ? "ok-msg" : "err"}>{msg.t}</div>}
            </form>
          </Panel>
          <Panel title="Order book" flush>
            <div className="book-row tiny faint"><span>Price</span><span style={{ textAlign: "right" }}>Size</span><span style={{ textAlign: "right" }}>Orders</span></div>
            {[...c.book.asks].reverse().map((a: any) => <div key={`a${a.price}`} className="book-row down"><span className="depth" style={{ width: `${(a.qty / maxQ) * 100}%`, background: "var(--down)" }} /><span>{num(a.price)}</span><span style={{ textAlign: "right" }}>{a.qty}</span><span style={{ textAlign: "right" }} className="faint">{a.orders}</span></div>)}
            <div className="book-row" style={{ background: "var(--bg-3)" }}><span className="bold">{num(c.last_price)}</span><span /><span className="tiny faint" style={{ textAlign: "right" }}>last</span></div>
            {c.book.bids.map((b: any) => <div key={`b${b.price}`} className="book-row up"><span className="depth" style={{ width: `${(b.qty / maxQ) * 100}%`, background: "var(--up)" }} /><span>{num(b.price)}</span><span style={{ textAlign: "right" }}>{b.qty}</span><span style={{ textAlign: "right" }} className="faint">{b.orders}</span></div>)}
          </Panel>
        </div>
        <Panel title="Fundamentals">
          <table className="t"><tbody>{[["Market cap", compact(c.marketCap)], ["Shares outstanding", compact(c.shares_outstanding)], ["IPO price", money(c.initial_price)], ["Fair value (model)", money(c.fair_value)], ["Revenue (annual)", compact(c.revenue)], ["Net income", compact(c.net_income)], ["EPS", c.eps], ["P/E", c.pe ?? "n/a"], ["Growth assumption", pct(c.growth * 100)], ["Sentiment", num(c.sentiment)]].map(([k, v]) => <tr key={k}><td className="muted">{k}</td><td className="num mono">{v}</td></tr>)}</tbody></table>
          <div className="small muted" style={{ marginTop: 8 }}>{c.description}</div>
          <table className="t" style={{ marginTop: 8 }}><thead><tr><th>Period</th><th className="num">Revenue</th><th className="num">Net income</th><th className="num">Margin</th></tr></thead><tbody>{c.financials.map((r: any) => <tr key={r.period}><td>{r.period}</td><td className="num mono">{compact(r.revenue)}</td><td className="num mono">{compact(r.netIncome)}</td><td className="num mono">{r.margin}%</td></tr>)}</tbody></table>
        </Panel>
        <Panel title="Time & sales" flush><div className="scroll-y" style={{ maxHeight: 360 }}><table className="t blotter"><tbody>{c.trades.map((t: any, i: number) => <tr key={i}><td className="faint">{time(t.executed_at)}</td><td className={`num ${i < c.trades.length - 1 && Number(t.price) < Number(c.trades[i + 1].price) ? "down" : "up"}`}>{num(t.price)}</td><td className="num">{t.quantity}</td></tr>)}</tbody></table></div></Panel>
        <Panel title="News & earnings" className="wide" flush>{c.events.map((e: any) => <div key={e.id} className="feed-item"><span className="hl">{e.headline}</span><div className="small muted">{e.body}</div><div className="tiny faint mono">{ago(e.created_at)} · {JSON.stringify(e.impact)}</div></div>)}</Panel>
      </div>
    </>
  );
}
