import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createClient } from "@libsql/client";
import { openDb, run, get } from "../src/db/db.js";
import { RemoteSnapshots } from "../src/db/persist.js";

test("database snapshots round-trip through a libSQL (Turso-compatible) store", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mv-persist-"));
  const remoteUrl = "file:" + path.join(dir, "remote.db").replace(/\\/g, "/");
  const livePath = path.join(dir, "live.db");
  const remote = new RemoteSnapshots(createClient({ url: remoteUrl }));

  // Nothing to restore on first boot.
  assert.equal(await remote.restore(path.join(dir, "fresh.db")), false);

  const db = openDb(livePath);
  run(db, "INSERT INTO users(id,email,display_name,password_hash,created_at) VALUES ('u1','a@b.c','Alice','x','now')");
  assert.equal(await remote.save(db, livePath), "saved");
  assert.equal(await remote.save(db, livePath), "unchanged", "identical data is not re-uploaded");

  run(db, "INSERT INTO users(id,email,display_name,password_hash,created_at) VALUES ('u2','b@b.c','Bob','x','now')");
  assert.equal(await remote.save(db, livePath), "saved");
  db.close();
  remote.close();

  // A brand-new server (empty disk) restores the latest snapshot.
  const restoredPath = path.join(dir, "restored.db");
  const remote2 = new RemoteSnapshots(createClient({ url: remoteUrl }));
  assert.equal(await remote2.restore(restoredPath), true);
  const db2 = openDb(restoredPath);
  assert.equal(get(db2, "SELECT COUNT(*) AS n FROM users").n, 2);
  assert.equal(get(db2, "SELECT display_name FROM users WHERE id = 'u2'").display_name, "Bob");
  db2.close();

  // Only the two newest snapshots are kept.
  const c = createClient({ url: remoteUrl });
  assert.equal(Number((await c.execute("SELECT COUNT(*) AS n FROM mv_snapshot_meta")).rows[0].n), 2);
  c.close(); remote2.close();
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* Windows may hold the file briefly; temp dir is cleaned by the OS */ }
});

test("deploy overlap: a server whose copy is stale refuses to overwrite a newer snapshot; the shutdown save always lands", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mv-overlap-"));
  const url = "file:" + path.join(dir, "remote.db").replace(/\\/g, "/");
  const oldPath = path.join(dir, "old.db"), newPath = path.join(dir, "new.db");
  // Old instance is running and has saved once.
  const oldR = new RemoteSnapshots(createClient({ url }));
  const oldDb = openDb(oldPath);
  run(oldDb, "INSERT INTO users(id,email,display_name,password_hash,created_at) VALUES ('u1','a@b.c','Alice','x','now')");
  assert.equal(await oldR.save(oldDb, oldPath), "saved");
  // Deploy: the new instance boots from that snapshot…
  const newR = new RemoteSnapshots(createClient({ url }));
  assert.equal(await newR.restore(newPath), true);
  const newDb = openDb(newPath);
  // …while the old instance takes one more trade and saves it on SIGTERM (forced).
  run(oldDb, "INSERT INTO users(id,email,display_name,password_hash,created_at) VALUES ('u2','b@b.c','Bob','x','now')");
  assert.equal(await oldR.save(oldDb, oldPath, { force: true }), "saved");
  // The new instance must not overwrite Bob with its stale copy.
  run(newDb, "INSERT INTO users(id,email,display_name,password_hash,created_at) VALUES ('u3','c@b.c','Cara','x','now')");
  assert.equal(await newR.save(newDb, newPath), "conflict");
  // After restarting it restores the newest snapshot, which has Bob, and can save normally again.
  newDb.close();
  const again = new RemoteSnapshots(createClient({ url }));
  const p2 = path.join(dir, "new2.db");
  assert.equal(await again.restore(p2), true);
  const db2 = openDb(p2);
  assert.equal(get(db2, "SELECT COUNT(*) AS n FROM users WHERE id = 'u2'").n, 1);
  run(db2, "INSERT INTO users(id,email,display_name,password_hash,created_at) VALUES ('u4','d@b.c','Dan','x','now')");
  assert.equal(await again.save(db2, p2), "saved");
  db2.close(); oldDb.close(); oldR.close(); newR.close(); again.close();
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* Windows file locks */ }
});
