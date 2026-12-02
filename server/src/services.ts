import { openDb, run, type DB } from "./db/db.js";
import { MarketService } from "./market/service.js";
import { TradingEngine } from "./engine/trading.js";
import { PortfolioService } from "./engine/portfolio.js";
import { BehaviorService } from "./analytics/behavior.js";
import { LearnService } from "./learn/service.js";
import { VirtualExchange } from "./virtual/exchange.js";
import { config } from "./config.js";
import { uid, nowIso } from "./lib/ids.js";
import { all } from "./db/db.js";

export interface Services {
  db: DB; market: MarketService; engine: TradingEngine; portfolio: PortfolioService; behavior: BehaviorService; learn: LearnService; vx: VirtualExchange;
  notify(userId: string, kind: string, title: string, body?: string): void;
}

export function createServices(dbPath?: string): Services {
  const db = openDb(dbPath);
  const market = new MarketService(db);
  const notify = (userId: string, kind: string, title: string, body?: string) => run(db, "INSERT INTO notifications(id,user_id,kind,title,body,created_at) VALUES (?,?,?,?,?,?)", uid(), userId, kind, title, body ?? null, nowIso());
  const engine = new TradingEngine(db, { quote: (s) => market.quote(s), liquidity: (s) => market.liquidity(s), session: () => market.session(), security: (s) => market.security(s), prepare: (s) => market.prepare(s) }, {
    fees: config.fees, slippage: config.slippage, maxParticipation: config.maxParticipation,
    onFill: (e) => {
      const u = all(db, "SELECT user_id FROM accounts WHERE id = ?", e.accountId)[0];
      if (u) notify(u.user_id, "fill", `${e.side === "buy" ? "Bought" : "Sold"} ${e.qty} ${e.symbol} @ ${e.price}`, e.status === "filled" ? "Order filled" : "Partial fill");
    },
  });
  const portfolio = new PortfolioService(db, market);
  const behavior = new BehaviorService(db, market, portfolio);
  const learn = new LearnService(db, portfolio);
  const vx = new VirtualExchange(db);
  return { db, market, engine, portfolio, behavior, learn, vx, notify };
}
