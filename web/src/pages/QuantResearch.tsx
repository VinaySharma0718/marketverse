import { useMemo, useState } from "react";
import { ResponsiveContainer, LineChart as RLine, Line, XAxis, YAxis, Tooltip, CartesianGrid, Legend, BarChart, Bar, ReferenceLine, Cell } from "recharts";
import { api } from "../api";
import { useApi } from "../lib/hooks";
import { num, pct, money, cls, time } from "../lib/format";
import { Panel, Empty, Badge, Seg, Stat, DataBadge, Loading } from "../components/ui";

const tip = { background: "#0d0f12", border: "1px solid #2a303a", fontSize: 12 };
const ax = { stroke: "#6b7480", fontSize: 10 };
const C = ["#64748b", "#3b82f6", "#22c55e", "#a78bfa", "#f59e0b"];
const dateTick = (t: number) => new Date(t * 1000).toLocaleDateString("en-US", { month: "short", year: "2-digit" });

function useRun<T = any>() {
  const [res, setRes] = useState<T | null>(null); const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const run = async (path: string, body: unknown) => { setBusy(true); setErr(null); try { setRes(await api<T>(path, { body })); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); } };
  return { res, err, busy, run };
}
const Field = ({ label, value, onChange, w = 90 }: { label: string; value: string; onChange: (v: string) => void; w?: number }) => <label className="f">{label}<input className="mono" value={value} onChange={(e) => onChange(e.target.value)} style={{ width: w }} /></label>;
const Calib = ({ c }: { c: any }) => c ? <div className="note small">Calibrated from <b>{c.symbol}</b>: price {money(c.price)}, daily volatility {c.volDailyPct}%{c.adv ? `, avg daily volume ${num(c.adv, 0)}` : ""}. <DataBadge dataType={c.dataType} source={c.source} /></div> : null;

// ───────────────────────────── Market Making Lab ─────────────────────────────
const MM_NAMES: Record<string, string> = { basic: "Basic (fixed spread)", inventory_skew: "Inventory-skewed", avellaneda_stoikov: "Avellaneda–Stoikov", adaptive: "Adaptive (regime + toxicity aware)" };
export function MarketMakingLab() {
  const { res, err, busy, run } = useRun();
  const [symbol, setSymbol] = useState("SPY"); const [sessions, setSessions] = useState("30"); const [gamma, setGamma] = useState("0.0001");
  const [k, setK] = useState("0.1"); const [pathRegime, setPathRegime] = useState("switching");
  const [metric, setMetric] = useState("sessionSharpe");   // scale-free; raw P&L is dominated by the naive strategy's crash losses
  const regimes = res ? [...new Set(res.results.map((r: any) => r.regime))] as string[] : [];
  const chart = regimes.map((rg) => Object.fromEntries([["regime", rg], ...res.results.filter((r: any) => r.regime === rg).map((r: any) => [r.strategy, r[metric]])]));
  const paths = res?.paths ?? [];
  const pathData = paths.length ? paths[0].mid.map((_: number, i: number) => Object.fromEntries([["i", i], ["mid", paths[0].mid[i]], ...paths.map((p: any) => [`inv_${p.strategy}`, p.inventory[i]]), ...paths.map((p: any) => [`pnl_${p.strategy}`, p.pnl[i]])])) : [];
  return (
    <>
      <div className="page-title"><h1>QuantLab · Market Making</h1><Badge kind="blue">runs inside the C++ matching engine</Badge></div>
      <div className="split" style={{ gridTemplateColumns: "300px minmax(0,1fr)" }}>
        <div className="col" style={{ gap: 6 }}>
          <Panel title="Experiment">
            <div className="col">
              <Field label="Calibrate from symbol (real price & volatility)" value={symbol} onChange={(v) => setSymbol(v.toUpperCase())} w={120} />
              <div className="row"><Field label="Sessions / regime" value={sessions} onChange={setSessions} /><Field label="γ (risk aversion)" value={gamma} onChange={setGamma} /></div>
              <div className="row"><Field label="k (fill decay /tick)" value={k} onChange={setK} /><label className="f">Sample path<select value={pathRegime} onChange={(e) => setPathRegime(e.target.value)}>{["calm", "trending", "volatile", "crash", "switching"].map((r) => <option key={r}>{r}</option>)}</select></label></div>
              <button className="btn primary" disabled={busy} onClick={() => run("/quantlab/market-making", { symbol, sessions: Number(sessions), gamma: Number(gamma), k: Number(k), pathRegime })}>{busy ? "Simulating…" : "Run all 4 strategies × 5 regimes"}</button>
              {err && <div className="err">{err}</div>}
            </div>
          </Panel>
          <Panel title="What's being tested">
            <div className="small muted col" style={{ gap: 5 }}>
              <div><b>Basic:</b> fixed spread around mid, ignores inventory.</div>
              <div><b>Inventory-skewed:</b> shifts quotes to unload inventory.</div>
              <div><b>Avellaneda–Stoikov:</b> reservation price r = s − q·γ·σ²·(T−t), spread δ = γσ²(T−t) + (2/γ)·ln(1+γ/k).</div>
              <div><b>Adaptive:</b> A–S with online volatility, regime-scaled γ, wider quotes when recent fills were toxic (adverse selection), trend lean, and withdrawal in extreme volatility.</div>
              <div className="faint tiny">Takers hit quotes with probability ≈ e^(−k·distance); informed traders know the price 10 steps ahead (adverse selection). Every strategy faces the identical random event stream. 1 tick × 1 lot = $1.</div>
            </div>
          </Panel>
        </div>
        <div className="col" style={{ gap: 6 }}>
          {!res ? <Panel><Empty>{busy ? <Loading what="Running thousands of simulated sessions through the C++ engine" /> : "Run the experiment to compare market-making strategies across market regimes."}</Empty></Panel> : <>
            <Calib c={res.calibration} />
            <Panel title="Comparison by regime" right={<Seg value={metric} onChange={setMetric} options={[{ v: "pnlMean", l: "Mean P&L" }, { v: "sessionSharpe", l: "Sharpe" }, { v: "maxDrawdown", l: "Drawdown" }, { v: "meanAbsInventory", l: "|Inventory|" }, { v: "adverseSelection", l: "Adverse sel." }]} />}>
              <ResponsiveContainer width="100%" height={260}><BarChart data={chart}><CartesianGrid stroke="#1c2027" vertical={false} /><XAxis dataKey="regime" {...ax} /><YAxis {...ax} /><Tooltip contentStyle={tip} /><Legend /><ReferenceLine y={0} stroke="#475569" />{Object.keys(MM_NAMES).map((s, i) => <Bar isAnimationActive={false} key={s} dataKey={s} name={MM_NAMES[s]} fill={C[i]} />)}</BarChart></ResponsiveContainer>
            </Panel>
            <Panel title={`Full results (${res.params.sessions} sessions × ${res.params.steps} steps per regime, ${num(res.elapsedMs / 1000, 1)} s)`} flush>
              <div className="scroll-y" style={{ maxHeight: 360 }}><table className="t"><thead><tr><th>Regime</th><th>Strategy</th><th className="num">Mean P&L</th><th className="num">Std</th><th className="num">5% worst</th><th className="num">Win %</th><th className="num">Sharpe</th><th className="num">Spread earned</th><th className="num">Adverse sel.</th><th className="num">Markout/fill</th><th className="num">Fills</th><th className="num">|Inv| avg</th><th className="num">Max DD</th><th className="num">Uptime</th></tr></thead>
                <tbody>{res.results.map((r: any, i: number) => {
                  const best = res.results.filter((x: any) => x.regime === r.regime).reduce((a: any, b: any) => (b.sessionSharpe > a.sessionSharpe ? b : a));
                  return <tr key={i} style={{ background: best === r ? "rgba(34,197,94,.06)" : undefined }}><td className="muted">{r.regime}</td><td>{MM_NAMES[r.strategy]}{best === r && " ★"}</td><td className={`num mono ${cls(r.pnlMean)}`}>{money(r.pnlMean, 0)}</td><td className="num mono faint">{money(r.pnlStd, 0)}</td><td className={`num mono ${cls(r.pnlP5)}`}>{money(r.pnlP5, 0)}</td><td className="num mono">{num(r.winRate * 100, 0)}%</td><td className="num mono bold">{num(r.sessionSharpe)}</td><td className="num mono">{money(r.spreadCaptured, 0)}</td><td className="num mono down">{money(r.adverseSelection, 0)}</td><td className={`num mono ${cls(r.markoutPerFill)}`}>{num(r.markoutPerFill)}</td><td className="num mono">{num(r.fills, 0)}</td><td className="num mono">{num(r.meanAbsInventory)}</td><td className="num mono">{money(r.maxDrawdown, 0)}</td><td className="num mono">{num(r.uptime * 100, 0)}%</td></tr>;
                })}</tbody></table></div>
              <div className="panel-b tiny faint">★ = best Sharpe (mean ÷ std of session P&L) in the regime. Profit without Sharpe is not skill: a strategy can win on average while taking ruinous inventory risk (see "5% worst" and drawdown).</div>
            </Panel>
            {paths.length > 0 && <div className="grid g2">
              <Panel title={`Sample session (${paths[0].regime}): inventory`}><ResponsiveContainer width="100%" height={220}><RLine data={pathData}><CartesianGrid stroke="#1c2027" /><XAxis dataKey="i" {...ax} /><YAxis {...ax} /><Tooltip contentStyle={tip} /><ReferenceLine y={0} stroke="#475569" />{paths.map((p: any, i: number) => <Line isAnimationActive={false} key={p.strategy} dataKey={`inv_${p.strategy}`} name={MM_NAMES[p.strategy]} stroke={C[i]} dot={false} strokeWidth={1.5} />)}</RLine></ResponsiveContainer></Panel>
              <Panel title="Sample session: P&L ($) and mid price"><ResponsiveContainer width="100%" height={220}><RLine data={pathData}><CartesianGrid stroke="#1c2027" /><XAxis dataKey="i" {...ax} /><YAxis yAxisId="l" {...ax} /><YAxis yAxisId="r" orientation="right" {...ax} domain={["auto", "auto"]} /><Tooltip contentStyle={tip} />{paths.map((p: any, i: number) => <Line isAnimationActive={false} key={p.strategy} yAxisId="l" dataKey={`pnl_${p.strategy}`} name={MM_NAMES[p.strategy]} stroke={C[i]} dot={false} strokeWidth={1.5} />)}<Line isAnimationActive={false} yAxisId="r" dataKey="mid" name="mid" stroke="#94a3b8" strokeDasharray="3 3" dot={false} /></RLine></ResponsiveContainer></Panel>
            </div>}
          </>}
        </div>
      </div>
    </>
  );
}

// ───────────────────────────── Statistical Arbitrage Lab ─────────────────────────────
export function StatArbLab() {
  const { res, err, busy, run } = useRun();
  const [a, setA] = useState("XOM"); const [b, setB] = useState("CVX"); const [range, setRange] = useState("2Y"); const [method, setMethod] = useState("static");
  const [entry, setEntry] = useState("2"); const [exit, setExit] = useState("0.5"); const [stop, setStop] = useState("4"); const [train, setTrain] = useState("0.5");
  const data = useMemo(() => res ? res.series.map((s: any, i: number) => ({ ...s, na: s.a / res.series[0].a * 100, nb: s.b / res.series[0].b * 100, idx: i })) : [], [res]);
  const eq = useMemo(() => res ? [...res.train.equity.map((e: any) => ({ time: e.time, train: e.value })), ...res.test.equity.map((e: any) => ({ time: e.time, test: e.value }))] : [], [res]);
  const st = res?.stats;
  const M = (m: any) => [["Return", pct(m.totalReturnPct)], ["Sharpe", num(m.sharpe ?? NaN)], ["Max DD", `${m.maxDrawdownPct}%`], ["Trades", m.totalTrades], ["Win rate", m.winRatePct === null ? "—" : `${m.winRatePct}%`], ["Fees+slip", money((m.feesPaid ?? 0) + (m.slippagePaid ?? 0))]];
  return (
    <>
      <div className="page-title"><h1>QuantLab · Statistical Arbitrage</h1><Badge kind="blue">pairs trading, out-of-sample</Badge>{res && <DataBadge dataType={res.dataType} source={res.source} />}</div>
      <div className="split" style={{ gridTemplateColumns: "300px minmax(0,1fr)" }}>
        <div className="col" style={{ gap: 6 }}>
          <Panel title="Pair & rules">
            <div className="col">
              <div className="row"><Field label="Stock A" value={a} onChange={(v) => setA(v.toUpperCase())} /><Field label="Stock B" value={b} onChange={(v) => setB(v.toUpperCase())} /></div>
              <label className="f">History<Seg value={range} onChange={setRange} options={["1Y", "2Y", "5Y"]} /></label>
              <label className="f">Hedge ratio<Seg value={method} onChange={setMethod} options={[{ v: "static", l: "Static (OLS on train)" }, { v: "kalman", l: "Kalman (adaptive)" }]} /></label>
              <div className="row"><Field label="Entry |z|" value={entry} onChange={setEntry} w={60} /><Field label="Exit |z|" value={exit} onChange={setExit} w={60} /><Field label="Stop |z|" value={stop} onChange={setStop} w={60} /></div>
              <Field label="Train fraction (rest = unseen test)" value={train} onChange={setTrain} w={60} />
              <button className="btn primary" disabled={busy} onClick={() => run("/quantlab/pairs", { a, b, range, method, entryZ: Number(entry), exitZ: Number(exit), stopZ: Number(stop), trainFraction: Number(train) })}>{busy ? "Testing…" : "Run study"}</button>
              {err && <div className="err">{err}</div>}
              <div className="tiny faint">Try XOM/CVX, KO/PEP (live data), JPM/BAC, SPY/QQQ, GOOGL/META. Statistics are estimated on the TRAIN window only; the TEST window is data the model never saw.</div>
            </div>
          </Panel>
        </div>
        <div className="col" style={{ gap: 6 }}>
          {!res ? <Panel><Empty>Pick two related stocks to test whether they form a mean-reverting (cointegrated) pair.</Empty></Panel> : <>
            <div className="grid g4">
              <Panel><Stat k="Return correlation (train)" v={num(st.returnCorrelation, 3)} s="daily log returns" sClass="faint" /></Panel>
              <Panel><Stat k="Cointegration (Engle–Granger)" v={st.cointegrated ? "✓ yes" : "✗ no"} s={`ADF ${st.adf.stat} (${st.adf.lags} lags) · p≈${num(st.adf.pValue, 3)}`} sClass={st.cointegrated ? "up" : "down"} /></Panel>
              <Panel><Stat k="Hedge ratio β" v={num(st.hedgeRatio, 3)} s={`R² ${st.r2}`} sClass="faint" /></Panel>
              <Panel><Stat k="Half-life" v={st.halfLifeBars === null ? "∞" : `${st.halfLifeBars} days`} s="mean-reversion speed" sClass="faint" /></Panel>
            </div>
            {st.warnings.map((w: string) => <div key={w} className="note small" style={{ borderColor: "rgba(245,158,11,.4)", color: "var(--warn)" }}>⚠ {w}</div>)}
            <div className="grid g2">
              <Panel title="Prices (rebased to 100)"><ResponsiveContainer width="100%" height={220}><RLine data={data}><CartesianGrid stroke="#1c2027" /><XAxis dataKey="time" tickFormatter={dateTick} {...ax} /><YAxis {...ax} domain={["auto", "auto"]} /><Tooltip contentStyle={tip} labelFormatter={(t) => new Date(Number(t) * 1000).toLocaleDateString()} /><ReferenceLine x={res.splitTime} stroke="#f59e0b" label={{ value: "train | test", fill: "#f59e0b", fontSize: 10 }} /><Line isAnimationActive={false} dataKey="na" name={res.a} stroke="#3b82f6" dot={false} /><Line isAnimationActive={false} dataKey="nb" name={res.b} stroke="#22c55e" dot={false} /></RLine></ResponsiveContainer></Panel>
              <Panel title={`Spread z-score (${res.method})`}><ResponsiveContainer width="100%" height={220}><RLine data={data}><CartesianGrid stroke="#1c2027" /><XAxis dataKey="time" tickFormatter={dateTick} {...ax} /><YAxis {...ax} domain={[-5, 5]} /><Tooltip contentStyle={tip} labelFormatter={(t) => new Date(Number(t) * 1000).toLocaleDateString()} /><ReferenceLine x={res.splitTime} stroke="#f59e0b" /><ReferenceLine y={Number(entry)} stroke="#ef4444" strokeDasharray="4 4" /><ReferenceLine y={-Number(entry)} stroke="#22c55e" strokeDasharray="4 4" /><ReferenceLine y={0} stroke="#475569" /><Line isAnimationActive={false} dataKey="z" stroke="#a78bfa" dot={false} /></RLine></ResponsiveContainer></Panel>
            </div>
            <Panel title="Equity: in-sample (train) vs out-of-sample (test)"><ResponsiveContainer width="100%" height={220}><RLine data={eq}><CartesianGrid stroke="#1c2027" /><XAxis dataKey="time" tickFormatter={dateTick} {...ax} /><YAxis {...ax} domain={["auto", "auto"]} /><Tooltip contentStyle={tip} labelFormatter={(t) => new Date(Number(t) * 1000).toLocaleDateString()} /><Legend /><Line isAnimationActive={false} dataKey="train" name="Train (in-sample)" stroke="#64748b" dot={false} /><Line isAnimationActive={false} dataKey="test" name="Test (out-of-sample)" stroke="#22c55e" dot={false} /></RLine></ResponsiveContainer></Panel>
            <Panel title="Performance" flush><table className="t"><thead><tr><th>Metric</th><th className="num">Train (in-sample)</th><th className="num">Test (out-of-sample)</th></tr></thead><tbody>{M(res.train.metrics).map(([k], i) => <tr key={k as string}><td className="muted">{k}</td><td className="num mono faint">{M(res.train.metrics)[i][1]}</td><td className="num mono bold">{M(res.test.metrics)[i][1]}</td></tr>)}</tbody></table>
              <div className="panel-b tiny faint">Only the TEST column is evidence. In-sample results always look better because the parameters were fitted there.</div></Panel>
          </>}
        </div>
      </div>
    </>
  );
}

// ───────────────────────────── Optimal Execution Lab ─────────────────────────────
const EX_NAMES: Record<string, string> = { twap: "TWAP", vwap: "VWAP", pov: "POV", almgren_chriss: "Almgren–Chriss", adaptive: "Adaptive" };
export function ExecutionLab() {
  const { res, err, busy, run } = useRun();
  const [symbol, setSymbol] = useState("AAPL"); const [shares, setShares] = useState("250000"); const [side, setSide] = useState("buy");
  const [lambda, setLambda] = useState("0.000001"); const [pov, setPov] = useState("0.1"); const [paths, setPaths] = useState("400");
  const scen = res ? [...new Set(res.results.map((r: any) => r.scenario))] as string[] : [];
  const chart = scen.map((s) => Object.fromEntries([["scenario", res.results.find((r: any) => r.scenario === s).scenarioName], ...res.results.filter((r: any) => r.scenario === s).map((r: any) => [r.strategy, r.meanBps])]));
  const sched = res ? res.schedules.twap.map((_: number, j: number) => Object.fromEntries([["j", j + 1], ...Object.keys(EX_NAMES).map((s) => [s, (res.schedules[s][j] / Number(shares)) * 100])])) : [];
  return (
    <>
      <div className="page-title"><h1>QuantLab · Optimal Execution</h1><Badge kind="blue">Almgren–Chriss vs TWAP / VWAP / POV / adaptive</Badge></div>
      <div className="split" style={{ gridTemplateColumns: "300px minmax(0,1fr)" }}>
        <div className="col" style={{ gap: 6 }}>
          <Panel title="Order">
            <div className="col">
              <div className="row"><Field label="Symbol" value={symbol} onChange={(v) => setSymbol(v.toUpperCase())} /><label className="f">Side<Seg value={side} onChange={setSide} options={["buy", "sell"]} /></label></div>
              <Field label="Shares to execute today" value={shares} onChange={(v) => setShares(v.replace(/\D/g, ""))} w={140} />
              <div className="row"><Field label="A–C risk aversion λ" value={lambda} onChange={setLambda} w={100} /><Field label="POV rate" value={pov} onChange={setPov} w={60} /></div>
              <Field label="Monte Carlo paths" value={paths} onChange={setPaths} w={80} />
              <button className="btn primary" disabled={busy} onClick={() => run("/quantlab/execution", { symbol, shares: Number(shares), side, lambda: Number(lambda), povRate: Number(pov), paths: Number(paths) })}>{busy ? "Simulating…" : "Compare algorithms"}</button>
              {err && <div className="err">{err}</div>}
            </div>
          </Panel>
          <Panel title="Research question"><div className="small muted">Can an adaptive execution algorithm reduce implementation shortfall vs TWAP and VWAP under different volatility and liquidity conditions? Cost = (average execution price − arrival price) in basis points. Lower is better; the spread (std) is execution risk.</div></Panel>
        </div>
        <div className="col" style={{ gap: 6 }}>
          {!res ? <Panel><Empty>Choose an order and compare execution algorithms across market conditions.</Empty></Panel> : <>
            <Calib c={res.calibration} />
            <div className="grid g3">
              <Panel><Stat k="Order size vs avg daily volume" v={`${num(res.participationOfAdv * 100, 1)}%`} s="bigger = more market impact" sClass="faint" /></Panel>
              <Panel><Stat k="A–C urgency κ" v={num(res.kappa, 4)} s="0 = TWAP · higher = front-loaded" sClass="faint" /></Panel>
              <Panel><Stat k="Best by mean cost (normal)" v={EX_NAMES[res.best[0].lowestMean]} s={`best mean+risk: ${EX_NAMES[res.best[0].lowestMeanPlusStd]}`} sClass="faint" /></Panel>
            </div>
            <Panel title="Mean implementation shortfall (bps) by market condition"><ResponsiveContainer width="100%" height={250}><BarChart data={chart}><CartesianGrid stroke="#1c2027" vertical={false} /><XAxis dataKey="scenario" {...ax} /><YAxis {...ax} /><Tooltip contentStyle={tip} formatter={(v: number) => `${v} bps`} /><Legend />{Object.keys(EX_NAMES).map((s, i) => <Bar isAnimationActive={false} key={s} dataKey={s} name={EX_NAMES[s]} fill={C[i]} />)}</BarChart></ResponsiveContainer></Panel>
            <div className="grid g2">
              <Panel title="Execution schedule (% of order done, normal day)"><ResponsiveContainer width="100%" height={220}><RLine data={sched}><CartesianGrid stroke="#1c2027" /><XAxis dataKey="j" {...ax} /><YAxis {...ax} domain={[0, 100]} /><Tooltip contentStyle={tip} formatter={(v: number) => `${num(v, 1)}%`} /><Legend />{Object.keys(EX_NAMES).map((s, i) => <Line isAnimationActive={false} key={s} dataKey={s} name={EX_NAMES[s]} stroke={C[i]} dot={false} />)}</RLine></ResponsiveContainer></Panel>
              <Panel title="Results" flush><div className="scroll-y" style={{ maxHeight: 250 }}><table className="t"><thead><tr><th>Scenario</th><th>Algo</th><th className="num">Mean bps</th><th className="num">Std</th><th className="num">95% worst</th><th className="num">Mean $</th><th className="num">Max part.</th></tr></thead>
                <tbody>{res.results.map((r: any, i: number) => { const b = res.best.find((x: any) => x.scenario === r.scenario); return <tr key={i}><td className="muted small">{r.scenarioName}</td><td>{EX_NAMES[r.strategy]}{b.lowestMean === r.strategy ? " ★" : ""}</td><td className="num mono">{num(r.meanBps)}</td><td className="num mono faint">{num(r.stdBps)}</td><td className="num mono">{num(r.p95Bps)}</td><td className="num mono">{money(r.meanUsd, 0)}</td><td className="num mono">{num(r.maxParticipation * 100, 0)}%</td></tr>; })}</tbody></table></div></Panel>
            </div>
            <div className="note tiny">Model: linear temporary + permanent impact (Almgren–Chriss), U-shaped intraday volume with random variation, identical random paths for every algorithm and scenario. Impact coefficients are assumptions (adjustable via the API), not measured from order-book data.</div>
          </>}
        </div>
      </div>
    </>
  );
}

// ───────────────────────────── Regime Lab ─────────────────────────────
const RG_COLOR: Record<string, string> = { bull: "#22c55e", bear: "#ef4444", sideways: "#64748b", high_volatility: "#f59e0b" };
export function RegimeLab() {
  const { res, err, busy, run } = useRun();
  const [symbol, setSymbol] = useState("SPY"); const [range, setRange] = useState("5Y"); const [states, setStates] = useState("3");
  const strip = (key: "rules" | "kmeans" | "hmm") => res && <div style={{ display: "flex", height: 14, borderRadius: 2, overflow: "hidden" }}>{res.series.filter((_: any, i: number) => i % Math.max(1, Math.floor(res.series.length / 400)) === 0).map((s: any, i: number) => <div key={i} style={{ flex: 1, background: RG_COLOR[s[key]] }} title={`${new Date(s.time * 1000).toLocaleDateString()}: ${s[key]}`} />)}</div>;
  return (
    <>
      <div className="page-title"><h1>Market Intelligence · Regime Detection</h1><Badge kind="blue">rules vs k-means vs Hidden Markov Model</Badge>{res && <DataBadge dataType={res.dataType} source={res.source} />}</div>
      <div className="split" style={{ gridTemplateColumns: "280px minmax(0,1fr)" }}>
        <div className="col" style={{ gap: 6 }}>
          <Panel title="Data"><div className="col">
            <Field label="Symbol" value={symbol} onChange={(v) => setSymbol(v.toUpperCase())} />
            <label className="f">History<Seg value={range} onChange={setRange} options={["1Y", "2Y", "5Y"]} /></label>
            <label className="f">HMM states<Seg value={states} onChange={setStates} options={["2", "3", "4"]} /></label>
            <button className="btn primary" disabled={busy} onClick={() => run("/quantlab/regimes", { symbol, range, states: Number(states) })}>{busy ? "Fitting…" : "Detect regimes"}</button>
            {err && <div className="err">{err}</div>}
          </div></Panel>
          <Panel title="Legend"><div className="col small">{Object.entries(RG_COLOR).map(([k, c]) => <div key={k}><span className="dot" style={{ background: c }} /> {k.replace("_", " ")}</div>)}</div></Panel>
        </div>
        <div className="col" style={{ gap: 6 }}>
          {!res ? <Panel><Empty>Detect bull, bear, sideways and high-volatility regimes in real price history.</Empty></Panel> : <>
            <div className="grid g4">
              <Panel><Stat k="Current regime (HMM)" v={<span style={{ color: RG_COLOR[res.current.hmm] }}>{res.current.hmm.replace("_", " ")}</span>} s={res.current.hmmProbabilities.map((p: any) => `${p.regime} ${num(p.probability * 100, 0)}%`).join(" · ")} sClass="faint" /></Panel>
              <Panel><Stat k="Rules says" v={<span style={{ color: RG_COLOR[res.current.rules] }}>{res.current.rules.replace("_", " ")}</span>} s={`k-means: ${res.current.kmeans.replace("_", " ")}`} sClass="faint" /></Panel>
              <Panel><Stat k="Method agreement" v={`${res.agreement.rulesVsHmm}%`} s={`rules↔k-means ${res.agreement.rulesVsKmeans}% · k-means↔HMM ${res.agreement.kmeansVsHmm}%`} sClass="faint" /></Panel>
              <Panel><Stat k="Days analysed" v={num(res.days, 0)} s={`${new Date(res.from * 1000).toLocaleDateString()} → ${new Date(res.to * 1000).toLocaleDateString()}`} sClass="faint" /></Panel>
            </div>
            <Panel title={`${res.symbol} price with detected regimes`}>
              <ResponsiveContainer width="100%" height={240}><RLine data={res.series}><CartesianGrid stroke="#1c2027" /><XAxis dataKey="time" tickFormatter={dateTick} {...ax} /><YAxis {...ax} domain={["auto", "auto"]} /><Tooltip contentStyle={tip} labelFormatter={(t) => new Date(Number(t) * 1000).toLocaleDateString()} /><Line isAnimationActive={false} dataKey="close" stroke="#e6e9ee" dot={false} strokeWidth={1.2} /></RLine></ResponsiveContainer>
              <div className="col" style={{ gap: 4, marginTop: 6 }}><div className="row small"><span style={{ width: 70 }} className="faint">HMM</span><div className="grow">{strip("hmm")}</div></div><div className="row small"><span style={{ width: 70 }} className="faint">k-means</span><div className="grow">{strip("kmeans")}</div></div><div className="row small"><span style={{ width: 70 }} className="faint">Rules</span><div className="grow">{strip("rules")}</div></div></div>
            </Panel>
            <div className="grid g2">
              <Panel title="HMM states (fitted by Baum–Welch)" flush><table className="t"><thead><tr><th>Regime</th><th className="num">Ann. return</th><th className="num">Ann. vol</th><th className="num">Days</th><th className="num">Avg duration</th></tr></thead><tbody>{res.hmm.states.map((s: any) => <tr key={s.state}><td><span className="dot" style={{ background: RG_COLOR[s.regime] }} /> {s.regime.replace("_", " ")}</td><td className={`num mono ${cls(s.annReturnPct)}`}>{pct(s.annReturnPct, 1)}</td><td className="num mono">{s.annVolPct}%</td><td className="num mono">{s.days}</td><td className="num mono">{s.expectedDurationDays} d</td></tr>)}</tbody></table>
                <div className="panel-b tiny faint">Transition matrix (row = today, column = tomorrow): {res.hmm.transition.map((r: number[]) => `[${r.map((v) => v.toFixed(3)).join(", ")}]`).join(" ")}</div></Panel>
              <Panel title="Does the regime tell us anything about the future?" flush><table className="t"><thead><tr><th>Today's HMM regime</th><th className="num">Avg vol over NEXT 20 days</th><th className="num">Observations</th></tr></thead><tbody>{res.forwardCheck.map((f: any) => <tr key={f.regime}><td><span className="dot" style={{ background: RG_COLOR[f.regime] }} /> {f.regime.replace("_", " ")}</td><td className="num mono">{f.avgNext20dVolPct}%</td><td className="num mono faint">{f.observations}</td></tr>)}</tbody></table>
                <div className="panel-b small">{res.adaptation}<div className="tiny faint" style={{ marginTop: 4 }}>Educational heuristic, not a forecast or advice.</div></div></Panel>
            </div>
          </>}
        </div>
      </div>
    </>
  );
}

// ───────────────────────────── Strategy Tournament ─────────────────────────────
export function Tournament() {
  const list = useApi<any[]>("/quantlab/tournaments");
  const info = useApi<Record<string, any>>("/quantlab/strategy-info");
  const me = useApi<any>("/me");
  const [sel, setSel] = useState<string | null>(null);
  const cur = sel ?? list.data?.[0]?.id ?? null;
  const t = useApi<any>(cur ? `/quantlab/tournaments/${cur}` : null, { deps: [cur] });
  const [rank, setRank] = useState("sharpe");
  const [type, setType] = useState("sma_cross"); const [params, setParams] = useState<Record<string, string>>({ fast: "20", slow: "50" }); const [label, setLabel] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const setT = (v: string) => { setType(v); setParams(Object.fromEntries(Object.entries(info.data?.[v]?.defaults ?? {}).map(([k, x]) => [k, String(x)]))); };
  const entries = [...(t.data?.entries ?? [])].sort((a, b) => { const v = (e: any) => e.metrics[rank] ?? -Infinity; return rank === "maxDrawdownPct" ? v(a) - v(b) : v(b) - v(a); });
  return (
    <>
      <div className="page-title"><h1>Strategy Tournament</h1><Badge kind="ai">identical data · identical costs</Badge></div>
      <div className="split" style={{ gridTemplateColumns: "320px minmax(0,1fr)" }}>
        <div className="col" style={{ gap: 6 }}>
          <Panel title="Tournaments" flush>{!list.data ? <Loading /> : !list.data.length ? <Empty>No tournaments yet</Empty> : <table className="t"><tbody>{list.data.map((x) => <tr key={x.id} className="click" onClick={() => setSel(x.id)} style={{ background: x.id === cur ? "var(--bg-2)" : undefined }}><td><div className="bold small">{x.name}</div><div className="tiny faint">{x.symbol} · {x.range} · {x.entries} entries</div></td></tr>)}</tbody></table>}</Panel>
          {t.data && <Panel title="Submit a strategy">
            <div className="col">
              <Field label="Entry name" value={label} onChange={setLabel} w={200} />
              <select value={type} onChange={(e) => setT(e.target.value)}>{info.data && Object.entries(info.data).map(([k, v]: any) => <option key={k} value={k}>{v.name}</option>)}</select>
              <div className="grid g3">{Object.keys(params).map((k) => <Field key={k} label={k} value={params[k]} onChange={(v) => setParams({ ...params, [k]: v })} w={60} />)}</div>
              <button className="btn primary" onClick={async () => { setMsg(null); try { const r = await api<any>(`/quantlab/tournaments/${cur}/enter`, { body: { label: label || `${type} ${Object.values(params).join("/")}`, strategy: { type, ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, Number(v)])) } } }); setMsg(`Entered: Sharpe ${r.metrics.sharpe ?? "—"}, return ${r.metrics.totalReturnPct}%`); t.reload(); list.reload(); } catch (e) { setMsg((e as Error).message); } }}>Enter tournament</button>
              {msg && <div className="note small">{msg}</div>}
              <div className="tiny faint">Up to 5 entries each. Data was frozen when the tournament was created: {t.data.data_source}.</div>
            </div>
          </Panel>}
          {me.data && me.data.role !== "student" && <CreateTournament onDone={() => list.reload()} />}
        </div>
        <Panel title={t.data ? `${t.data.name} — ${t.data.barCount} bars (${t.data.from ? new Date(t.data.from * 1000).toLocaleDateString() : ""} → ${t.data.to ? new Date(t.data.to * 1000).toLocaleDateString() : ""})` : "Leaderboard"} flush right={<Seg value={rank} onChange={setRank} options={[{ v: "sharpe", l: "Sharpe" }, { v: "totalReturnPct", l: "Return" }, { v: "maxDrawdownPct", l: "Lowest DD" }, { v: "sortino", l: "Sortino" }]} />}>
          {!t.data ? <Empty>Select a tournament</Empty> : !entries.length ? <Empty>No entries yet — be the first.</Empty> :
            <table className="t"><thead><tr><th>#</th><th>Trader</th><th>Entry</th><th>Strategy</th><th className="num">Sharpe</th><th className="num">Return</th><th className="num">Max DD</th><th className="num">Trades</th><th className="num">Win %</th><th>Submitted</th></tr></thead>
              <tbody>{entries.map((e, i) => <tr key={e.id} style={{ background: e.mine ? "rgba(59,130,246,.08)" : undefined }}><td className="mono">{i + 1}</td><td>{e.display_name}{e.mine && <span className="faint"> (you)</span>}</td><td className="bold">{e.label}</td><td className="small muted">{e.strategy.description}</td><td className="num mono bold">{e.metrics.sharpe ?? "—"}</td><td className={`num mono ${cls(e.metrics.totalReturnPct)}`}>{pct(e.metrics.totalReturnPct)}</td><td className="num mono">{e.metrics.maxDrawdownPct}%</td><td className="num mono">{e.metrics.totalTrades}</td><td className="num mono">{e.metrics.winRatePct ?? "—"}</td><td className="small faint">{time(e.created_at)}</td></tr>)}</tbody></table>}
        </Panel>
      </div>
    </>
  );
}
function CreateTournament({ onDone }: { onDone: () => void }) {
  const [name, setName] = useState(""); const [symbol, setSymbol] = useState("QQQ"); const [range, setRange] = useState("2Y"); const [msg, setMsg] = useState<string | null>(null);
  return <Panel title="Create tournament (instructors)"><div className="col">
    <Field label="Name" value={name} onChange={setName} w={220} />
    <div className="row"><Field label="Symbol" value={symbol} onChange={(v) => setSymbol(v.toUpperCase())} /><label className="f">History<Seg value={range} onChange={setRange} options={["1Y", "2Y", "5Y"]} /></label></div>
    <button className="btn" onClick={async () => { try { await api("/quantlab/tournaments", { body: { name, symbol, range } }); setMsg("Created — data snapshot frozen."); onDone(); } catch (e) { setMsg((e as Error).message); } }}>Create</button>
    {msg && <div className="note small">{msg}</div>}
  </div></Panel>;
}
