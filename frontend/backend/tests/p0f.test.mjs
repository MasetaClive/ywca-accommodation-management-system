import { withRoomKey } from './helpers/room-key-fixtures.mjs';
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {spawn} from './helpers/graceful-spawn.mjs';
import { fileURLToPath } from "node:url";
import {
  createIsolatedDbEnv,
  assertIsolated,
  fingerprintLiveDb,
  assertLiveDbUnchanged,
  cleanupIsolatedDb,
} from "./helpers/db-isolation.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BACKEND_DIR = path.resolve(__dirname, "..");
const PORT = 4102;
const BASE = `http://localhost:${PORT}/api`;

// This suite runs against a private temporary database (ACCOMMO_DB_PATH), created
// before the server is spawned. The live database (backend/data/accommodation.db)
// is never deleted, restored, or otherwise touched. See helpers/db-isolation.mjs.
const iso = createIsolatedDbEnv("p0f");
let liveSnapshotBefore = null;
let server, managerToken = "", matronToken = "";

async function api(p, opts = {}, token = "") {
  opts = withRoomKey(iso.dbPath, p, opts);
  const r = await fetch(BASE + p, { ...opts,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) } });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}
async function vacantRoom() {
  const d = await api("/dashboard", {}, managerToken);
  return d.body.rooms.find((r) => r.status === "vacant" && r.isClean && !r.maintenance);
}
async function payVerifyCheckin(bid, key) {
  const req = (await api("/dashboard", {}, managerToken)).body.bookings.find((x) => x.id === bid).requiredAmount;
  const pay = await api("/payments", { method: "POST", body: JSON.stringify({ bookingId: bid, amount: req, method: "cash", idempotencyKey: key }) }, matronToken);
  await api(`/payments/${pay.body.paymentId}/verify`, { method: "POST", body: JSON.stringify({ status: "verified" }) }, managerToken);
}

before(async () => {
  assertIsolated(); // fail-safe: abort BEFORE starting the server if isolation is not in force
  liveSnapshotBefore = fingerprintLiveDb();
  server = spawn(process.execPath, ["src/server.js"], { cwd: BACKEND_DIR,
    env: { ...process.env, ACCOMMO_ENABLE_ROOM_KEYS_SCHEMA: "1", PORT: String(PORT), JWT_SECRET: "p0f-test-secret-1234567890", ACCOMMO_DB_PATH: iso.dbPath }, stdio: "pipe" });
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(`http://localhost:${PORT}/api/health`); if (r.ok) break; } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  // The server must have created its database in the temp dir — never in backend/data.
  assert.ok(fs.existsSync(iso.dbPath), "isolated temp database file was not created");
  const m = await api("/auth/login", { method: "POST", body: JSON.stringify({ email: "manager@accommo.local", password: "ChangeMe123!" }) });
  const t = await api("/auth/login", { method: "POST", body: JSON.stringify({ email: "matron@accommo.local", password: "ChangeMe123!" }) });
  assert.equal(m.status, 200); assert.equal(t.status, 200);
  managerToken = m.body.token; matronToken = t.body.token;
  await api("/payment-policy", { method: "PUT", body: JSON.stringify({ mode: "full" }) }, managerToken);
});
after(async () => {
  try { server?.kill(); } catch {}
  await new Promise((r) => setTimeout(r, 500));
  assertLiveDbUnchanged(liveSnapshotBefore); // hard proof the live DB was untouched
  await cleanupIsolatedDb(iso); // deletes only this suite's temp directory
});

test("maintenance room cannot be booked; occupied room cannot be double-assigned", async () => {
  const free = await vacantRoom(); assert.ok(free);
  const upd = await api(`/admin/rooms/${free.id}`, { method: "PUT", body: JSON.stringify({ number: free.number, bedType: free.bedType, status: "vacant", is_under_maintenance: 1, maintenance_note: "P0F test" }) }, managerToken);
  assert.equal(upd.status, 200);
  assert.equal((await api("/bookings", { method: "POST", body: JSON.stringify({ roomId: free.id, guestName: "Maint Guest", source: "manual", expectedNights: 1 }) }, managerToken)).status, 409);
  await api(`/admin/rooms/${free.id}`, { method: "PUT", body: JSON.stringify({ number: free.number, bedType: free.bedType, status: "vacant", is_under_maintenance: 0 }) }, managerToken);
  const b = await api("/bookings", { method: "POST", body: JSON.stringify({ roomId: free.id, guestName: "Occ Guest", source: "manual", expectedNights: 1 }) }, managerToken);
  assert.equal(b.status, 201);
  await payVerifyCheckin(b.body.bookingId, "p0f-occ-1");
  assert.equal((await api(`/bookings/${b.body.bookingId}/check-in`, { method: "POST" }, managerToken)).status, 200);
  assert.equal((await api("/bookings", { method: "POST", body: JSON.stringify({ roomId: free.id, guestName: "Occ Guest 2", source: "manual", expectedNights: 1 }) }, managerToken)).status, 409);
  await api(`/bookings/${b.body.bookingId}/check-out`, { method: "POST" }, managerToken);
  await api(`/rooms/${free.id}/mark-cleaned`, { method: "POST" }, managerToken);
  globalThis.__reuse = free.id;
});

test("checkout-day reuse allowed only when clean and available", async () => {
  const d = await api("/dashboard", {}, managerToken);
  const rid = d.body.rooms.find((r) => r.status === "vacant" && r.isClean && !r.maintenance)?.id;
  assert.ok(rid);
  const nb = await api("/bookings", { method: "POST", body: JSON.stringify({ roomId: rid, guestName: "Reuse Guest", source: "manual", expectedNights: 1 }) }, managerToken);
  assert.equal(nb.status, 201);
  await payVerifyCheckin(nb.body.bookingId, "p0f-reuse-1");
  assert.equal((await api(`/bookings/${nb.body.bookingId}/check-in`, { method: "POST" }, managerToken)).status, 200);
  assert.equal((await api("/bookings", { method: "POST", body: JSON.stringify({ roomId: rid, guestName: "Reuse Guest 2", source: "manual", expectedNights: 1 }) }, managerToken)).status, 409);
  await api(`/bookings/${nb.body.bookingId}/check-out`, { method: "POST" }, managerToken);
  assert.equal((await api("/bookings", { method: "POST", body: JSON.stringify({ roomId: rid, guestName: "Dirty Reuse", source: "manual", expectedNights: 1 }) }, managerToken)).status, 409);
  await api(`/rooms/${rid}/mark-cleaned`, { method: "POST" }, managerToken);
  const ok = await api("/bookings", { method: "POST", body: JSON.stringify({ roomId: rid, guestName: "Reuse Guest 3", source: "manual", expectedNights: 1 }) }, managerToken);
  assert.equal(ok.status, 201);
});

test("policy change does not alter existing snapshots", async () => {
  const free = await vacantRoom(); assert.ok(free);
  const b = await api("/bookings", { method: "POST", body: JSON.stringify({ roomId: free.id, guestName: "Snap Guest", source: "manual", expectedNights: 1 }) }, managerToken);
  const before = (await api("/dashboard", {}, managerToken)).body.bookings.find((x) => x.id === b.body.bookingId);
  await api("/payment-policy", { method: "PUT", body: JSON.stringify({ mode: "deposit", deposit_percent: 10, deposit_fixed: 0 }) }, managerToken);
  const after = (await api("/dashboard", {}, managerToken)).body.bookings.find((x) => x.id === b.body.bookingId);
  assert.equal(after.requiredAmount, before.requiredAmount);
  assert.equal(after.totalAmount, before.totalAmount);
  await api("/payment-policy", { method: "PUT", body: JSON.stringify({ mode: "full" }) }, managerToken);
});

test("legacy transfer: stored canonical, unknown rejected", async () => {
  const free = await vacantRoom(); assert.ok(free);
  const b = await api("/bookings", { method: "POST", body: JSON.stringify({ roomId: free.id, guestName: "Legacy Pay", source: "manual", expectedNights: 1 }) }, managerToken);
  const legacy = await api("/payments", { method: "POST", body: JSON.stringify({ bookingId: b.body.bookingId, amount: 5, method: "transfer", reference: "ISOLATED-TRANSFER", idempotencyKey: "p0f-leg-1" }) }, matronToken);
  assert.equal(legacy.status, 201);
  const stored = (await api("/dashboard", {}, managerToken)).body.payments.find((p) => p.id === legacy.body.paymentId);
  assert.equal(stored.method, "bank_transfer");
  assert.equal((await api("/payments", { method: "POST", body: JSON.stringify({ bookingId: b.body.bookingId, amount: 5, method: "crypto", idempotencyKey: "p0f-leg-2" }) }, matronToken)).status, 400);
});

test("concurrent check-ins: exactly one succeeds", async () => {
  const free = await vacantRoom(); assert.ok(free);
  const b1 = await api("/bookings", { method: "POST", body: JSON.stringify({ roomId: free.id, guestName: "Race One", source: "manual", expectedNights: 2 }) }, managerToken);
  assert.equal((await api("/bookings", { method: "POST", body: JSON.stringify({ roomId: free.id, guestName: "Race Two", source: "manual", expectedNights: 2 }) }, managerToken)).status, 409);
  await payVerifyCheckin(b1.body.bookingId, "p0f-race-1");
  const res = await Promise.all([0, 1, 2].map(() => api(`/bookings/${b1.body.bookingId}/check-in`, { method: "POST" }, managerToken)));
  assert.equal(res.filter((r) => r.status === 200).length, 1);
  assert.equal(res.filter((r) => r.status !== 200).length, 2);
  await api(`/bookings/${b1.body.bookingId}/check-out`, { method: "POST" }, managerToken);
  await api(`/rooms/${free.id}/mark-cleaned`, { method: "POST" }, managerToken);
});

test("concurrent duplicate payments: one row", async () => {
  const free = await vacantRoom(); assert.ok(free);
  const b = await api("/bookings", { method: "POST", body: JSON.stringify({ roomId: free.id, guestName: "Race Pay", source: "manual", expectedNights: 1 }) }, managerToken);
  const res = await Promise.all([0, 1, 2].map(() =>
    api("/payments", { method: "POST", body: JSON.stringify({ bookingId: b.body.bookingId, amount: 7, method: "cash", idempotencyKey: "p0f-racepay-1" }) }, matronToken)));
  assert.ok(res.every((r) => r.status === 201));
  const rows = (await api("/dashboard", {}, managerToken)).body.payments.filter((p) => p.bookingId === b.body.bookingId && p.amount === 7);
  assert.equal(rows.length, 1);
});
