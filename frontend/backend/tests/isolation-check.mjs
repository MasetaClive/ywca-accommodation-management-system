// Minimal isolation check for the YWCA Accommodation System test harness.
//
// Verifies, without ever touching the live database, that:
//   1. The isolation guard rejects missing/unsafe ACCOMMO_DB_PATH values
//      (no fallback to the live database is possible).
//   2. A server started with an isolated ACCOMMO_DB_PATH creates and seeds its
//      database inside a private temp directory and serves login + dashboard.
//   3. The live database file (backend/data/accommodation.db, incl. -wal/-shm)
//      is byte-identical before and after (sha256 + size + mtime).
//
// Usage: node tests/isolation-check.mjs   (or: npm run test:isolation)
// This file does NOT match node --test's *.test.mjs pattern, so it never runs
// as part of the regular suites.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "./helpers/graceful-spawn.mjs";
import {
  BACKEND_DIR,
  LIVE_DB_PATH,
  LIVE_DATA_DIR,
  createIsolatedDbEnv,
  resolveIsolatedDbPath,
  fingerprintLiveDb,
  assertLiveDbUnchanged,
  cleanupIsolatedDb,
} from "./helpers/db-isolation.mjs";

const PORT = 4104;
// Same seed credentials the suites use (defaults come from the server's seed).
const ADMIN_EMAIL = process.env.ACCOMMO_TEST_ADMIN_EMAIL ?? "manager@accommo.local";
const ADMIN_PASSWORD = process.env.ACCOMMO_TEST_ADMIN_PASSWORD ?? "ChangeMe123!";

async function main() {
  // ---- 1. Guard behaviour (no server, no files touched) --------------------
  assert.throws(
    () => resolveIsolatedDbPath({}),
    /ACCOMMO_DB_PATH is not set/
  );
  assert.throws(
    () => resolveIsolatedDbPath({ ACCOMMO_DB_PATH: LIVE_DB_PATH }),
    /LIVE database/
  );
  assert.throws(
    () => resolveIsolatedDbPath({ ACCOMMO_DB_PATH: path.join(LIVE_DATA_DIR, "temp-copy.db") }),
    /live data directory/
  );
  assert.throws(
    () => resolveIsolatedDbPath({ ACCOMMO_DB_PATH: path.join(BACKEND_DIR, "not-temp.db") }),
    /OS temp directory/
  );
  console.log("[1/4] guards: OK — missing/unsafe ACCOMMO_DB_PATH values rejected (no live fallback)");

  // ---- 2. Isolated server against a throwaway temp database ----------------
  const before = fingerprintLiveDb();
  const iso = createIsolatedDbEnv("isolation-check");
  const server = spawnIsolated(iso.dbPath);
  try {
    let healthy = false;
    for (let i = 0; i < 60; i++) {
      try {
        const r = await fetch(`http://localhost:${PORT}/api/health`);
        if (r.ok) { healthy = true; break; }
      } catch { /* not up yet */ }
      await new Promise((r) => setTimeout(r, 250));
    }
    assert.ok(healthy, "isolated server did not become healthy on port " + PORT);
    assert.ok(fs.existsSync(iso.dbPath), "server did not create the temp database at " + iso.dbPath);

    const login = await fetch(`http://localhost:${PORT}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
    });
    assert.equal(login.status, 200, "seeded login failed on isolated DB");
    const { token } = await login.json();

    const dash = await fetch(`http://localhost:${PORT}/api/dashboard`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(dash.status, 200, "dashboard failed on isolated DB");
    const dashBody = await dash.json();
    assert.ok(Array.isArray(dashBody.rooms) && dashBody.rooms.length > 0,
      "seeded rooms missing from isolated DB");
    console.log("[2/4] isolated server: OK — temp DB created+seeded at " + iso.dbPath);
    console.log("      (live DB was never the server's target; ACCOMMO_DB_PATH was enforced)");
  } finally {
    try { server.kill(); } catch { /* already dead */ }
    await new Promise((r) => setTimeout(r, 700));
  }

  // ---- 3. Live DB byte-identical before vs after ---------------------------
  assertLiveDbUnchanged(before);
  console.log("[3/4] live DB: OK — " + path.basename(LIVE_DB_PATH) +
    " + -wal/-shm unchanged (sha256, size, mtime identical)");

  // ---- 4. Cleanup: only the temp dir is removed ----------------------------
  await cleanupIsolatedDb(iso);
  assert.ok(!fs.existsSync(iso.tempDir), "temp dir should be gone after cleanup");
  console.log("[4/4] cleanup: OK — temp dir removed, nothing else touched");
  console.log("ISOLATION CHECK PASSED");
}

function spawnIsolated(dbPath) {
  return spawn("node", ["src/server.js"], {
    cwd: BACKEND_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      JWT_SECRET: "isolation-check-secret-000000000",
      ACCOMMO_DB_PATH: dbPath,
    },
    stdio: "pipe",
  });
}

main().catch((err) => {
  console.error("ISOLATION CHECK FAILED:", err?.message ?? err);
  process.exitCode = 1;
});
