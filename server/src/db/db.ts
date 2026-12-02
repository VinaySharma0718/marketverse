import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "../config.js";

const here = path.dirname(fileURLToPath(import.meta.url));

export type DB = DatabaseSync;

export function openDb(file = config.dbPath): DB {
  if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  db.exec(fs.readFileSync(path.join(here, "schema.sql"), "utf8"));
  migrate(db);
  return db;
}

const depths = new WeakMap<DB, number>();
/** Run fn inside a transaction (savepoints when nested). Any throw rolls everything back. */
export function tx<T>(db: DB, fn: () => T): T {
  const depth = depths.get(db) ?? 0;
  const sp = `sp${depth}`;
  db.exec(depth === 0 ? "BEGIN IMMEDIATE" : `SAVEPOINT ${sp}`);
  depths.set(db, depth + 1);
  try {
    const r = fn();
    depths.set(db, depth);
    db.exec(depth === 0 ? "COMMIT" : `RELEASE ${sp}`);
    return r;
  } catch (e) {
    depths.set(db, depth);
    db.exec(depth === 0 ? "ROLLBACK" : `ROLLBACK TO ${sp}; RELEASE ${sp}`);
    throw e;
  }
}

export const all = <T = any>(db: DB, sql: string, ...p: any[]) => db.prepare(sql).all(...p) as T[];
export const get = <T = any>(db: DB, sql: string, ...p: any[]) => db.prepare(sql).get(...p) as T | undefined;
export const run = (db: DB, sql: string, ...p: any[]) => db.prepare(sql).run(...p);

/** Additive column migrations for databases created by earlier versions. */
function migrate(db: DB) {
  const cols = (t: string) => (db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name);
  if (!cols("users").includes("email_verified_at")) db.exec("ALTER TABLE users ADD COLUMN email_verified_at TEXT");
  // Multi-asset: allow 'option' in securities.asset_type. SQLite can't ALTER a CHECK constraint, so the
  // table is rebuilt (the documented 12-step procedure, simplified: no triggers/views depend on it).
  const sec = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'securities'").get() as { sql: string } | undefined;
  if (sec && !sec.sql.includes("'option'")) {
    const fk = (db.prepare("PRAGMA foreign_keys").get() as { foreign_keys: number }).foreign_keys;
    db.exec("PRAGMA foreign_keys = OFF");
    db.exec(`BEGIN;
      CREATE TABLE securities_new (
        symbol TEXT PRIMARY KEY, name TEXT NOT NULL, exchange TEXT NOT NULL,
        asset_type TEXT NOT NULL CHECK (asset_type IN ('equity','etf','index','crypto','option')),
        sector TEXT, industry TEXT, country TEXT NOT NULL DEFAULT 'US', currency TEXT NOT NULL DEFAULT 'USD', tradable INTEGER NOT NULL DEFAULT 1);
      INSERT INTO securities_new(symbol,name,exchange,asset_type,sector,industry,country,currency,tradable)
        SELECT symbol,name,exchange,asset_type,sector,industry,country,currency,tradable FROM securities;
      DROP TABLE securities;
      ALTER TABLE securities_new RENAME TO securities;
      CREATE INDEX IF NOT EXISTS idx_securities_name ON securities(name);
      COMMIT;`);
    db.exec(`PRAGMA foreign_keys = ${fk ? "ON" : "OFF"}`);
  }
}
