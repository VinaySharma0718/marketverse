import { useEffect, useRef, useState } from "react";
import { createChart, CrosshairMode, LineStyle, PriceScaleMode, type IChartApi, type ISeriesApi, type Time, type UTCTimestamp } from "lightweight-charts";
import { bollinger, ema, macd, rsi, sma } from "../lib/indicators";
import { px } from "../lib/format";

export interface Bar { time: number; open: number; high: number; low: number; close: number; volume: number }
export type ChartType = "candles" | "line" | "area";
export interface Indicators { sma20: boolean; sma50: boolean; ema20: boolean; bb: boolean; volume: boolean; rsi: boolean; macd: boolean }
export type Drawing = { type: "hline"; price: number } | { type: "trend"; a: { time: number; price: number }; b: { time: number; price: number } };

const C = { bg: "#0c1424", grid: "#16223a", text: "#8796b0", up: "#22c55e", down: "#ef4444", sma20: "#f59e0b", sma50: "#3b82f6", ema20: "#e879f9", bb: "#64748b", cmp: "#38bdf8", draw: "#facc15" };
const base = (h: number) => ({
  height: h, layout: { background: { color: C.bg }, textColor: C.text, fontFamily: "JetBrains Mono, monospace", fontSize: 11 },
  grid: { vertLines: { color: C.grid }, horzLines: { color: C.grid } },
  rightPriceScale: { borderColor: "#1b2840" }, timeScale: { borderColor: "#1b2840", timeVisible: true, secondsVisible: false },
  crosshair: { mode: CrosshairMode.Normal }, autoSize: true,
});
const toLine = (bars: Bar[], vals: (number | null)[]) => bars.map((b, i) => ({ time: b.time as UTCTimestamp, value: vals[i] })).filter((p): p is { time: UTCTimestamp; value: number } => p.value !== null && isFinite(p.value));

export function PriceChart({ bars, type, ind, height = 420, compare, drawings, onDraw, drawMode, currency = "USD" }: {
  currency?: string; bars: Bar[]; type: ChartType; ind: Indicators; height?: number; compare?: { symbol: string; bars: Bar[] } | null;
  drawings: Drawing[]; onDraw?: (d: Drawing) => void; drawMode?: "none" | "hline" | "trend";
}) {
  const mainRef = useRef<HTMLDivElement>(null); const rsiRef = useRef<HTMLDivElement>(null); const macdRef = useRef<HTMLDivElement>(null);
  const [legend, setLegend] = useState<string>("");
  const pending = useRef<{ time: number; price: number } | null>(null);
  const modeRef = useRef(drawMode); modeRef.current = drawMode;
  const cur = useRef(currency); cur.current = currency;
  const onDrawRef = useRef(onDraw); onDrawRef.current = onDraw;

  useEffect(() => {
    if (!mainRef.current || !bars.length) return;
    const charts: IChartApi[] = [];
    const chart = createChart(mainRef.current, base(height)); charts.push(chart);
    const closes = bars.map((b) => b.close);
    let main: ISeriesApi<"Candlestick"> | ISeriesApi<"Line"> | ISeriesApi<"Area">;
    if (type === "candles") { const s = chart.addCandlestickSeries({ upColor: C.up, downColor: C.down, borderVisible: false, wickUpColor: C.up, wickDownColor: C.down }); s.setData(bars.map((b) => ({ ...b, time: b.time as UTCTimestamp }))); main = s; }
    else if (type === "line") { const s = chart.addLineSeries({ color: "#e6e9ee", lineWidth: 2 }); s.setData(bars.map((b) => ({ time: b.time as UTCTimestamp, value: b.close }))); main = s; }
    else { const up = closes[closes.length - 1] >= closes[0]; const s = chart.addAreaSeries({ lineColor: up ? C.up : C.down, topColor: up ? "rgba(34,197,94,.25)" : "rgba(239,68,68,.25)", bottomColor: "rgba(0,0,0,0)", lineWidth: 2 }); s.setData(bars.map((b) => ({ time: b.time as UTCTimestamp, value: b.close }))); main = s; }

    if (ind.volume) {
      const v = chart.addHistogramSeries({ priceScaleId: "vol", priceFormat: { type: "volume" } });
      chart.priceScale("vol").applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
      v.setData(bars.map((b) => ({ time: b.time as UTCTimestamp, value: b.volume, color: b.close >= b.open ? "rgba(34,197,94,.35)" : "rgba(239,68,68,.35)" })));
    }
    const overlay = (vals: (number | null)[], color: string, style = LineStyle.Solid) => chart.addLineSeries({ color, lineWidth: 1, lineStyle: style, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false }).setData(toLine(bars, vals));
    if (ind.sma20) overlay(sma(closes, 20), C.sma20);
    if (ind.sma50) overlay(sma(closes, 50), C.sma50);
    if (ind.ema20) overlay(ema(closes, 20), C.ema20);
    if (ind.bb) { const b = bollinger(closes); overlay(b.upper, C.bb, LineStyle.Dashed); overlay(b.mid, C.bb, LineStyle.Dotted); overlay(b.lower, C.bb, LineStyle.Dashed); }
    if (compare?.bars.length) {
      chart.priceScale("right").applyOptions({ mode: PriceScaleMode.Percentage });
      const s = chart.addLineSeries({ color: C.cmp, lineWidth: 2, title: compare.symbol });
      const start = bars[0].time;
      s.setData(compare.bars.filter((b) => b.time >= start).map((b) => ({ time: b.time as UTCTimestamp, value: b.close })));
    }
    // Drawings
    for (const d of drawings) {
      if (d.type === "hline") main.createPriceLine({ price: d.price, color: C.draw, lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true, title: "" });
      else { const pts = [d.a, d.b].sort((x, y) => x.time - y.time); if (pts[0].time !== pts[1].time) chart.addLineSeries({ color: C.draw, lineWidth: 2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false }).setData(pts.map((p) => ({ time: p.time as UTCTimestamp, value: p.price }))); }
    }
    chart.subscribeClick((p) => {
      if (!p.point || p.time === undefined || !modeRef.current || modeRef.current === "none") return;
      const price = main.coordinateToPrice(p.point.y); if (price === null) return;
      const pt = { time: p.time as number, price: Number(price) };
      if (modeRef.current === "hline") onDrawRef.current?.({ type: "hline", price: pt.price });
      else if (!pending.current) pending.current = pt;
      else { onDrawRef.current?.({ type: "trend", a: pending.current, b: pt }); pending.current = null; }
    });
    chart.subscribeCrosshairMove((p) => {
      const d: any = p.seriesData.get(main as any);
      if (!d) { setLegend(""); return; }
      setLegend(d.open !== undefined ? `O ${px(d.open, cur.current)}  H ${px(d.high, cur.current)}  L ${px(d.low, cur.current)}  C ${px(d.close, cur.current)}` : px(d.value, cur.current));
    });

    const sub = (el: HTMLDivElement | null, build: (c: IChartApi) => void) => {
      if (!el) return;
      const c = createChart(el, { ...base(120), timeScale: { ...base(120).timeScale, visible: false } }); charts.push(c); build(c);
      chart.timeScale().subscribeVisibleLogicalRangeChange((r) => { if (r) c.timeScale().setVisibleLogicalRange(r); });
    };
    if (ind.rsi) sub(rsiRef.current, (c) => {
      const s = c.addLineSeries({ color: "#a78bfa", lineWidth: 1, priceLineVisible: false }); s.setData(toLine(bars, rsi(closes)));
      s.createPriceLine({ price: 70, color: "#475569", lineStyle: LineStyle.Dashed, lineWidth: 1, axisLabelVisible: false, title: "" }); s.createPriceLine({ price: 30, color: "#475569", lineStyle: LineStyle.Dashed, lineWidth: 1, axisLabelVisible: false, title: "" });
    });
    if (ind.macd) sub(macdRef.current, (c) => {
      const m = macd(closes);
      c.addHistogramSeries({ priceLineVisible: false }).setData(toLine(bars, m.hist).map((p) => ({ ...p, color: p.value >= 0 ? "rgba(34,197,94,.5)" : "rgba(239,68,68,.5)" })));
      c.addLineSeries({ color: "#3b82f6", lineWidth: 1, priceLineVisible: false }).setData(toLine(bars, m.line));
      c.addLineSeries({ color: "#f59e0b", lineWidth: 1, priceLineVisible: false }).setData(toLine(bars, m.signal));
    });
    chart.timeScale().fitContent();
    return () => charts.forEach((c) => c.remove());
  }, [bars, type, ind, height, compare, drawings]);

  return (
    <div style={{ position: "relative", cursor: drawMode && drawMode !== "none" ? "crosshair" : undefined }}>
      <div className="legend">{legend}{drawMode === "trend" && pending.current ? "  · click second point" : ""}</div>
      <div ref={mainRef} style={{ height }} />
      {ind.rsi && <><div className="tiny faint upper" style={{ padding: "4px 10px" }}>RSI (14)</div><div ref={rsiRef} style={{ height: 120 }} /></>}
      {ind.macd && <><div className="tiny faint upper" style={{ padding: "4px 10px" }}>MACD (12, 26, 9)</div><div ref={macdRef} style={{ height: 120 }} /></>}
    </div>
  );
}

/** Simple time-series chart for portfolio/benchmark lines. */
export function LineChart({ series, height = 260, percent }: { series: { name: string; color: string; data: { time: number; value: number }[] }[]; height?: number; percent?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!ref.current) return;
    const chart = createChart(ref.current, base(height));
    for (const s of series) {
      const dedup = new Map<number, number>(); s.data.forEach((p) => dedup.set(Math.floor(p.time), p.value));
      const pts = [...dedup.entries()].sort((a, b) => a[0] - b[0]).map(([time, value]) => ({ time: time as Time, value }));
      chart.addLineSeries({ color: s.color, lineWidth: 2, title: s.name, priceFormat: percent ? { type: "custom", formatter: (v: number) => `${v.toFixed(1)}` } : undefined }).setData(pts);
    }
    chart.timeScale().fitContent();
    return () => chart.remove();
  }, [series, height, percent]);
  return <div ref={ref} style={{ height }} />;
}
