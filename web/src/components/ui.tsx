import type { ReactNode } from "react";
import { cls, pct, signed } from "../lib/format";

export function Panel({ title, right, children, flush, className = "", style }: { title?: ReactNode; right?: ReactNode; children: ReactNode; flush?: boolean; className?: string; style?: React.CSSProperties }) {
  return (
    <section className={`panel ${className}`} style={style}>
      {(title || right) && <div className="panel-h"><h3>{title}</h3>{right && <div className="row">{right}</div>}</div>}
      <div className={`panel-b ${flush ? "flush" : ""}`}>{children}</div>
    </section>
  );
}

export function Stat({ k, v, s, sClass }: { k: ReactNode; v: ReactNode; s?: ReactNode; sClass?: string }) {
  return <div className="stat"><div className="k">{k}</div><div className="v">{v}</div>{s !== undefined && <div className={`s ${sClass ?? ""}`}>{s}</div>}</div>;
}

export const Change = ({ v, abs, dp = 2 }: { v: unknown; abs?: unknown; dp?: number }) => (
  <span className={`mono ${cls(v)}`}>{abs !== undefined && <>{signed(abs, dp)} </>}{abs !== undefined ? `(${pct(v, dp)})` : pct(v, dp)}</span>
);
export const Chip = ({ v }: { v: unknown }) => <span className={`chip ${cls(v)}`}>{pct(v)}</span>;

/** Every market data surface shows where the data came from and whether it is real or simulated. */
export function DataBadge({ dataType, source, asOf }: { dataType?: string; source?: string; asOf?: string }) {
  if (!dataType) return null;
  const sim = dataType === "simulated";
  const label = sim ? "SIMULATED DATA" : dataType === "realtime" ? "REAL-TIME" : dataType === "official-close" ? "OFFICIAL CLOSE" : dataType === "delayed" ? "DELAYED" : dataType.toUpperCase();
  return <span className={`badge ${sim ? "sim" : "real"}`} title={`${source ?? ""}${asOf ? ` · as of ${new Date(asOf).toLocaleString()}` : ""}`}>{label}</span>;
}

export const Badge = ({ children, kind = "" }: { children: ReactNode; kind?: string }) => <span className={`badge ${kind}`}>{children}</span>;

export function Seg<T extends string>({ value, options, onChange, className = "" }: { value: T; options: (T | { v: T; l: ReactNode; c?: string })[]; onChange: (v: T) => void; className?: string }) {
  return (
    <div className={`seg ${className}`}>
      {options.map((o) => { const v = typeof o === "string" ? o : o.v; const l = typeof o === "string" ? o : o.l; const c = typeof o === "string" ? "" : o.c ?? ""; return <button key={v} type="button" className={`${v === value ? "on" : ""} ${c}`} onClick={() => onChange(v)}>{l}</button>; })}
    </div>
  );
}

export function Tabs<T extends string>({ value, tabs, onChange }: { value: T; tabs: { v: T; l: ReactNode }[]; onChange: (v: T) => void }) {
  return <div className="tabs">{tabs.map((t) => <button key={t.v} className={t.v === value ? "on" : ""} onClick={() => onChange(t.v)}>{t.l}</button>)}</div>;
}

export const Loading = ({ what = "Loading" }: { what?: string }) => <div className="empty">{what}…</div>;
export const ErrorBox = ({ error }: { error: string | null }) => (error ? <div className="err">{error}</div> : null);
export const Empty = ({ children }: { children: ReactNode }) => <div className="empty">{children}</div>;

export function Sparkline({ values, width = 90, height = 26, color }: { values: number[]; width?: number; height?: number; color?: string }) {
  if (values.length < 2) return <svg width={width} height={height} />;
  const min = Math.min(...values), max = Math.max(...values); const r = max - min || 1;
  const pts = values.map((v, i) => `${(i / (values.length - 1)) * width},${height - ((v - min) / r) * (height - 2) - 1}`).join(" ");
  const c = color ?? (values[values.length - 1] >= values[0] ? "var(--up)" : "var(--down)");
  return <svg width={width} height={height}><polyline points={pts} fill="none" stroke={c} strokeWidth="1.5" /></svg>;
}

export function ScoreBar({ label, score, hint }: { label: string; score: number | null; hint?: string }) {
  const color = score === null ? "var(--text-3)" : score >= 70 ? "var(--up)" : score >= 50 ? "var(--warn)" : "var(--down)";
  return (
    <div className="col" style={{ gap: 4 }} title={hint}>
      <div className="row between"><span className="muted">{label}</span><span className="mono bold" style={{ color }}>{score ?? "—"}</span></div>
      <div className="bar"><span style={{ width: `${score ?? 0}%`, background: color }} /></div>
    </div>
  );
}
