// Test-only database isolation guard for the YWCA Accommodation System backend.
//
// Rules enforced here (there is intentionally NO fallback to the live database):
//   1. Every test suite must call createIsolatedDbEnv() which creates a private
//      temporary directory (under the OS temp dir) and sets ACCOMMO_DB_PATH to a
//      database file inside it, BEFORE any server process is spawned.
//   2. resolveIsolatedDbPath()/assertIsolated() throw if ACCOMMO_DB_PATH is
//      missing, empty, points at the live database, points anywhere inside
//      backend/data, or points outside the OS temp dir.
//   3. The live database (backend/data/accommodation.db) is only ever READ for
//      fingerprinting (size + sha256 + mtime) to prove tests never touched it.
//      No SQLite connection is opened to it and no copy is ever written.
//   4. cleanupIsolatedDb() refuses to delete anything that is not a temp dir
//      created by this module.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const BACKEND_DIR = path.resolve(__dirname, "..", "..");
export const LIVE_DATA_DIR = path.join(BACKEND_DIR, "data");
export const LIVE_DB_PATH = path.join(LIVE_DATA_DIR, "accommodation.db");

const isWindows = process.platform === "win32";

function norm(p) {
  const resolved = path.resolve(String(p));
  return isWindows ? resolved.toLowerCase() : resolved;
}

function isInside(child, parent) {
  const c = norm(child);
  const p = norm(parent);
  return c === p || c.startsWith(p + path.sep);
}

// Throws on any unsafe/missing isolation state. Returns the resolved temp DB path.
export function resolveIsolatedDbPath(env = process.env) {
  const raw = env.ACCOMMO_DB_PATH;
  if (!raw || !String(raw).trim()) {
    throw new Error(
      "TEST ISOLATION ABORT: ACCOMMO_DB_PATH is not set. " +
      "Refusing to run because the server would fall back to the LIVE database."
    );
  }
  const resolved = path.resolve(String(raw).trim());
  if (norm(resolved) === norm(LIVE_DB_PATH)) {
    throw new Error(
      `TEST ISOLATION ABORT: ACCOMMO_DB_PATH points at the LIVE database (${LIVE_DB_PATH}).`
    );
  }
  if (isInside(resolved, LIVE_DATA_DIR)) {
    throw new Error(
      `TEST ISOLATION ABORT: ACCOMMO_DB_PATH is inside the live data directory (${LIVE_DATA_DIR}).`
    );
  }
  if (!isInside(resolved, os.tmpdir())) {
    throw new Error(
      `TEST ISOLATION ABORT: ACCOMMO_DB_PATH is outside the OS temp directory (${os.tmpdir()}).`
    );
  }
  return resolved;
}

// Creates a fresh temp dir + DB path for one suite, and exports it both via the
// return value and via process.env.ACCOMMO_DB_PATH (set before any spawn/import).
export function createIsolatedDbEnv(suiteName) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), `accommo-test-${suiteName}-`));
  const candidate = path.join(tempDir, "test.db");
  const dbPath = resolveIsolatedDbPath({ ...process.env, ACCOMMO_DB_PATH: candidate });
  process.env.ACCOMMO_DB_PATH = dbPath; // must exist before any db.js import / server spawn
  return { dbPath, tempDir };
}

// Call immediately before spawning the server. Throws if isolation is not in force.
export function assertIsolated(env = process.env) {
  return resolveIsolatedDbPath(env);
}

function snapshotFile(file) {
  if (!fs.existsSync(file)) {
    return { file, exists: false, size: 0, mtimeMs: 0, sha256: null };
  }
  const st = fs.statSync(file);
  const sha256 = crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  return { file, exists: true, size: st.size, mtimeMs: st.mtimeMs, sha256 };
}

// Read-only fingerprint of the live DB file and its WAL/SHM sidecars.
// This never opens the database with SQLite and never writes anything.
export function fingerprintLiveDb() {
  return {
    db: snapshotFile(LIVE_DB_PATH),
    wal: snapshotFile(LIVE_DB_PATH + "-wal"),
    shm: snapshotFile(LIVE_DB_PATH + "-shm"),
  };
}

// Compares a before-snapshot with a fresh one; throws loudly if anything changed.
export function assertLiveDbUnchanged(before) {
  if (!before || !before.db) {
    throw new Error("Live DB fingerprint missing: before-snapshot was not taken.");
  }
  const after = fingerprintLiveDb();
  for (const key of ["db", "wal", "shm"]) {
    const b = before[key];
    const a = after[key];
    if (b.exists !== a.exists || b.size !== a.size || b.sha256 !== a.sha256 || b.mtimeMs !== a.mtimeMs) {
      throw new Error(
        "LIVE DATABASE SAFETY VIOLATION: " + path.basename(b.file) +
        " changed during the test run. Before: " +
        JSON.stringify({ exists: b.exists, size: b.size, mtimeMs: b.mtimeMs, sha256: b.sha256 }) +
        " After: " + JSON.stringify({ exists: a.exists, size: a.size, mtimeMs: a.mtimeMs, sha256: a.sha256 })
      );
    }
  }
  return after;
}

// Deletes ONLY a temp directory created by createIsolatedDbEnv (with retries,
// since Windows may briefly lock SQLite files after the server is killed).
export async function cleanupIsolatedDb({ tempDir }) {
  const name = path.basename(String(tempDir ?? ""));
  if (!tempDir || !name.startsWith("accommo-test-") || !isInside(tempDir, os.tmpdir())) {
    throw new Error(`TEST CLEANUP ABORT: refusing to delete a non-temporary path: ${tempDir}`);
  }
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
      if (!fs.existsSync(tempDir)) return;
    } catch { /* Windows lock retry */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`TEST CLEANUP FAILED: could not remove temporary directory ${tempDir}`);
}
