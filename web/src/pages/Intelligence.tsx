import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { useApi } from "../lib/hooks";
import { Markdown } from "../lib/md";
import { titleCase, time, num } from "../lib/format";
import { Panel, Loading, Badge, ScoreBar, Empty } from "../components/ui";
import { LineChart } from "../components/PriceChart";

const SUGGESTIONS = ["Why did my portfolio decline?", "Analyze my last ten trades", "What mistakes am I repeating?", "Explain AAPL's financial statements", "Teach me technical analysis", "Explain MACD", "What is diversification?", "How does inflation affect stocks?", "Help me understand my risk exposure"];

export function Mentor() {
  const status = useApi<any>("/mentor/status");
  const hist = useApi<any[]>("/mentor/history");
  const [q, setQ] = useState(""); const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.scrollIntoView({ behavior: "smooth" }); }, [hist.data?.length, busy]);
  async function ask(text: string) {
    if (!text.trim()) return; setBusy(true); setErr(null); setQ("");
    hist.setData([...(hist.data ?? []), { id: "tmp", role: "user", content: text, created_at: new Date().toISOString() }]);
    try { await api("/mentor/ask", { body: { question: text } }); } catch (e) { setErr((e as Error).message); }
    await hist.reload(); setBusy(false);
  }
  return (
    <>
      <div className="page-title"><h1 className="ai">AI Trading Mentor</h1>{status.data && <Badge kind="ai">{status.data.mode === "llm" ? "AI-assisted" : "Built-in analytics mentor"}</Badge>}
        <div className="grow" /><button className="btn sm ghost" onClick={async () => { await api("/mentor/history", { method: "DELETE" }); hist.reload(); }}>Clear conversation</button></div>
      <div className="split">
        <section className="panel ai-panel" style={{ display: "flex", flexDirection: "column", height: "calc(100vh - 110px)" }}>
          <div className="scroll-y grow" style={{ padding: 12 }}>
            {!hist.data ? <Loading /> : hist.data.length === 0 ? <div className="empty"><div className="ai" style={{ fontSize: 28 }}>◈</div><div>Ask about your trades, portfolio, risk, any company, or any concept.</div><div className="small faint">The mentor reads your simulated trading records and attributed market data. It explains its reasoning, separates facts from assumptions, and never guarantees returns.</div></div> :
              <div className="chat">{hist.data.map((m) => <div key={m.id} className={`msg ${m.role}`}>{m.role === "assistant" ? <Markdown text={m.content} /> : m.content}
                {m.meta && <div className="row wrap tiny faint" style={{ marginTop: 6 }}>{m.meta.toolsUsed?.length ? <>Data used: {[...new Set<string>(m.meta.toolsUsed)].map((t) => <Badge key={t}>{t.replace(/^get_/, "").replace(/_/g, " ")}</Badge>)}</> : null}{m.meta.note && <span className="ai">{m.meta.note}</span>}<span>{time(m.created_at)}</span></div>}</div>)}
                {busy && <div className="msg assistant faint">Retrieving your data and analysing…</div>}</div>}
            <div ref={end} />
          </div>
          {err && <div className="err" style={{ margin: 8 }}>{err}</div>}
          <form className="row" style={{ padding: 8, borderTop: "1px solid var(--border)" }} onSubmit={(e) => { e.preventDefault(); ask(q); }}>
            <input className="grow" placeholder="Ask your mentor…" value={q} onChange={(e) => setQ(e.target.value)} disabled={busy} style={{ height: 34 }} />
            <button className="btn ai" disabled={busy || !q.trim()}>Ask</button>
          </form>
        </section>
        <div className="col" style={{ gap: 6 }}>
          <Panel title="Try asking" className="ai-panel"><div className="col" style={{ gap: 4 }}>{SUGGESTIONS.map((s) => <button key={s} className="btn sm ghost" style={{ justifyContent: "flex-start" }} onClick={() => ask(s)} disabled={busy}>{s}</button>)}</div></Panel>
          <Panel title="How the mentor works"><div className="small muted col" style={{ gap: 4 }}>
            <div>1. Understands your question</div><div>2. Retrieves your trades, portfolio, DNA, quotes or lessons via tools</div><div>3. Analyses and explains its reasoning</div><div>4. Separates <b>facts</b> from <b>interpretation</b> and <b>assumptions</b></div><div>5. Links lessons and suggests practice</div>
            <div className="faint tiny">Educational only. Not investment advice.</div></div></Panel>
        </div>
      </div>
    </>
  );
}

export function DNA() {
  const d = useApi<any>("/analytics/dna");
  if (d.error) return <div className="err">{d.error}</div>;
  if (!d.data) return <Loading what="Analysing your trading records" />;
  const { metrics: m, scores, profile, observations, history, recentTrips } = d.data;
  const hseries = ["consistency", "riskManagement", "diversification", "decisionMaking"].map((k, i) => ({ name: k, color: ["#22c55e", "#3b82f6", "#f59e0b", "#a78bfa"][i], data: history.filter((h: any) => h[k] !== null && h[k] !== undefined).map((h: any) => ({ time: Date.parse(h.ts) / 1000, value: h[k] })) })).filter((s) => s.data.length);
  const f = (v: any, dp = 2, suf = "") => (v === null || v === undefined ? "—" : v === Infinity || v === "Infinity" ? "∞" : `${num(v, dp)}${suf}`);
  return (
    <>
      <div className="page-title"><h1 className="ai">⌬ YOUR TRADING DNA</h1><span className="small faint">{d.data.dataNote}</span></div>
      <div className="grid g4" style={{ marginBottom: 6 }}>
        <Panel className="ai-panel"><div className="stat"><div className="k">Trading style</div><div className="v" style={{ fontFamily: "var(--sans)" }}>{profile.tradingStyle}</div><div className="s faint">avg hold {f(m.avgHoldingHours, 1, "h")}</div></div></Panel>
        <Panel className="ai-panel"><div className="stat"><div className="k">Risk profile</div><div className="v" style={{ fontFamily: "var(--sans)" }}>{profile.riskProfile}</div><div className="s faint">β {profile.riskInputs.portfolioBeta} · max pos {profile.riskInputs.largestPositionPct}%</div></div></Panel>
        <Panel className="ai-panel"><div className="stat"><div className="k">Win rate · Profit factor</div><div className="v">{f(m.winRate, 0, "%")} · {f(m.profitFactor)}</div><div className="s faint">{m.roundTrips} closed trades</div></div></Panel>
        <Panel className="ai-panel"><div className="stat"><div className="k">Max drawdown · Sharpe</div><div className="v">{f(m.maxDrawdownPct, 1, "%")} · {f(m.sharpe)}</div><div className="s faint">from equity snapshots</div></div></Panel>
      </div>
      <div className="grid g3">
        <Panel title="Scores (explainable)" className="ai-panel span2">
          <div className="grid g2">{Object.entries(scores).map(([k, s]: any) => (
            <div key={k} className="panel" style={{ padding: 10 }}>
              <ScoreBar label={titleCase(k.replace(/([A-Z])/g, " $1"))} score={s.score} />
              <div className="tiny faint" style={{ margin: "6px 0" }}>{s.explanation}</div>
              {s.score === null ? <div className="small faint">Not enough data yet.</div> : <table className="t"><tbody>{s.components.map((c: any) => <tr key={c.label} title={c.note}><td className="muted">{c.label}</td><td className="num mono">{c.value}</td><td className={`num mono ${c.impact > 0 ? "up" : c.impact < 0 ? "down" : "faint"}`}>{c.impact > 0 ? "+" : ""}{c.impact}</td></tr>)}</tbody></table>}
            </div>))}</div>
          <div className="note small" style={{ marginTop: 8 }}>Profitability ≠ skill. Decision-making uses expectancy shrunk toward neutral for small samples, and the engine flags returns that came with elevated concentration, drawdown or beta.</div>
        </Panel>
        <div className="col" style={{ gap: 6 }}>
          <Panel title="Strengths" className="ai-panel">{profile.strengths.length ? profile.strengths.map((s: string) => <div key={s} className="small up">✓ {s}</div>) : <div className="small faint">Keep trading — strengths appear as evidence accumulates.</div>}</Panel>
          <Panel title="Areas for improvement" className="ai-panel">{profile.areasForImprovement.length ? profile.areasForImprovement.map((s: string) => <div key={s} className="small" style={{ color: "var(--warn)" }}>• {s}</div>) : <div className="small faint">Nothing flagged.</div>}</Panel>
          <Panel title="Personalised learning" className="ai-panel">{d.data.recommendations.map((r: any) => <Link key={r.courseId} to="/learn" className="note small" style={{ display: "block", marginBottom: 4 }}><b>{r.title}</b><div className="faint">{r.reason}</div></Link>)}</Panel>
        </div>
        <Panel title="Behavioural observations (with evidence)" className="ai-panel span2">
          {!observations.length ? <Empty>No patterns detected. Observations require enough trades to be meaningful.</Empty> : observations.map((o: any) => (
            <details key={o.pattern} className="note" style={{ marginBottom: 6 }}>
              <summary className="row" style={{ cursor: "pointer" }}><Badge kind={o.severity === "high" ? "down" : o.severity === "info" ? "up" : "sim"}>{o.severity}</Badge><b>{o.title}</b><span className="grow" /><span className="tiny faint">confidence {Math.round(o.confidence * 100)}%</span></summary>
              <div className="small" style={{ margin: "6px 0" }}>{o.summary}</div>
              <pre className="mono tiny faint" style={{ whiteSpace: "pre-wrap", margin: 0 }}>{JSON.stringify(o.evidence, null, 1)}</pre>
            </details>))}
          <div className="tiny faint">Observations describe trading behaviour from your records — they are not psychological diagnoses.</div>
        </Panel>
        <Panel title="Metrics">
          <table className="t"><tbody>{[["Fills", m.fills], ["Trades / week", f(m.tradesPerWeek, 1)], ["Avg trade return", f(m.avgTradeReturnPct, 2, "%")], ["Expectancy", f(m.expectancyPct, 2, "%")], ["Avg win ÷ avg loss", f(m.riskReward)], ["Effective positions", f(m.effectivePositions, 1)], ["Sectors", m.sectorCount], ["Sizing variation (CV)", f(m.sizingCV)], ["Avg 5-day run before buys", f(m.avgPriorRunPct, 1, "%")], ["Next trade after loss (median)", m.lossRecovery.medianMinutesToNextTrade === null ? "—" : `${num(m.lossRecovery.medianMinutesToNextTrade, 0)} min`], ["Volatile-day trades / win rate", `${m.volatilePeriods.trips} / ${f(m.volatilePeriods.winRate, 0, "%")}`], ["Protective orders placed", m.protectiveOrderUsage.placed]].map(([k, v]) => <tr key={k as string}><td className="muted">{k}</td><td className="num mono">{v}</td></tr>)}</tbody></table>
        </Panel>
        <Panel title="Historical development" className="span2" flush>{hseries.length && hseries[0].data.length > 1 ? <LineChart series={hseries} height={200} /> : <Empty>Score history is recorded each time your DNA is analysed (hourly granularity).</Empty>}</Panel>
        <Panel title="Recent closed trades" flush>{recentTrips.length ? <table className="t"><tbody>{recentTrips.map((t: any, i: number) => <tr key={i}><td className="sym">{t.symbol}</td><td className="num mono">{num(t.qty, 0)}</td><td className={`num mono ${t.pnl >= 0 ? "up" : "down"}`}>{num(t.returnPct, 2)}%</td><td className="num mono faint">{num(t.holdHours, 1)}h</td></tr>)}</tbody></table> : <Empty>No closed trades yet</Empty>}</Panel>
      </div>
    </>
  );
}
