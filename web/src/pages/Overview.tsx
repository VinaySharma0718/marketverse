import { Link, useNavigate } from "react-router-dom";
import { useApi } from "../lib/hooks";
import { money, pct, cls, compact, ago, signed, px, signedPx } from "../lib/format";
import { Panel, Stat, Chip, DataBadge, ScoreBar, Loading } from "../components/ui";

export function Overview() {
  const ov = useApi<any>("/market/overview", { poll: 6000 });
  const pf = useApi<any>("/portfolio", { poll: 6000 });
  const dna = useApi<any>("/analytics/dna");
  const nav = useNavigate();
  const t = pf.data?.totals; const o = ov.data;
  return (
    <>
      <div className="page-title"><h1>Overview</h1><DataBadge dataType={o?.dataType} source={o?.source} asOf={o?.asOf} /></div>
      <div className="grid g6" style={{ marginBottom: 12 }}>
        <Panel><Stat k="Portfolio value" v={money(t?.equity)} s={t && `${signedPx(t.dayChange)} today (${pct(t.dayChangePct)})`} sClass={cls(t?.dayChange)} /></Panel>
        <Panel><Stat k="Total return" v={<span className={cls(t?.totalReturn)}>{money(t?.totalReturn)}</span>} s={pct(t?.totalReturnPct)} sClass={cls(t?.totalReturn)} /></Panel>
        <Panel><Stat k="Buying power" v={money(t?.buyingPower)} s={`Reserved ${money(t?.reservedCash)}`} sClass="faint" /></Panel>
        <Panel><Stat k="Unrealized P&L" v={<span className={cls(t?.unrealizedPnl)}>{money(t?.unrealizedPnl)}</span>} s={`Realized ${money(t?.realizedPnl)}`} sClass="faint" /></Panel>
        {(o?.indices ?? []).slice(0, 2).map((i: any) => <Panel key={i.symbol}><Stat k={i.name} v={Number(i.price).toLocaleString("en-US", { maximumFractionDigits: 2 })} s={pct(i.changePct)} sClass={cls(i.changePct)} /></Panel>)}
      </div>
      <div className="grid g3">
        <Panel title="Major indices" flush>
          {!o ? <Loading /> : <table className="t"><tbody>{[...o.indices, ...(o.volatility ? [o.volatility] : []), ...o.international].map((i: any) => (
            <tr key={i.symbol} className="click" onClick={() => nav(`/terminal/${encodeURIComponent(i.symbol)}`)}><td><div className="sym">{i.symbol}</div><div className="tiny faint">{i.proxyFor ?? i.name}</div></td><td className="num mono">{Number(i.price).toLocaleString("en-US", { maximumFractionDigits: 2 })}</td><td className="num"><Chip v={i.changePct} /></td></tr>))}</tbody></table>}
        </Panel>
        <Panel title="Top movers" flush>
          {!o ? <Loading /> : <table className="t"><thead><tr><th>Gainers</th><th className="num">Chg</th><th>Losers</th><th className="num">Chg</th></tr></thead><tbody>{o.gainers.map((g: any, i: number) => { const l = o.losers[i]; return (
            <tr key={g.symbol}><td><Link className="sym" to={`/terminal/${g.symbol}`}>{g.symbol}</Link></td><td className="num"><Chip v={g.changePct} /></td><td>{l && <Link className="sym" to={`/terminal/${l.symbol}`}>{l.symbol}</Link>}</td><td className="num">{l && <Chip v={l.changePct} />}</td></tr>); })}</tbody></table>}
          {o && <div className="panel-b"><div className="tiny faint upper" style={{ marginBottom: 6 }}>Most active (dollar volume)</div><div className="row wrap">{o.mostActive.map((m: any) => <Link key={m.symbol} to={`/terminal/${m.symbol}`} className="badge">{m.symbol} <span className={cls(m.changePct)}>{pct(m.changePct)}</span></Link>)}</div></div>}
        </Panel>
        <Panel title="Your Trading DNA" className="ai-panel" right={<Link className="btn sm ghost" to="/dna">Open →</Link>}>
          {!dna.data ? <Loading what="Analysing trades" /> : <div className="col" style={{ gap: 10 }}>
            <div className="row between"><span className="muted">Style</span><span className="bold">{dna.data.profile.tradingStyle}</span></div>
            <div className="row between"><span className="muted">Risk profile</span><span className="bold">{dna.data.profile.riskProfile}</span></div>
            <ScoreBar label="Consistency" score={dna.data.scores.consistency.score} />
            <ScoreBar label="Risk management" score={dna.data.scores.riskManagement.score} />
            <ScoreBar label="Diversification" score={dna.data.scores.diversification.score} />
            <ScoreBar label="Decision-making" score={dna.data.scores.decisionMaking.score} />
            {dna.data.observations.filter((x: any) => x.severity !== "info").slice(0, 2).map((x: any) => <div key={x.pattern} className="note small"><span className="ai bold">{x.title}.</span> {x.summary.split(". ")[0]}.</div>)}
            <Link to="/mentor" className="btn ai sm">Ask the mentor about this</Link>
          </div>}
        </Panel>
        <Panel title="Sector performance" className="span2">
          {!o ? <Loading /> : <div className="heat">{o.sectors.map((s: any) => { const v = Number(s.changePct); const a = Math.min(0.45, Math.abs(v) / 4 + 0.06); return <div key={s.sector} className="cell" style={{ background: v >= 0 ? `rgba(34,197,94,${a})` : `rgba(239,68,68,${a})` }}><div className="small">{s.sector}</div><div className="mono bold">{pct(v)}</div><div className="tiny faint">{s.symbol ? `via ${s.symbol} ETF` : `${s.count} stocks`}</div></div>; })}</div>}
        </Panel>
        <Panel title="Recommended for you" className="ai-panel">
          {!dna.data ? <Loading /> : <div className="col">{dna.data.recommendations.map((r: any) => <Link key={r.courseId} to="/learn" className="note small" style={{ display: "block" }}><div className="bold">{r.title}</div><div className="faint">{r.reason}</div></Link>)}</div>}
        </Panel>
        <Panel title="Top holdings" flush className="span2" right={<Link className="btn sm ghost" to="/portfolio">Portfolio →</Link>}>
          {!pf.data ? <Loading /> : pf.data.positions.length === 0 ? <div className="empty">No positions yet. <Link className="ai" to="/trading">Place your first trade →</Link></div> :
            <table className="t"><thead><tr><th>Symbol</th><th className="num">Qty</th><th className="num">Price</th><th className="num">Value</th><th className="num">Weight</th><th className="num">Day</th><th className="num">Unrealized</th></tr></thead><tbody>{pf.data.positions.slice(0, 8).map((p: any) => (
              <tr key={p.symbol} className="click" onClick={() => nav(`/terminal/${p.symbol}`)}><td><span className="sym">{p.symbol}</span> <span className="faint small">{p.name}</span></td><td className="num mono">{p.quantity}</td><td className="num mono">{px(p.price, p.currency ?? "USD")}{p.currency && p.currency !== "USD" && <div className="tiny faint">{money(p.priceUsd)}</div>}</td><td className="num mono">{money(p.marketValue)}</td><td className="num mono">{pct(p.weight, 1, false)}</td><td className={`num mono ${cls(p.dayChange)}`}>{signedPx(p.dayChange)}</td><td className={`num mono ${cls(p.unrealizedPnl)}`}>{signedPx(p.unrealizedPnl)} ({pct(p.unrealizedPct)})</td></tr>))}</tbody></table>}
        </Panel>
        <Panel title="Market news" right={<Link className="btn sm ghost" to="/news">All →</Link>}>
          {!o ? <Loading /> : o.news.slice(0, 5).map((n: any) => <div key={n.id} style={{ padding: "6px 0", borderBottom: "1px solid var(--border)" }}><div className="small">{n.url ? <a href={n.url} target="_blank" rel="noreferrer noopener">{n.headline}</a> : n.headline}</div><div className="tiny faint">{n.symbols.slice(0, 4).join(", ")} · {ago(n.publishedAt)} · {n.dataType === "simulated" ? "simulated" : n.sourceLabel}</div></div>)}
          {o?.moversSource && <div className="tiny faint" style={{ marginTop: 6 }}>Movers: {o.moversSource}{o.mostActive?.[0] ? ` · top volume ${compact(o.mostActive[0].volume)}` : ""}</div>}
        </Panel>
      </div>
    </>
  );
}
