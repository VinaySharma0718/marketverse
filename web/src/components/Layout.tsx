import { useEffect, useRef, useState } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { api, auth } from "../api";
import { useApi, useLocal } from "../lib/hooks";
import { ago, money, pct, cls } from "../lib/format";
import { CommandPalette } from "./CommandPalette";

/**
 * Navigation is organised around VirtuaQuest's environments. Each section has a main page and
 * sub-pages; a section expands when you're inside it (or when you click its chevron).
 */
interface NavItem { to: string; label: string; ico: string }
interface NavSection { id: string; label: string; ico: string; to: string; children: NavItem[] }
export const NAV_SECTIONS: NavSection[] = [
  { id: "arena", label: "Trading Arena", ico: "▦", to: "/", children: [
    { to: "/trading", label: "Orders & history", ico: "⇅" }, { to: "/portfolio", label: "Portfolio", ico: "◕" }, { to: "/watchlists", label: "Watchlists", ico: "★" }, { to: "/terminal/AAPL", label: "Terminal", ico: "▤" },
  ] },
  { id: "global", label: "Global Markets", ico: "◍", to: "/world", children: [
    { to: "/crypto", label: "Crypto (24/7)", ico: "₿" }, { to: "/options", label: "Options", ico: "⊕" },
  ] },
  { id: "exchange", label: "Exchange", ico: "⇄", to: "/meridian", children: [
    { to: "/virtual", label: "Virtual markets", ico: "⬡" },
  ] },
  { id: "quantlab", label: "QuantLab", ico: "</>", to: "/meridian/quantlab", children: [
    { to: "/quant/market-making", label: "Market making", ico: "⇋" }, { to: "/quant/stat-arb", label: "Statistical arbitrage", ico: "≈" },
    { to: "/quant/execution", label: "Optimal execution", ico: "⏱" },
  ] },
  { id: "intel", label: "Market Intelligence", ico: "↗", to: "/markets", children: [
    { to: "/overview", label: "Market overview", ico: "◧" }, { to: "/quant/regimes", label: "Regime detection", ico: "◐" }, { to: "/screener", label: "Screener", ico: "⧩" }, { to: "/research", label: "Research", ico: "⌕" },
    { to: "/news", label: "News", ico: "☰" }, { to: "/dna", label: "Trading DNA", ico: "⌬" }, { to: "/mentor", label: "AI Mentor", ico: "◈" },
  ] },
  { id: "arena2", label: "Strategy Arena", ico: "🏆", to: "/quant/tournament", children: [
    { to: "/competitions", label: "Trading competitions", ico: "♛" }, { to: "/institutions", label: "Classrooms", ico: "⌂" }, { to: "/learn", label: "Learn", ico: "◈" },
  ] },
  { id: "stress", label: "Exchange Stress Lab", ico: "⚡", to: "/meridian/stress", children: [] },
];
/** Flat list used by the command palette. */
export const NAV_PAGES: NavItem[] = NAV_SECTIONS.flatMap((s) => [{ to: s.to, label: s.label, ico: s.ico }, ...s.children]);

const sectionFor = (path: string) => NAV_SECTIONS.find((s) => s.to === path || s.children.some((c) => path.startsWith(c.to.replace(/\/AAPL$/, ""))) || (s.to !== "/" && path.startsWith(s.to)));

export function Layout() {
  const [collapsed, setCollapsed] = useLocal("mv_sidebar", false);
  const [palette, setPalette] = useState(false);
  const me = useApi<any>("/me");
  const session = useApi<any>("/market/session", { poll: 60000 });
  const pf = useApi<any>("/portfolio", { poll: 15000 });
  const loc = useLocation();
  const active = sectionFor(loc.pathname)?.id;
  const [open, setOpen] = useState<Record<string, boolean>>({});
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setPalette((p) => !p); } if (e.key === "Escape") setPalette(false); };
    window.addEventListener("keydown", onKey); return () => window.removeEventListener("keydown", onKey);
  }, []);
  const s = session.data; const t = pf.data?.totals;
  return (
    <div className={`shell ${collapsed ? "collapsed" : ""}`}>
      <aside className="sidebar">
        <div className="brand"><img className="logo-img" src="/brand/icon-192.png" alt="VirtuaQuest" /><div className="col label" style={{ gap: 0 }}><span className="name">Virtua<span className="q">Quest</span></span><span className="tag">Trade • Analyze • Compete</span></div></div>
        <nav className="nav">
          {NAV_SECTIONS.map((sec) => {
            const expanded = !collapsed && sec.children.length > 0 && (open[sec.id] ?? active === sec.id);
            return (
              <div key={sec.id}>
                <div className="row" style={{ gap: 0 }}>
                  <NavLink to={sec.to} end={sec.to === "/"} className={() => `grow ${active === sec.id ? "active" : ""}`} title={sec.label}><span className="ico">{sec.ico}</span><span className="label">{sec.label}</span></NavLink>
                  {!collapsed && sec.children.length > 0 && <button className="btn ghost sm" style={{ width: 24, padding: 0 }} onClick={() => setOpen({ ...open, [sec.id]: !expanded })} aria-label={`Toggle ${sec.label}`}>{expanded ? "▾" : "▸"}</button>}
                </div>
                {expanded && <div className="sub">{sec.children.map((c) => <NavLink key={c.to} to={c.to} className={({ isActive }) => (isActive ? "active" : "")}>{c.label}</NavLink>)}</div>}
              </div>
            );
          })}
        </nav>
        <div className="sidebar-foot">
          <NavLink to="/settings" className={({ isActive }) => `btn ghost block ${isActive ? "active" : ""}`} style={{ justifyContent: "flex-start" }}><span className="ico">⚙</span><span className="label">Settings</span></NavLink>
          <NavLink to="/learn" className="btn ghost block" style={{ justifyContent: "flex-start" }}><span className="ico">?</span><span className="label">Help & learning</span></NavLink>
          <button className="btn ghost block" style={{ justifyContent: "flex-start" }} onClick={() => setCollapsed(!collapsed)}><span className="ico">{collapsed ? "»" : "«"}</span><span className="label">Collapse</span></button>
        </div>
        <div className="balance-card">
          <div className="k">Virtual Balance</div>
          <div className="v" style={{ color: t && Number(t.totalReturn) < 0 ? "var(--down)" : "var(--up)" }}>{money(t?.equity)}</div>
          <div className={`small mono ${cls(t?.totalReturn)}`}>{t ? `${Number(t.totalReturn) >= 0 ? "▲" : "▼"} ${pct(t.totalReturnPct)}` : "—"} <span className="faint">all time</span></div>
        </div>
      </aside>
      <div className="main">
        <header className="topbar">
          <GlobalSearch onPalette={() => setPalette(true)} />
          <div className="grow" />
          {s && <span className="live-dot" title={s.enforced ? "NYSE regular hours are enforced for fills" : "Simulator open around the clock"}><span className={`dot ${s.session === "regular" ? "on" : "off"}`} />{s.session === "regular" ? "Market Live" : s.isHoliday ? "Market Holiday" : "Market Closed"}</span>}
          <Clock />
          {s?.mode === "real" ? <span className="badge real" title="Live market data · all trading uses virtual money">LIVE DATA · VIRTUAL $</span> : <span className="badge sim" title="No market data keys configured">SIMULATED DATA</span>}
          <AccountSwitch me={me.data} />
          <Notifications />
          <UserMenu me={me.data} />
        </header>
        {me.data && me.data.verificationRequired && !me.data.emailVerified && <VerifyBanner email={me.data.email} />}
        {s && s.mode !== "real" && (
          <div className="row" style={{ padding: "8px 18px", background: "rgba(245,158,11,.10)", borderBottom: "1px solid rgba(245,158,11,.35)", color: "var(--warn)" }}>
            <span className="small grow"><b>Simulated prices, not the real market.</b> This server has no market-data keys. Add <span className="mono">ALPACA_API_KEY_ID</span> and <span className="mono">ALPACA_API_SECRET_KEY</span> to <span className="mono">.env</span> and restart for live prices.</span>
          </div>
        )}
        <main className="content"><Outlet /></main>
      </div>
      {palette && <CommandPalette onClose={() => setPalette(false)} />}
    </div>
  );
}

function Clock() {
  const [now, setNow] = useState(new Date());
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 1000); return () => clearInterval(t); }, []);
  return <span className="mono small muted" title="Coordinated Universal Time">{now.toISOString().slice(11, 19)} (UTC)</span>;
}

function VerifyBanner({ email }: { email: string }) {
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <div className="row" style={{ padding: "8px 18px", background: "rgba(245,158,11,.10)", borderBottom: "1px solid rgba(245,158,11,.35)", color: "var(--warn)" }}>
      <span className="small grow">Verify your email ({email}) to start trading. Check your inbox for the link.</span>
      {msg ? <span className="small">{msg}</span> : <button className="btn sm" onClick={async () => { try { await api("/auth/resend-verification", { method: "POST" }); setMsg("Sent — check your inbox."); } catch (e) { setMsg((e as Error).message); } }}>Resend email</button>}
    </div>
  );
}

function GlobalSearch({ onPalette }: { onPalette: () => void }) {
  const [q, setQ] = useState(""); const [res, setRes] = useState<any[]>([]); const [sel, setSel] = useState(0);
  const nav = useNavigate();
  useEffect(() => { if (!q) { setRes([]); return; } const t = setTimeout(() => api<any[]>(`/market/search?q=${encodeURIComponent(q)}`).then(setRes).catch(() => {}), 120); return () => clearTimeout(t); }, [q]);
  const go = (s: string) => { setQ(""); setRes([]); nav(`/?symbol=${encodeURIComponent(s)}`); };
  return (
    <div className="search">
      <span className="glyph">⌕</span>
      <input placeholder="Search stocks, strategies, or users…" value={q} onChange={(e) => { setQ(e.target.value); setSel(0); }}
        onKeyDown={(e) => { if (e.key === "ArrowDown") setSel((s) => Math.min(s + 1, res.length - 1)); if (e.key === "ArrowUp") setSel((s) => Math.max(s - 1, 0)); if (e.key === "Enter" && res[sel]) go(res[sel].symbol); }} />
      <span className="kbd" style={{ cursor: "pointer" }} onClick={onPalette}>Ctrl K</span>
      {res.length > 0 && <div className="dropdown">{res.map((r, i) => <div key={r.symbol} className={`item ${i === sel ? "sel" : ""}`} onMouseDown={() => go(r.symbol)}><span className="mono bold" style={{ width: 64 }}>{r.symbol}</span><span className="grow ellipsis muted">{r.name}</span><span className="tiny faint upper">{r.asset_type}</span></div>)}</div>}
    </div>
  );
}

function AccountSwitch({ me }: { me: any }) {
  if (!me || me.accounts.length < 2) return null;
  const active = me.accounts.find((a: any) => a.id === me.activeAccountId);
  return (
    <select value={me.activeAccountId} onChange={(e) => { auth.setAccount(e.target.value); location.reload(); }} title="Active trading account" style={{ maxWidth: 190 }}>
      {me.accounts.filter((a: any) => a.kind !== "archived" || a.id === active?.id).map((a: any) => <option key={a.id} value={a.id}>{a.kind === "primary" ? "Main portfolio" : a.name}</option>)}
    </select>
  );
}

function Notifications() {
  const n = useApi<any>("/notifications", { poll: 10000 });
  const [open, setOpen] = useState(false); const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { const f = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); }; document.addEventListener("mousedown", f); return () => document.removeEventListener("mousedown", f); }, []);
  return (
    <div ref={ref} style={{ position: "relative" }}>
      <button className="btn ghost" onClick={() => { setOpen(!open); if (!open && n.data?.unread) api("/notifications/read", { method: "POST" }).then(() => n.reload()); }} title="Notifications" aria-label="Notifications">🔔{n.data?.unread ? <span className="badge down" style={{ marginLeft: 2 }}>{n.data.unread}</span> : null}</button>
      {open && <div className="popover"><div className="panel-h"><h3>Notifications</h3></div><div className="scroll-y" style={{ maxHeight: 360 }}>{n.data?.items.length ? n.data.items.map((i: any) => <div key={i.id} style={{ padding: "8px 12px", borderBottom: "1px solid var(--border)" }}><div>{i.title}</div><div className="small faint">{i.body} · {ago(i.created_at)}</div></div>) : <div className="empty">No notifications</div>}</div></div>}
    </div>
  );
}

function UserMenu({ me }: { me: any }) {
  const [open, setOpen] = useState(false); const ref = useRef<HTMLDivElement>(null); const nav = useNavigate();
  useEffect(() => { const f = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); }; document.addEventListener("mousedown", f); return () => document.removeEventListener("mousedown", f); }, []);
  const initials = (me?.display_name ?? "?").split(/\s+/).map((w: string) => w[0]).join("").slice(0, 2).toUpperCase();
  return (
    <div ref={ref} style={{ position: "relative" }}>
      <button className="avatar" style={{ border: 0, cursor: "pointer" }} onClick={() => setOpen(!open)} title={me?.email} aria-label="Account menu">{initials}</button>
      {open && <div className="popover" style={{ width: 240 }}>
        <div className="panel-b"><div className="bold">{me?.display_name}</div><div className="small faint">{me?.email}</div><div className="tiny faint upper" style={{ marginTop: 4 }}>{me?.role}</div></div>
        <div className="col" style={{ gap: 2, padding: "0 8px 8px" }}>
          <button className="btn ghost block" style={{ justifyContent: "flex-start" }} onClick={() => { setOpen(false); nav("/settings"); }}>Profile & settings</button>
          <button className="btn ghost block" style={{ justifyContent: "flex-start" }} onClick={() => { setOpen(false); nav("/portfolio"); }}>My portfolio</button>
          <button className="btn ghost block" style={{ justifyContent: "flex-start", color: "var(--down)" }} onClick={async () => { try { await api("/auth/logout", { method: "POST" }); } catch {} auth.setToken(null); auth.setAccount(null); }}>Sign out</button>
        </div>
      </div>}
    </div>
  );
}
