import { useEffect, useState } from "react";
import { api, auth } from "../api";


type Mode = "login" | "register" | "forgot" | "reset" | "verify";

/** Public pages: sign in, create account, forgot/reset password, email verification. */
export function AuthPage() {
  const path = location.pathname;
  const token = new URLSearchParams(location.search).get("token") ?? "";
  const [mode, setMode] = useState<Mode>(path.startsWith("/reset") && token ? "reset" : path.startsWith("/verify") && token ? "verify" : "login");
  const [email, setEmail] = useState(""); const [password, setPassword] = useState(""); const [name, setName] = useState("");
  const [role, setRole] = useState<"student" | "teacher">("student"); const [cash, setCash] = useState("100000");
  const [err, setErr] = useState<string | null>(null); const [ok, setOk] = useState<string | null>(null); const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (mode !== "verify") return;
    api("/auth/verify", { body: { token } }).then(() => setOk("Email verified — you can now trade. Sign in to continue.")).catch((e) => setErr(e.message)).finally(() => { if (auth.token) { setTimeout(() => { location.href = "/"; }, 1200); return; } history.replaceState(null, "", "/"); setMode("login"); });
  }, []); // eslint-disable-line

  async function submit(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setErr(null); setOk(null);
    try {
      if (mode === "login") { const r = await api<any>("/auth/login", { body: { email, password } }); auth.setAccount(null); auth.setToken(r.token); }
      else if (mode === "register") { const r = await api<any>("/auth/register", { body: { email, password, displayName: name, role, startingCash: Number(cash) } }); auth.setAccount(null); auth.setToken(r.token); }
      else if (mode === "forgot") { await api("/auth/forgot", { body: { email } }); setOk("If an account exists for that email, a reset link is on its way. Check your inbox."); }
      else if (mode === "reset") { await api("/auth/reset", { body: { token, password } }); history.replaceState(null, "", "/"); setMode("login"); setPassword(""); setOk("Password updated. Sign in with your new password."); }
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }
  const heading = { login: "Welcome back", register: "Create your account", forgot: "Reset your password", reset: "Choose a new password", verify: "Verifying your email…" }[mode];
  const sub = { login: "Sign in to your VirtuaQuest workspace.", register: "Get $100,000 in virtual capital to trade real markets.", forgot: "We'll email you a link to set a new password.", reset: "Pick a strong password you don't use elsewhere.", verify: "One moment…" }[mode];
  return (
    <div className="auth2">
      <section className="hero">
        <img className="hero-banner" src="/brand/virtuaquest-banner.jpg" alt="VirtuaQuest — Trade · Analyze · Compete" />
        <div className="col" style={{ gap: 26, maxWidth: 520 }}>
          <h1>Trade real markets.<br /><span>Risk nothing.</span></h1>
          <div className="muted" style={{ fontSize: 15, lineHeight: 1.6 }}>A market simulation and quantitative research platform: live prices from US and world exchanges, crypto and options, your own C++ matching engine, and a lab for testing real trading strategies — all with virtual money.</div>
          <div className="col" style={{ gap: 14 }}>
            {[
              ["↗", "Live market data", "US stocks, London, Bombay, Tokyo and 30+ exchanges, 24/7 crypto and US options. Start with $100,000 in virtual capital."],
              ["⇄", "Your own exchange", "Orders matched by a C++ engine with price-time priority — and a Stress Lab to benchmark it."],
              ["</>", "QuantLab", "Backtesting, market making (Avellaneda–Stoikov), statistical arbitrage, optimal execution, regime detection."],
              ["🏆", "Strategy Arena", "Compete in trading competitions and strategy tournaments on identical data."],
            ].map(([i, t, d]) => <div key={t} className="feature"><div className="fi">{i}</div><div><div className="bold">{t}</div><div className="small muted">{d}</div></div></div>)}
          </div>
        </div>
        <div className="tiny faint">Educational simulator. Not a broker — no deposits, no real orders, no investment advice.</div>
      </section>
      <section className="form-side">
        <div className="form-card col" style={{ gap: 18 }}>
          <img className="form-logo" src="/brand/vq-mark.png" alt="VirtuaQuest" />
          <div><div className="bold" style={{ fontSize: 24 }}>{heading}</div><div className="muted" style={{ marginTop: 4 }}>{sub}</div></div>
          {(mode === "login" || mode === "register") && <div className="seg" style={{ display: "grid", gridTemplateColumns: "1fr 1fr" }}>
            <button type="button" className={mode === "login" ? "on" : ""} style={{ padding: 8 }} onClick={() => { setMode("login"); setErr(null); setOk(null); }}>Sign in</button>
            <button type="button" className={mode === "register" ? "on" : ""} style={{ padding: 8 }} onClick={() => { setMode("register"); setErr(null); setOk(null); }}>Create account</button>
          </div>}
          <form className="col" style={{ gap: 14 }} onSubmit={submit}>
            {mode === "register" && <label className="f">Display name<input value={name} onChange={(e) => setName(e.target.value)} required maxLength={60} placeholder="How you'll appear on leaderboards" /></label>}
            {mode !== "reset" && mode !== "verify" && <label className="f">Email<input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="username" placeholder="you@example.com" /></label>}
            {(mode === "login" || mode === "register" || mode === "reset") && <label className="f">
              <span className="row between"><span>{mode === "reset" ? "New password" : "Password"}</span>{mode === "login" && <button type="button" className="btn ghost sm" style={{ height: 18, padding: 0, color: "var(--accent-2)" }} onClick={() => { setMode("forgot"); setErr(null); setOk(null); }}>Forgot password?</button>}</span>
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={mode === "login" ? 1 : 10} autoComplete={mode === "login" ? "current-password" : "new-password"} placeholder={mode === "login" ? "••••••••••" : "At least 10 characters"} />
            </label>}
            {(mode === "register" || mode === "reset") && <div className="tiny faint">At least 10 characters, with letters plus a number or symbol.</div>}
            {mode === "register" && <div className="row">
              <label className="f grow">I am a<select value={role} onChange={(e) => setRole(e.target.value as any)}><option value="student">Student / individual</option><option value="teacher">Teacher / instructor</option></select></label>
              <label className="f grow">Starting capital ($)<input className="mono" value={cash} onChange={(e) => setCash(e.target.value.replace(/[^0-9]/g, ""))} /></label>
            </div>}
            {err && <div className="err">{err}</div>}
            {ok && <div className="ok-msg">{ok}</div>}
            {mode !== "verify" && <button className="btn primary block" style={{ height: 42, fontSize: 14, fontWeight: 600 }} disabled={busy}>{busy ? "…" : mode === "login" ? "Sign in" : mode === "register" ? "Create account" : mode === "forgot" ? "Send reset link" : "Update password"}</button>}
            {(mode === "forgot" || mode === "reset") && <button type="button" className="btn ghost sm" onClick={() => { setMode("login"); history.replaceState(null, "", "/"); }}>← Back to sign in</button>}
          </form>
          <div className="tiny faint" style={{ textAlign: "center" }}>Market data is real · all trading uses virtual money</div>
        </div>
      </section>
    </div>
  );
}
