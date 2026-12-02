import fs from "node:fs";
import path from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { createClient, type Client } from "@libsql/client";
import type { DB } from "./db.js";

/**
 * Durable storage for hosts without a persistent disk (e.g. Render's free plan).
 *
 * The app keeps using a fast local SQLite file. A consistent copy (VACUUM INTO) is gzipped and
 * stored as chunks in a free Turso (libSQL) database every few minutes and on shutdown, and is
 * restored on boot. Worst case after a hard crash, the last few minutes of activity are lost.
 */
const CHUNK = 400 * 1024;

export class RemoteSnapshots {
  private lastHash = "";
  private busy = false;
  /** Id of the snapshot this server last restored or wrote. A newer id in Turso means another server wrote it. */
  private lastId: number | null = null;
  constructor(private client: Client) {}

  static fromEnv(url?: string, authToken?: string) {
    return url ? new RemoteSnapshots(createClient({ url, authToken })) : null;
  }

  private async ensureSchema() {
    await this.client.batch([
      "CREATE TABLE IF NOT EXISTS mv_snapshot_meta (id INTEGER PRIMARY KEY, chunks INTEGER NOT NULL, bytes INTEGER NOT NULL, sha256 TEXT NOT NULL, created_at TEXT NOT NULL)",
      "CREATE TABLE IF NOT EXISTS mv_snapshot_chunks (snapshot_id INTEGER NOT NULL, idx INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (snapshot_id, idx))",
    ], "write");
  }

  /** Download the latest complete snapshot into `dbPath`. Returns false when none exists. */
  async restore(dbPath: string): Promise<boolean> {
    await this.ensureSchema();
    const meta = (await this.client.execute("SELECT * FROM mv_snapshot_meta ORDER BY id DESC LIMIT 1")).rows[0];
    if (!meta) return false;
    const rows = (await this.client.execute({ sql: "SELECT idx, data FROM mv_snapshot_chunks WHERE snapshot_id = ? ORDER BY idx", args: [meta.id] })).rows;
    if (rows.length !== Number(meta.chunks)) throw new Error(`snapshot ${meta.id} is incomplete (${rows.length}/${meta.chunks} chunks)`);
    const gz = Buffer.concat(rows.map((r) => Buffer.from(r.data as ArrayBuffer)));
    const raw = gunzipSync(gz);
    const sha = createHash("sha256").update(raw).digest("hex");
    if (sha !== meta.sha256) throw new Error(`snapshot ${meta.id} failed its checksum`);
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    for (const ext of ["", "-wal", "-shm"]) fs.rmSync(dbPath + ext, { force: true });
    fs.writeFileSync(dbPath, raw);
    this.lastHash = sha;
    this.lastId = Number(meta.id);
    return true;
  }

  /**
   * Upload a consistent copy of the live database. Skips the upload if nothing changed.
   * Returns "conflict" (writing nothing) if another instance saved a newer snapshot since this one restored.
   * `force` skips that check; it is used for the shutdown save.
   */
  async save(db: DB, dbPath: string, opts: { force?: boolean } = {}): Promise<"saved" | "unchanged" | "busy" | "conflict"> {
    if (this.busy) {
      if (!opts.force) return "busy";
      for (let i = 0; i < 200 && this.busy; i++) await new Promise((r) => setTimeout(r, 100)); // shutdown: wait for the running save
    }
    this.busy = true;
    const tmp = `${dbPath}.snapshot`;
    try {
      if (!opts.force) {
        await this.ensureSchema();
        const latest = (await this.client.execute("SELECT MAX(id) AS id FROM mv_snapshot_meta")).rows[0]?.id;
        if (latest !== null && latest !== undefined && Number(latest) !== this.lastId) return "conflict";
      }
      fs.rmSync(tmp, { force: true });
      db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
      const raw = fs.readFileSync(tmp);
      const sha = createHash("sha256").update(raw).digest("hex");
      if (sha === this.lastHash) return "unchanged";
      const gz = gzipSync(raw, { level: 6 });
      await this.ensureSchema();
      const id = Date.now();
      const chunks: Buffer[] = [];
      for (let i = 0; i < gz.length; i += CHUNK) chunks.push(gz.subarray(i, i + CHUNK));
      // Chunks first, then the meta row that marks the snapshot complete, then drop older snapshots.
      for (let i = 0; i < chunks.length; i++) await this.client.execute({ sql: "INSERT INTO mv_snapshot_chunks(snapshot_id, idx, data) VALUES (?,?,?)", args: [id, i, chunks[i]] });
      await this.client.execute({ sql: "INSERT INTO mv_snapshot_meta(id, chunks, bytes, sha256, created_at) VALUES (?,?,?,?,?)", args: [id, chunks.length, raw.length, sha, new Date().toISOString()] });
      await this.client.batch([
        { sql: "DELETE FROM mv_snapshot_chunks WHERE snapshot_id NOT IN (SELECT id FROM mv_snapshot_meta ORDER BY id DESC LIMIT 2)", args: [] },
        { sql: "DELETE FROM mv_snapshot_meta WHERE id NOT IN (SELECT id FROM mv_snapshot_meta ORDER BY id DESC LIMIT 2)", args: [] },
      ], "write");
      this.lastHash = sha;
      this.lastId = id;
      return "saved";
    } finally {
      fs.rmSync(tmp, { force: true });
      this.busy = false;
    }
  }

  close() { this.client.close(); }
}
