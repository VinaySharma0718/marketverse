import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api } from "../api";
import { useApi } from "../lib/hooks";
import { Markdown } from "../lib/md";
import { money, num, time } from "../lib/format";
import { Panel, Loading, Badge, Seg, Empty } from "../components/ui";
import { PriceChart } from "../components/PriceChart";

export function Learn() {
  const courses = useApi<any[]>("/learn/courses");
  const prog = useApi<any>("/learn/progress");
  const certs = useApi<any[]>("/learn/certificates");
  const ch = useApi<any[]>("/learn/challenges", { poll: 15000 });
  const rec = useApi<any[]>("/learn/recommendations");
  const [lvl, setLvl] = useState<"all" | "beginner" | "intermediate" | "advanced">("all");
  const nav = useNavigate();
  const list = (courses.data ?? []).filter((c) => lvl === "all" || c.level === lvl);
  return (
    <>
      <div className="page-title"><h1>Learn</h1>{prog.data && <span className="small faint">{prog.data.coursesCompleted}/{prog.data.totalCourses} courses · {prog.data.lessonsCompleted}/{prog.data.totalLessons} lessons</span>}</div>
      <div className="grid g4" style={{ marginBottom: 6 }}>
        {prog.data?.byLevel.map((b: any) => <Panel key={b.level}><div className="stat"><div className="k">{b.level}</div><div className="v">{b.completed}/{b.total}</div><div className="bar" style={{ marginTop: 6 }}><span style={{ width: `${(b.completed / b.total) * 100}%` }} /></div></div></Panel>)}
        <Panel className="ai-panel"><div className="stat"><div className="k">Certificates</div><div className="v">{certs.data?.length ?? 0}</div><div className="s faint">earned by completing lessons + quiz</div></div></Panel>
      </div>
      <div className="split">
        <div className="col" style={{ gap: 6 }}>
          <Panel title="Courses" right={<Seg value={lvl} onChange={setLvl} options={[{ v: "all", l: "All" }, { v: "beginner", l: "Beginner" }, { v: "intermediate", l: "Intermediate" }, { v: "advanced", l: "Advanced" }]} />}>
            {!courses.data ? <Loading /> : <div className="grid g2">{list.map((c) => (
              <div key={c.id} className="panel" style={{ padding: 10 }}>
                <div className="row between"><Badge kind={c.level === "beginner" ? "up" : c.level === "intermediate" ? "blue" : "ai"}>{c.level}</Badge>{c.certified && <Badge kind="up">✓ Certified</Badge>}</div>
                <div className="bold" style={{ margin: "6px 0 2px" }}>{c.title}</div>
                <div className="small muted">{c.summary}</div>
                <div className="bar" style={{ margin: "8px 0" }}><span style={{ width: `${c.progressPct}%` }} /></div>
                <div className="col" style={{ gap: 2 }}>{c.lessons.map((l: any) => <Link key={l.id} to={`/learn/lesson/${l.id}`} className="row small"><span className={l.completed ? "up" : "faint"}>{l.completed ? "●" : "○"}</span><span className="grow">{l.title}</span>{l.exercise && <Badge>exercise</Badge>}<span className="faint tiny">{l.minutes}m</span></Link>)}
                  <button className={`btn sm ${c.quiz.passed ? "" : "primary"}`} style={{ marginTop: 4 }} onClick={() => nav(`/learn/quiz/${c.quiz.id}`)}>{c.quiz.passed ? "✓ Quiz passed — retake" : `Take quiz (${c.quiz.questions} questions)`}</button></div>
              </div>))}</div>}
          </Panel>
        </div>
        <div className="col" style={{ gap: 6 }}>
          <Panel title="Recommended for you" className="ai-panel">{rec.data?.length ? rec.data.map((r) => <div key={r.courseId} className="note small" style={{ marginBottom: 4 }}><b>{r.title}</b> <Badge kind={r.kind === "behavior" ? "ai" : ""}>{r.kind === "behavior" ? "from your trading" : "next step"}</Badge><div className="faint">{r.reason}</div></div>) : <Empty>All caught up</Empty>}</Panel>
          <Panel title="Trading challenges">{ch.data?.map((c) => <div key={c.id} className="note small" style={{ marginBottom: 4 }}><div className="row between"><b>{c.title}</b>{c.completedAt ? <Badge kind="up">✓ done</Badge> : <Badge>{c.level}</Badge>}</div><div className="muted">{c.description}</div><div className="tiny faint">Now: {c.detail}</div></div>)}<div className="tiny faint">Challenges are checked against your actual simulated account.</div></Panel>
          <Panel title="Certificates">{certs.data?.length ? certs.data.map((c) => <div key={c.id} className="note small" style={{ marginBottom: 4, borderColor: "rgba(34,197,94,.35)" }}><div className="bold">🎓 {c.courseTitle}</div><div className="faint">Awarded to {c.display_name} · {time(c.issued_at)} · ID {c.id.slice(0, 8).toUpperCase()}</div></div>) : <Empty>Complete a course to earn a certificate.</Empty>}</Panel>
        </div>
      </div>
    </>
  );
}

export function LessonPage() {
  const { id = "" } = useParams();
  const l = useApi<any>(`/learn/lessons/${id}`, { deps: [id] });
  const nav = useNavigate();
  if (!l.data) return <Loading />;
  const L = l.data;
  return (
    <>
      <div className="page-title"><Link to="/learn" className="faint">Learn</Link><span className="faint">/</span><span className="muted">{L.courseTitle}</span></div>
      <div className="split">
        <Panel title={L.title} right={L.completed ? <Badge kind="up">Completed</Badge> : <span className="faint small">{L.minutes} min</span>}>
          <div className="lesson-body"><Markdown text={L.body} /></div>
          <div className="row" style={{ marginTop: 16 }}>
            {L.prev && <button className="btn" onClick={() => nav(`/learn/lesson/${L.prev}`)}>← Previous</button>}
            <div className="grow" />
            {!L.completed && <button className="btn primary" onClick={async () => { await api(`/learn/lessons/${id}/complete`, { method: "POST" }); l.reload(); }}>Mark complete</button>}
            {L.next ? <button className="btn" onClick={() => nav(`/learn/lesson/${L.next}`)}>Next →</button> : <button className="btn primary" onClick={() => nav(`/learn/quiz/q-${L.courseId}`)}>Take the quiz →</button>}
          </div>
        </Panel>
        <div className="col" style={{ gap: 6 }}>
          {L.exercise && <Panel title="Interactive exercise" className="ai-panel"><Exercise kind={L.exercise} /></Panel>}
          <Panel title="Practice in the simulator"><div className="small muted">Apply this lesson with virtual money: <Link className="ai" to="/trading">Trading</Link>, explore charts in <Link className="ai" to="/terminal/AAPL">Terminal</Link>, or ask the <Link className="ai" to="/mentor">AI Mentor</Link> to quiz you.</div></Panel>
        </div>
      </div>
    </>
  );
}

function Exercise({ kind }: { kind: string }) {
  const [a, setA] = useState<Record<string, string>>({});
  const v = (k: string, d: string) => Number(a[k] ?? d);
  const inp = (k: string, l: string, d: string) => <label className="f" key={k}>{l}<input className="mono" value={a[k] ?? d} onChange={(e) => setA({ ...a, [k]: e.target.value })} /></label>;
  if (kind === "market-cap") return <div className="col">{inp("p", "Share price ($)", "50")}{inp("s", "Shares outstanding (millions)", "2000")}<div className="mono bold">Market cap = {money(v("p", "50") * v("s", "2000") * 1e6, 0)}</div><div className="tiny faint">{v("p", "50") * v("s", "2000") * 1e6 > 2e11 ? "Mega-cap" : v("p", "50") * v("s", "2000") * 1e6 > 1e10 ? "Large-cap" : v("p", "50") * v("s", "2000") * 1e6 > 2e9 ? "Mid-cap" : "Small/micro-cap"}</div></div>;
  if (kind === "position-size") { const risk = v("acct", "100000") * v("r", "1") / 100; const per = v("e", "50") - v("st", "46"); const sh = per > 0 ? Math.floor(risk / per) : 0; return <div className="col">{inp("acct", "Account value ($)", "100000")}{inp("r", "Risk per trade (%)", "1")}{inp("e", "Entry price", "50")}{inp("st", "Stop price", "46")}<div className="mono bold">Shares = {sh.toLocaleString()} · position {money(sh * v("e", "50"))} ({num((sh * v("e", "50")) / v("acct", "100000") * 100, 1)}% of account)</div><div className="tiny faint">Max planned loss {money(risk)}</div></div>; }
  if (kind === "compound") { const fv = v("pv", "10000") * Math.pow(1 + v("r", "7") / 100 - v("fee", "0") / 100, v("y", "30")); return <div className="col">{inp("pv", "Initial ($)", "10000")}{inp("r", "Annual return (%)", "7")}{inp("fee", "Annual fee (%)", "0")}{inp("y", "Years", "30")}<div className="mono bold">Future value = {money(fv, 0)}</div><div className="tiny faint">Try adding a 1% fee to see its compounding cost.</div></div>; }
  if (kind === "pe-ratio") return <div className="col">{inp("p", "Price ($)", "60")}{inp("e", "EPS ($)", "3")}<div className="mono bold">P/E = {v("e", "3") > 0 ? num(v("p", "60") / v("e", "3")) : "n/a (negative earnings)"}</div><div className="tiny faint">Earnings yield = {v("p", "60") > 0 ? num((v("e", "3") / v("p", "60")) * 100) : "—"}%</div></div>;
  if (kind === "sharpe") { const s = v("sd", "1") > 0 ? (v("m", "0.05") / v("sd", "1")) * Math.sqrt(252) : 0; return <div className="col">{inp("m", "Mean daily return (%)", "0.05")}{inp("sd", "Daily std dev (%)", "1")}<div className="mono bold">Annualised Sharpe ≈ {num(s)}</div></div>; }
  if (kind === "diversification") { const ws = (a.w ?? "40,20,20,10,10").split(",").map(Number).filter((x) => x > 0); const tot = ws.reduce((x, y) => x + y, 0) || 1; const hhi = ws.reduce((s, w) => s + (w / tot) ** 2, 0); return <div className="col">{inp("w", "Position weights (comma-separated)", "40,20,20,10,10")}<div className="mono bold">Effective positions = {num(1 / hhi, 2)} (of {ws.length})</div><div className="tiny faint">HHI = {num(hhi, 3)}. Equal weights maximise effective positions.</div></div>; }
  if (kind === "indicator-lab") return <IndicatorLab />;
  return null;
}

function IndicatorLab() {
  const [sym, setSym] = useState("NVDA"); const [which, setWhich] = useState<"sma" | "rsi" | "macd" | "bb">("sma");
  const h = useApi<any>(`/market/history/${sym}?range=6M`, { deps: [sym] });
  const ind = useMemo(() => ({ sma20: which === "sma", sma50: which === "sma", ema20: false, bb: which === "bb", volume: false, rsi: which === "rsi", macd: which === "macd" }), [which]);
  useEffect(() => {}, []);
  return <div className="col"><div className="row"><input className="mono" value={sym} onChange={(e) => setSym(e.target.value.toUpperCase())} style={{ width: 80 }} /><Seg value={which} onChange={setWhich} options={[{ v: "sma", l: "SMA" }, { v: "bb", l: "Bollinger" }, { v: "rsi", l: "RSI" }, { v: "macd", l: "MACD" }]} /></div>
    {h.data ? <PriceChart bars={h.data.bars} type="line" ind={ind} drawings={[]} height={180} /> : <Loading />}
    <div className="tiny faint">Find a crossover or extreme reading, then check what price did afterwards. Simulated data.</div></div>;
}

export function QuizPage() {
  const { id = "" } = useParams();
  const qz = useApi<any>(`/learn/quizzes/${id}`, { deps: [id] });
  const [ans, setAns] = useState<number[]>([]); const [res, setRes] = useState<any>(null); const [err, setErr] = useState<string | null>(null);
  if (!qz.data) return <Loading />;
  const Q = qz.data;
  return (
    <>
      <div className="page-title"><Link to="/learn" className="faint">Learn</Link><span className="faint">/</span><h1>{Q.title}</h1><span className="small faint">Pass mark {Q.passPct}%</span></div>
      <Panel>
        <div style={{ maxWidth: 760 }}>
          {Q.questions.map((q: any) => (
            <div key={q.index} style={{ marginBottom: 16 }}>
              <div className="bold">{q.index + 1}. {q.q}</div>
              {q.options.map((o: string, i: number) => { const r = res?.results[q.index]; const c = r ? (i === r.answer ? "right" : i === r.chosen ? "wrong" : "") : ans[q.index] === i ? "sel" : ""; return <label key={i} className={`option ${c}`} onClick={() => !res && setAns((a) => { const n = [...a]; n[q.index] = i; return n; })}>{o}</label>; })}
              {res && <div className="small muted">{res.results[q.index].explain}</div>}
            </div>))}
          {err && <div className="err">{err}</div>}
          {!res ? <button className="btn primary" disabled={ans.filter((x) => x !== undefined).length !== Q.questions.length} onClick={async () => { try { setRes(await api(`/learn/quizzes/${id}/submit`, { body: { answers: ans } })); } catch (e) { setErr((e as Error).message); } }}>Submit answers</button> :
            <div className={res.passed ? "ok-msg" : "err"}>Score {res.score}% — {res.passed ? "Passed!" : "Not yet — review the lessons and try again."}{res.certificate && " 🎓 Certificate earned!"} <button className="btn sm" style={{ marginLeft: 8 }} onClick={() => { setRes(null); setAns([]); }}>Retake</button></div>}
        </div>
      </Panel>
    </>
  );
}
