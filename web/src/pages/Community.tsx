import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api, auth } from "../api";
import { useApi } from "../lib/hooks";
import { money, pct, cls, time } from "../lib/format";
import { Panel, Chip, Loading, Badge, Empty } from "../components/ui";

export function Competitions() {
  const list = useApi<any[]>("/competitions");
  const inst = useApi<any[]>("/institutions");
  const [sel, setSel] = useState<string | null>(null);
  const cur = sel ?? list.data?.[0]?.id ?? null;
  const lb = useApi<any>(cur ? `/competitions/${cur}` : null, { poll: 15000, deps: [cur] });
  const [code, setCode] = useState(""); const [msg, setMsg] = useState<string | null>(null);
  const [f, setF] = useState({ name: "", description: "", startingCash: "100000", days: "14", institutionId: "" });
  const join = async (body: any) => { try { const r = await api<any>("/competitions/join", { body }); auth.setAccount(r.accountId); setMsg("Joined — your active account is now the competition account (switch in the top bar)."); list.reload(); } catch (e) { setMsg((e as Error).message); } };
  return (
    <>
      <div className="page-title"><h1>Competitions</h1></div>
      <div className="split">
        <div className="col" style={{ gap: 6 }}>
          <Panel title="Competitions" flush>{!list.data ? <Loading /> : <table className="t"><thead><tr><th>Name</th><th>Scope</th><th className="num">Capital</th><th className="num">Players</th><th>Ends</th><th></th></tr></thead><tbody>{list.data.map((c) => <tr key={c.id} className="click" onClick={() => setSel(c.id)} style={{ background: c.id === cur ? "var(--bg-2)" : undefined }}><td className="bold">{c.name}</td><td>{c.institution_id ? <Badge kind="ai">classroom</Badge> : <Badge>open</Badge>}</td><td className="num mono">{money(c.starting_cash, 0)}</td><td className="num mono">{c.participants}</td><td className="muted">{time(c.ends_at)}</td><td>{c.my_account_id ? <button className="btn sm" onClick={(e) => { e.stopPropagation(); auth.setAccount(c.my_account_id); location.href = "/portfolio"; }}>Trade</button> : <button className="btn sm primary" onClick={(e) => { e.stopPropagation(); join({ id: c.id }); }}>Join</button>}</td></tr>)}</tbody></table>}</Panel>
          <Panel title={lb.data?.competition?.name ?? "Leaderboard"} flush>
            {lb.data && <div className="panel-b small muted">{lb.data.competition.description} {JSON.parse(lb.data.competition.rules || "{}").maxPositionPct ? `· Recommended max position ${JSON.parse(lb.data.competition.rules).maxPositionPct}%` : ""}</div>}
            {!lb.data ? <Empty>Select a competition</Empty> : !lb.data.standings.length ? <Empty>No participants yet</Empty> : <table className="t"><thead><tr><th>#</th><th>Trader</th><th className="num">Equity</th><th className="num">Return</th><th className="num">Positions</th><th className="num">Trades</th><th className="num">Largest pos.</th></tr></thead><tbody>{lb.data.standings.map((s: any) => <tr key={s.accountId}><td className="mono">{s.rank}</td><td>{s.name}</td><td className="num mono">{money(s.equity)}</td><td className="num"><Chip v={s.returnPct} /></td><td className="num mono">{s.positions}</td><td className="num mono">{s.trades}</td><td className={`num mono ${Number(s.largestWeightPct) > 40 ? "down" : ""}`}>{s.largestWeightPct}%</td></tr>)}</tbody></table>}
          </Panel>
        </div>
        <div className="col" style={{ gap: 6 }}>
          <Panel title="Join with code"><form className="row" onSubmit={(e) => { e.preventDefault(); join({ code }); }}><input className="mono grow" placeholder="e.g. GLOBAL" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} /><button className="btn primary">Join</button></form>{msg && <div className="note small" style={{ marginTop: 6 }}>{msg}</div>}</Panel>
          <Panel title="Create competition">
            <form className="col" onSubmit={async (e) => { e.preventDefault(); try { const r = await api<any>("/competitions", { body: { name: f.name, description: f.description, startingCash: Number(f.startingCash), endsAt: new Date(Date.now() + Number(f.days) * 864e5).toISOString(), institutionId: f.institutionId || undefined } }); setMsg(`Created. Join code: ${r.joinCode}`); list.reload(); } catch (x) { setMsg((x as Error).message); } }}>
              <label className="f">Name<input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required /></label>
              <label className="f">Description<input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></label>
              <div className="row"><label className="f grow">Starting cash<input className="mono" value={f.startingCash} onChange={(e) => setF({ ...f, startingCash: e.target.value })} /></label><label className="f grow">Duration (days)<input className="mono" value={f.days} onChange={(e) => setF({ ...f, days: e.target.value })} /></label></div>
              <label className="f">Classroom<select value={f.institutionId} onChange={(e) => setF({ ...f, institutionId: e.target.value })}><option value="">Open to everyone</option>{inst.data?.filter((i) => i.my_role !== "student").map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}</select></label>
              <button className="btn primary">Create</button>
            </form>
          </Panel>
        </div>
      </div>
    </>
  );
}

export function Institutions() {
  const list = useApi<any[]>("/institutions");
  const me = useApi<any>("/me");
  const [code, setCode] = useState(""); const [name, setName] = useState(""); const [msg, setMsg] = useState<string | null>(null);
  return (
    <>
      <div className="page-title"><h1>Institutions</h1><span className="small faint">Schools, universities and clubs — classrooms with their own markets and competitions</span></div>
      <div className="split">
        <Panel title="My institutions" flush>{!list.data ? <Loading /> : !list.data.length ? <Empty>Join one with a code from your instructor.</Empty> : <table className="t"><thead><tr><th>Name</th><th>Type</th><th>My role</th><th className="num">Members</th></tr></thead><tbody>{list.data.map((i) => <tr key={i.id}><td><Link to={`/institutions/${i.id}`} className="bold">{i.name}</Link></td><td className="muted">{i.kind}</td><td><Badge kind={i.my_role === "student" ? "" : "ai"}>{i.my_role}</Badge></td><td className="num mono">{i.members}</td></tr>)}</tbody></table>}</Panel>
        <div className="col" style={{ gap: 6 }}>
          <Panel title="Join with code"><form className="row" onSubmit={async (e) => { e.preventDefault(); try { const r = await api<any>("/institutions/join", { body: { code } }); setMsg(`Joined ${r.name}`); list.reload(); } catch (x) { setMsg((x as Error).message); } }}><input className="mono grow" placeholder="e.g. FIN101" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} /><button className="btn primary">Join</button></form></Panel>
          {me.data && me.data.role !== "student" && <Panel title="Create institution"><form className="row" onSubmit={async (e) => { e.preventDefault(); try { const r = await api<any>("/institutions", { body: { name } }); setMsg(`Created. Student join code: ${r.joinCode}`); list.reload(); } catch (x) { setMsg((x as Error).message); } }}><input className="grow" placeholder="Institution / class name" value={name} onChange={(e) => setName(e.target.value)} required /><button className="btn primary">Create</button></form></Panel>}
          {msg && <div className="note small">{msg}</div>}
        </div>
      </div>
    </>
  );
}

export function InstitutionDetail() {
  const { id = "" } = useParams();
  const d = useApi<any>(`/institutions/${id}`, { poll: 30000 });
  if (d.error) return <div className="err">{d.error}</div>;
  if (!d.data) return <Loading />;
  const I = d.data; const staff = I.myRole !== "student";
  return (
    <>
      <div className="page-title"><Link to="/institutions" className="faint">Institutions</Link><span className="faint">/</span><h1>{I.name}</h1><Badge kind="ai">{I.myRole}</Badge>{staff && <span className="small">Join code: <span className="mono bold">{I.join_code}</span></span>}</div>
      <div className="grid g3" style={{ marginBottom: 6 }}>
        <Panel title="Classroom markets">{I.markets.length ? I.markets.map((m: any) => <div key={m.id}><Link className="ai" to={`/virtual/${m.id}`}>{m.name}</Link> <span className="faint small">({m.moderation} moderation)</span></div>) : <Empty>None yet</Empty>}</Panel>
        <Panel title="Competitions">{I.competitions.length ? I.competitions.map((c: any) => <div key={c.id}><Link className="ai" to="/competitions">{c.name}</Link> <span className="faint small">code {c.join_code} · ends {time(c.ends_at)}</span></div>) : <Empty>None yet</Empty>}</Panel>
        <Panel title="Members"><div className="mono" style={{ fontSize: 22 }}>{I.members.length}</div><div className="small faint">{I.members.filter((m: any) => m.role === "student").length} students</div></Panel>
      </div>
      <Panel title={staff ? "Instructor dashboard — student progress" : "Members"} flush>
        <table className="t"><thead><tr><th>Name</th><th>Role</th>{staff && <><th className="num">Equity</th><th className="num">Return</th><th className="num">Positions</th><th className="num">Trades</th><th className="num">Risk mgmt</th><th className="num">Diversif.</th><th className="num">Decisions</th><th className="num">Courses</th></>}<th>Joined</th></tr></thead>
          <tbody>{I.members.map((m: any) => <tr key={m.id}><td>{m.name}</td><td><Badge>{m.role}</Badge></td>{staff && <><td className="num mono">{money(m.equity)}</td><td className={`num mono ${cls(m.returnPct)}`}>{pct(m.returnPct)}</td><td className="num mono">{m.positions}</td><td className="num mono">{m.fills}</td><td className="num mono">{m.dna?.riskManagement ?? "—"}</td><td className="num mono">{m.dna?.diversification ?? "—"}</td><td className="num mono">{m.dna?.decisionMaking ?? "—"}</td><td className="num mono">{m.learning.coursesCompleted}/{m.learning.totalCourses}</td></>}<td className="muted">{time(m.joinedAt)}</td></tr>)}</tbody></table>
      </Panel>
    </>
  );
}

export function Settings() {
  const me = useApi<any>("/me");
  const providers = useApi<any>("/market/providers");
  const status = useApi<any>("/mentor/status");
  const [name, setName] = useState(""); const [cash, setCash] = useState("100000"); const [msg, setMsg] = useState<string | null>(null);
  if (!me.data) return <Loading />;
  return (
    <>
      <div className="page-title"><h1>Profile & settings</h1></div>
      <div className="grid g2">
        <Panel title="Profile">
          <div className="col">
            <div className="small muted">{me.data.email} · <Badge>{me.data.role}</Badge></div>
            <form className="row" onSubmit={async (e) => { e.preventDefault(); await api("/me", { method: "PATCH", body: { displayName: name } }); setMsg("Saved"); me.reload(); }}><input className="grow" placeholder={me.data.display_name} value={name} onChange={(e) => setName(e.target.value)} /><button className="btn">Rename</button></form>
          </div>
        </Panel>
        <Panel title="Virtual capital">
          <div className="col">
            <div className="small muted">Start over with a new main portfolio. Your current account and its full ledger are archived, not deleted.</div>
            <div className="row"><input className="mono grow" value={cash} onChange={(e) => setCash(e.target.value.replace(/\D/g, ""))} /><button className="btn" onClick={async () => { if (!confirm(`Archive the current portfolio and start fresh with ${money(cash, 0)}?`)) return; const r = await api<any>("/accounts/reset", { body: { startingCash: Number(cash) } }); auth.setAccount(r.accountId); setMsg("New portfolio created"); me.reload(); }}>Reset portfolio</button></div>
          </div>
        </Panel>
        <Panel title="Security">
          <form className="col" onSubmit={async (e) => { e.preventDefault(); const f = new FormData(e.currentTarget as HTMLFormElement); try { await api("/auth/change-password", { body: { currentPassword: f.get("cur"), newPassword: f.get("nw") } }); setMsg("Password changed. Other sessions were signed out."); (e.target as HTMLFormElement).reset(); } catch (x) { setMsg((x as Error).message); } }}>
            <div className="small muted">Email: {me.data.email} · {me.data.emailVerified ? <Badge kind="up">verified</Badge> : <Badge kind="sim">not verified</Badge>}</div>
            <div className="row"><input name="cur" type="password" placeholder="Current password" autoComplete="current-password" className="grow" required /><input name="nw" type="password" placeholder="New password (10+ chars)" autoComplete="new-password" className="grow" required minLength={10} /><button className="btn">Change password</button></div>
            <button type="button" className="btn ghost sm" style={{ alignSelf: "flex-start" }} onClick={async () => { if (!confirm("Sign out of VirtuaQuest on every device, including this one?")) return; await api("/auth/logout-all", { method: "POST" }); auth.setToken(null); }}>Sign out everywhere</button>
          </form>
        </Panel>
        <Panel title="Trading accounts" flush><table className="t"><tbody>{me.data.accounts.map((a: any) => <tr key={a.id}><td>{a.kind === "primary" ? "Main portfolio" : a.name}</td><td><Badge>{a.kind}</Badge></td><td className="num mono">{money(a.starting_cash, 0)}</td><td>{a.id === me.data.activeAccountId ? <Badge kind="up">active</Badge> : <button className="btn sm" onClick={() => { auth.setAccount(a.id); me.reload(); }}>Use</button>}</td></tr>)}</tbody></table></Panel>
        <Panel title="Data & AI">
          <div className="col small">
            <div className="muted">Market data providers (tried in order):</div>
            {providers.data?.providers.map((p: any) => <div key={p.id} className="row"><Badge kind={p.id === "simulated" ? "sim" : "real"}>{p.id}</Badge><span className="muted">{p.label}</span></div>)}
            <div className="faint tiny">{providers.data?.note}</div>
            <div className="muted" style={{ marginTop: 6 }}>AI mentor: <Badge kind="ai">{status.data?.mode === "llm" ? "AI-assisted" : "built-in analytics"}</Badge></div>
          </div>
        </Panel>
      </div>
      {msg && <div className="ok-msg" style={{ marginTop: 6 }}>{msg}</div>}
    </>
  );
}
