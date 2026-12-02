import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api";
import { NAV_PAGES } from "./Layout";

/** Ctrl/Cmd+K: jump to any page, open a security, or start a common action. */
export function CommandPalette({ onClose }: { onClose: () => void }) {
  const [q, setQ] = useState(""); const [sel, setSel] = useState(0); const [syms, setSyms] = useState<any[]>([]);
  const nav = useNavigate();
  useEffect(() => { api<any[]>("/market/securities").then(setSyms).catch(() => {}); }, []);
  const [found, setFound] = useState<any[]>([]);
  useEffect(() => { if (!q.trim()) { setFound([]); return; } const t = setTimeout(() => api<any[]>(`/market/search?q=${encodeURIComponent(q.trim())}`).then(setFound).catch(() => {}), 120); return () => clearTimeout(t); }, [q]);
  const items = useMemo(() => {
    const pages = NAV_PAGES.concat([{ to: "/settings", label: "Settings", ico: "⚙" }]).map((p) => ({ label: `Go to ${p.label}`, hint: "Page", run: () => nav(p.to) }));
    const actions = [
      { label: "Ask the AI Mentor", hint: "Action", run: () => nav("/mentor") },
      { label: "Place an order", hint: "Action", run: () => nav("/trading") },
      { label: "Create a fictional company", hint: "Action", run: () => nav("/virtual") },
      { label: "Join a competition", hint: "Action", run: () => nav("/competitions") },
    ];
    const securities = [...found, ...syms.filter((s) => !found.some((f) => f.symbol === s.symbol))].map((s) => ({ label: `${s.symbol} — ${s.name}`, hint: s.asset_type, run: () => nav(`/terminal/${encodeURIComponent(s.symbol)}`) }));
    const all = [...actions, ...pages, ...securities];
    const t = q.toLowerCase().trim();
    return (t ? all.filter((i) => i.label.toLowerCase().includes(t)) : [...actions, ...pages]).slice(0, 30);
  }, [q, syms, found, nav]);
  const run = (i: number) => { items[i]?.run(); onClose(); };
  return (
    <div className="modal-bg" onMouseDown={onClose}>
      <div className="modal palette" onMouseDown={(e) => e.stopPropagation()}>
        <input autoFocus placeholder="Type a command or symbol…" value={q} onChange={(e) => { setQ(e.target.value); setSel(0); }}
          onKeyDown={(e) => { if (e.key === "ArrowDown") { e.preventDefault(); setSel((s) => Math.min(s + 1, items.length - 1)); } if (e.key === "ArrowUp") { e.preventDefault(); setSel((s) => Math.max(0, s - 1)); } if (e.key === "Enter") run(sel); }} />
        <div className="list">{items.map((it, i) => <div key={it.label} className={`item ${i === sel ? "sel" : ""}`} onMouseEnter={() => setSel(i)} onClick={() => run(i)}><span className="grow">{it.label}</span><span className="tiny faint upper">{it.hint}</span></div>)}{!items.length && <div className="empty">No matches</div>}</div>
      </div>
    </div>
  );
}
