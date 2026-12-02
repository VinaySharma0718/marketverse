import type { DB } from "../db/db.js";
import { all, get, run } from "../db/db.js";
import { D, cents } from "../lib/money.js";
import type { MarketService } from "../market/service.js";
import { notFound } from "../lib/errors.js";
import { classify } from "../market/instruments.js";

/** Read-side portfolio analytics. All valuation math is decimal and server-side. */
export class PortfolioService {
  constructor(private db: DB, private market: MarketService) {}

  async summary(accountId: string) {
    const acct = get(this.db, "SELECT * FROM accounts WHERE id = ?", accountId);
    if (!acct) throw notFound("Account not found");
    const rows = all(this.db, "SELECT p.*, s.name, s.sector, s.asset_type FROM positions p JOIN securities s ON s.symbol = p.symbol WHERE account_id = ? AND CAST(quantity AS REAL) > 0", accountId);
    const quotes = await this.market.quotes(rows.map((r) => r.symbol));
    let invested = D(0), mv = D(0), dayChange = D(0), unrealized = D(0);
    const positions = rows.map((r) => {
      const q = quotes[r.symbol];
      // Prices are in the instrument's currency per share; value in USD = qty × price × fx × multiplier.
      // avg_cost is already USD per unit (share, coin or contract).
      const factor = q ? D(q.fxToUsd ?? "1").mul(q.multiplier ?? 1) : D(1);
      const price = D(q?.price ?? r.avg_cost);
      const unitUsd = q ? price.mul(factor) : D(r.avg_cost);
      const qty = D(r.quantity);
      const value = cents(qty.mul(unitUsd));
      const costBasis = cents(qty.mul(r.avg_cost));
      const upnl = value.minus(costBasis);
      const opened = new Date(r.opened_at).getTime();
      const todayStart = new Date(); todayStart.setUTCHours(0, 0, 0, 0);
      // Day change: positions opened today are measured from cost, others from previous close.
      const base = opened >= todayStart.getTime() || !q ? D(r.avg_cost) : D(q.prevClose).mul(factor);
      const dchg = cents(qty.mul(unitUsd.minus(base)));
      invested = invested.plus(costBasis); mv = mv.plus(value); dayChange = dayChange.plus(dchg); unrealized = unrealized.plus(upnl);
      return {
        symbol: r.symbol, name: r.name, sector: r.sector ?? (r.asset_type === "etf" ? "ETF" : "Other"), assetType: r.asset_type,
        quantity: qty.toFixed(), reservedQty: r.reserved_qty, avgCost: D(r.avg_cost).toFixed(4), price: price.toFixed(4),
        marketValue: value.toFixed(2), costBasis: costBasis.toFixed(2), unrealizedPnl: upnl.toFixed(2),
        unrealizedPct: costBasis.gt(0) ? upnl.div(costBasis).mul(100).toFixed(2) : "0.00",
        dayChange: dchg.toFixed(2), dayChangePct: q?.changePct ?? "0", realizedPnl: r.realized_pnl, openedAt: r.opened_at,
        dataType: q?.dataType ?? "unavailable", source: q?.sourceLabel,
        currency: q?.currency ?? "USD", multiplier: q?.multiplier ?? 1, priceUsd: unitUsd.toFixed(4), assetClass: q?.assetClass ?? classify(r.symbol), // simulator quotes carry no class: derive it from the symbol option: q?.option,
      };
    });
    const equity = cents(D(acct.cash).plus(mv));
    positions.forEach((p: any) => { p.weight = equity.gt(0) ? D(p.marketValue).div(equity).mul(100).toFixed(2) : "0"; });
    const agg = (sql: string) => D(get(this.db, sql, accountId)?.v ?? 0);
    const realized = agg("SELECT COALESCE(SUM(CAST(realized_pnl AS REAL)),0) AS v FROM fills WHERE account_id = ?");
    const dividends = agg("SELECT COALESCE(SUM(CAST(amount AS REAL)),0) AS v FROM ledger_entries WHERE account_id = ? AND type = 'dividend'");
    const fees = agg("SELECT COALESCE(SUM(-CAST(amount AS REAL)),0) AS v FROM ledger_entries WHERE account_id = ? AND type = 'fee'");
    const totalReturn = equity.minus(acct.starting_cash);
    const sectors: Record<string, any> = {};
    for (const p of positions) { const k = p.sector; sectors[k] = cents(D(sectors[k] ?? 0).plus(p.marketValue)).toFixed(2); }
    const assetTypes: Record<string, string> = { cash: D(acct.cash).toFixed(2) };
    for (const p of positions) assetTypes[p.assetType] = cents(D(assetTypes[p.assetType] ?? 0).plus(p.marketValue)).toFixed(2);
    // Concentration is measured within the invested holdings (cash excluded), so 1/HHI ≤ number of positions.
    const heldValue = positions.reduce((a: number, p: any) => a + Math.abs(Number(p.marketValue)), 0);
    const weights = heldValue > 0 ? positions.map((p: any) => Math.abs(Number(p.marketValue)) / heldValue) : [];
    const hhi = weights.reduce((a, w) => a + w * w, 0);
    return {
      account: { id: acct.id, name: acct.name, kind: acct.kind, createdAt: acct.created_at },
      totals: {
        equity: equity.toFixed(2), cash: D(acct.cash).toFixed(2), reservedCash: D(acct.reserved_cash).toFixed(2),
        buyingPower: cents(D(acct.cash).minus(acct.reserved_cash)).toFixed(2), investedCapital: invested.toFixed(2), marketValue: mv.toFixed(2),
        startingCash: acct.starting_cash, totalReturn: totalReturn.toFixed(2), totalReturnPct: D(acct.starting_cash).gt(0) ? totalReturn.div(acct.starting_cash).mul(100).toFixed(2) : "0",
        dayChange: dayChange.toFixed(2), dayChangePct: equity.minus(dayChange).gt(0) ? dayChange.div(equity.minus(dayChange)).mul(100).toFixed(2) : "0",
        realizedPnl: cents(realized).toFixed(2), unrealizedPnl: unrealized.toFixed(2), dividendIncome: cents(dividends).toFixed(2), feesPaid: cents(fees).toFixed(2),
      },
      positions: positions.sort((a, b) => Number(b.marketValue) - Number(a.marketValue)),
      allocation: { sectors, assetTypes },
      risk: { positions: positions.length, concentrationHHI: hhi.toFixed(4), effectivePositions: hhi > 0 ? (1 / hhi).toFixed(1) : "0", largestWeightPct: positions[0] ? (positions[0] as any).weight : "0", cashPct: equity.gt(0) ? D(acct.cash).div(equity).mul(100).toFixed(2) : "100" },
    };
  }

  async snapshotAll() {
    const accts = all(this.db, "SELECT id FROM accounts");
    const ts = new Date(); ts.setUTCSeconds(0, 0);
    for (const a of accts) {
      const s = await this.summary(a.id);
      run(this.db, "INSERT OR REPLACE INTO equity_snapshots(account_id, ts, equity, cash) VALUES (?,?,?,?)", a.id, ts.toISOString(), s.totals.equity, s.totals.cash);
    }
  }

  history(accountId: string) {
    return all(this.db, "SELECT ts, equity, cash FROM equity_snapshots WHERE account_id = ? ORDER BY ts", accountId);
  }

  /** Portfolio vs benchmark, both normalised to 100 at the first snapshot. */
  async benchmark(accountId: string, symbol = this.market.benchmark()) {
    const hist = this.history(accountId);
    const h = await this.market.history(symbol, "1Y");
    if (!hist.length || !h) return { portfolio: [], benchmark: [], symbol, dataType: h?.dataType };
    const start = Date.parse(hist[0].ts) / 1000;
    const bars = h.bars.filter((b) => b.time >= start - 86400 * 3);
    const q = await this.market.quote(symbol);
    const series = bars.length ? bars : [];
    if (q) series.push({ time: Math.floor(Date.now() / 1000), open: 0, high: 0, low: 0, close: Number(q.price), volume: 0 });
    const b0 = series[0]?.close ?? 1; const p0 = Number(hist[0].equity);
    return {
      symbol, dataType: h.dataType, source: h.sourceLabel,
      portfolio: hist.map((r) => ({ time: Math.floor(Date.parse(r.ts) / 1000), value: (Number(r.equity) / p0) * 100 })),
      benchmark: series.map((b) => ({ time: b.time, value: (b.close / b0) * 100 })),
    };
  }

  /** Contribution of each position to total P&L (realized + unrealized). */
  async contributions(accountId: string) {
    const s = await this.summary(accountId);
    const realizedBySym = all(this.db, "SELECT symbol, SUM(CAST(realized_pnl AS REAL)) AS r FROM fills WHERE account_id = ? GROUP BY symbol", accountId);
    const map: Record<string, number> = {};
    for (const r of realizedBySym) map[r.symbol] = (map[r.symbol] ?? 0) + Number(r.r);
    for (const p of s.positions) map[p.symbol] = (map[p.symbol] ?? 0) + Number(p.unrealizedPnl);
    return Object.entries(map).map(([symbol, pnl]) => ({ symbol, pnl: pnl.toFixed(2) })).sort((a, b) => Number(b.pnl) - Number(a.pnl));
  }
}
