import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Services } from "../services.js";
import { get, run, tx } from "./db.js";
import { hashPassword } from "../auth.js";
import { uid, nowIso } from "../lib/ids.js";
import { config } from "../config.js";

/**
 * Demo seed for local development. Credentials below are TEST credentials for this local app only
 * (also listed in README). Change or remove them for any shared deployment.
 */
export const DEMO_USERS = [
  { email: "demo@marketverse.test", password: "demo-password", name: "Demo Student", role: "student" },
  { email: "teacher@marketverse.test", password: "teacher-password", name: "Demo Instructor", role: "teacher" },
];

const COMPANIES = [
  { name: "Nimbus Neural", ticker: "NIMB", industry: "Artificial Intelligence", logo: "🧠", hq: "San Francisco, CA", founders: "Ada Park, Leo Mensah", desc: "Builds efficient foundation models for enterprise automation.", val: 2.4e9, shares: 60e6, rev: 180e6, ni: -20e6, growth: 0.6 },
  { name: "Voltline Motors", ticker: "VOLT", industry: "Automotive", logo: "⚡", hq: "Austin, TX", founders: "Marta Ruiz", desc: "Electric pickup trucks and fleet charging.", val: 5.1e9, shares: 120e6, rev: 2.2e9, ni: 90e6, growth: 0.25 },
  { name: "Harborstone Bank", ticker: "HSB", industry: "Banking", logo: "🏦", hq: "Boston, MA", founders: "Founded 1921", desc: "Regional bank focused on small-business lending.", val: 3.2e9, shares: 80e6, rev: 900e6, ni: 260e6, growth: 0.04 },
  { name: "Helix Thera", ticker: "HLX", industry: "Biotech", logo: "🧬", hq: "Cambridge, MA", founders: "Dr. Priya Raman", desc: "Gene-editing therapies for rare diseases.", val: 1.6e9, shares: 45e6, rev: 40e6, ni: -110e6, growth: 0.4 },
  { name: "Solaris Grid", ticker: "SOLG", industry: "Clean Energy", logo: "☀️", hq: "Phoenix, AZ", founders: "Tom Okafor, Jin Wu", desc: "Utility-scale solar and battery storage developer.", val: 2.0e9, shares: 70e6, rev: 650e6, ni: 45e6, growth: 0.18 },
  { name: "Maple & Co. Foods", ticker: "MAPL", industry: "Consumer Goods", logo: "🍁", hq: "Toronto, ON", founders: "The Maple family", desc: "Packaged foods and beverages with strong brands.", val: 4.4e9, shares: 100e6, rev: 3.1e9, ni: 280e6, growth: 0.03 },
  { name: "Streamwave Media", ticker: "WAVE", industry: "Media", logo: "📺", hq: "Los Angeles, CA", founders: "Nia Brooks", desc: "Ad-supported streaming platform.", val: 1.9e9, shares: 90e6, rev: 1.1e9, ni: 30e6, growth: 0.12 },
  { name: "Quartz Retail Group", ticker: "QRTZ", industry: "Retail", logo: "🛍️", hq: "Chicago, IL", founders: "Sam Feld", desc: "Omnichannel home-goods retailer.", val: 1.2e9, shares: 55e6, rev: 2.6e9, ni: 60e6, growth: 0.05 },
];

/**
 * Base data every deployment needs (idempotent): a system account that owns the public fictional exchange.
 * The system user has no usable password and cannot sign in.
 */
export function seedBase(svc: Services) {
  const { db } = svc;
  let sys = get(db, "SELECT id FROM users WHERE email = 'system@marketverse.internal'")?.id;
  if (!sys) { sys = uid(); run(db, "INSERT INTO users(id,email,display_name,password_hash,role,settings,created_at) VALUES (?,?,?,?,?,?,?)", sys, "system@marketverse.internal", "MarketVerse", "disabled", "admin", "{}", nowIso()); }
  if (!get(db, "SELECT 1 FROM v_markets WHERE institution_id IS NULL")) {
    const m = svc.vx.createMarket("MarketVerse Global Exchange (fictional)");
    for (const c of COMPANIES) svc.vx.createCompany(m, sys, { name: c.name, ticker: c.ticker, industry: c.industry, logo: c.logo, headquarters: c.hq, founders: c.founders, description: c.desc, initialValuation: c.val, sharesOutstanding: c.shares, revenue: c.rev, netIncome: c.ni, growth: c.growth }, true);
    for (let i = 0; i < 40; i++) svc.vx.tick(); // warm up order books and initial trades
  }
}

export async function seed(svc: Services) {
  const { db } = svc;
  const ids: Record<string, string> = {};
  seedBase(svc);
  if (!config.seedDemo) return;
  tx(db, () => {
    for (const u of DEMO_USERS) {
      const existing = get(db, "SELECT id FROM users WHERE email = ?", u.email);
      if (existing) { ids[u.role] = existing.id; continue; }
      const id = uid(); ids[u.role] = id;
      run(db, "INSERT INTO users(id,email,display_name,password_hash,role,settings,created_at,email_verified_at) VALUES (?,?,?,?,?,?,?,?)", id, u.email, u.name, hashPassword(u.password), u.role, JSON.stringify({ startingCash: config.defaultStartingCash }), nowIso(), nowIso());
      svc.engine.createAccount(id, config.defaultStartingCash);
      run(db, "INSERT INTO watchlists(id,user_id,name,symbols,created_at) VALUES (?,?,?,?,?)", uid(), id, "Tech Leaders", JSON.stringify(["AAPL", "MSFT", "NVDA", "GOOGL", "AMZN", "META"]), nowIso());
      run(db, "INSERT INTO watchlists(id,user_id,name,symbols,created_at) VALUES (?,?,?,?,?)", uid(), id, "Dividends & Defensives", JSON.stringify(["KO", "PG", "JNJ", "XOM", "NEE", "VEA"]), nowIso());
    }
  });

  if (!get(db, "SELECT 1 FROM institutions")) {
    const inst = uid();
    run(db, "INSERT INTO institutions(id,name,kind,join_code,created_by,created_at) VALUES (?,?,?,?,?,?)", inst, "Demo University — FIN 101", "university", "FIN101", ids.teacher, nowIso());
    run(db, "INSERT INTO institution_members(institution_id,user_id,role,joined_at) VALUES (?,?,?,?)", inst, ids.teacher, "owner", nowIso());
    run(db, "INSERT INTO institution_members(institution_id,user_id,role,joined_at) VALUES (?,?,?,?)", inst, ids.student, "student", nowIso());
    const cm = svc.vx.createMarket("FIN 101 Classroom Exchange", { institutionId: inst, moderation: "manual" });
    for (const c of COMPANIES.slice(0, 4)) svc.vx.createCompany(cm, ids.teacher, { name: c.name, ticker: c.ticker, industry: c.industry, logo: c.logo, headquarters: c.hq, founders: c.founders, description: c.desc, initialValuation: c.val, sharesOutstanding: c.shares, revenue: c.rev, netIncome: c.ni, growth: c.growth }, true);
    const ends = new Date(Date.now() + 30 * 864e5).toISOString();
    run(db, "INSERT INTO competitions(id,name,description,institution_id,starting_cash,starts_at,ends_at,join_code,rules,created_by,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)", uid(), "FIN 101 Semester Challenge", "Best risk-aware portfolio wins. Max 25% per position recommended.", inst, "100000.00", nowIso(), ends, "FINCUP", JSON.stringify({ maxPositionPct: 25 }), ids.teacher, nowIso());
    run(db, "INSERT INTO competitions(id,name,description,institution_id,starting_cash,starts_at,ends_at,join_code,rules,created_by,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)", uid(), "Open Global Challenge", "Open to everyone. $50k virtual capital.", null, "50000.00", nowIso(), ends, "GLOBAL", "{}", ids.teacher, nowIso());
  }

  // A few executed demo trades so analytics have data to show on first launch (all via the real engine).
  const acct = get(db, "SELECT id FROM accounts WHERE user_id = ? AND kind = 'primary'", ids.student)?.id;
  if (acct && !get(db, "SELECT 1 FROM fills WHERE account_id = ?", acct)) {
    const orders: [string, "buy" | "sell", number][] = [["NVDA", "buy", 120], ["AAPL", "buy", 60], ["SPY", "buy", 25], ["TSLA", "buy", 40], ["JPM", "buy", 30], ["TSLA", "sell", 40], ["KO", "buy", 80]];
    for (const [i, [symbol, side, quantity]] of orders.entries()) {
      try { await svc.engine.placeOrder(acct, { symbol, side, type: "market", quantity }, `seed-${i}`); } catch (e) { console.warn("seed order", symbol, (e as Error).message); }
    }
    try { await svc.engine.placeOrder(acct, { symbol: "NVDA", side: "sell", type: "trailing_stop", quantity: 60, trailPercent: 12 }, "seed-trail"); } catch {}
  }
  console.log("Seeded demo data. Demo login: demo@marketverse.test / demo-password (teacher: teacher@marketverse.test / teacher-password)");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const { createServices } = await import("../services.js");
  await seed(createServices());
}

/** Ensure there's one open strategy tournament on a frozen SPY dataset (owned by the system user). */
export async function ensureDefaultTournament(svc: Services) {
  const { db } = svc;
  if (get(db, "SELECT 1 FROM quant_tournaments LIMIT 1")) return;
  const sys = get(db, "SELECT id FROM users WHERE email = 'system@marketverse.internal'")?.id;
  if (!sys) return;
  const hist = await svc.market.history("SPY", "2Y");
  if (!hist || hist.bars.length < 60) return;
  run(db, "INSERT INTO quant_tournaments(id,name,symbol,range,capital,commission_per_share,min_commission,slippage_bps,bars,data_source,created_by,created_at,ends_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
    uid(), "Open Strategy Tournament — SPY, 2 years", "SPY", "2Y", "100000", "0.005", "1", "5", JSON.stringify(hist.bars), `${hist.sourceLabel} (${hist.dataType})`, sys, nowIso(), new Date(Date.now() + 365 * 864e5).toISOString());
}
