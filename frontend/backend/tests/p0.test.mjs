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
const PORT = 4101;
const BASE = `http://localhost:${PORT}/api`;

// This suite runs against a private temporary database (ACCOMMO_DB_PATH), created
// before the server is spawned. The live database (backend/data/accommodation.db)
// is never deleted, restored, or otherwise touched. See helpers/db-isolation.mjs.
const iso = createIsolatedDbEnv("p0");
let liveSnapshotBefore = null;

let server, managerToken = "", matronToken = "", roomId = null, bookingA = null;

async function api(p, opts = {}, token = "") {
  opts = withRoomKey(iso.dbPath, p, opts);
  const r = await fetch(BASE + p, { ...opts,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) } });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}

before(async () => {
  assertIsolated(); // fail-safe: abort BEFORE starting the server if isolation is not in force
  liveSnapshotBefore = fingerprintLiveDb();
  server = spawn(process.execPath, ["src/server.js"], { cwd: BACKEND_DIR,
    env: { ...process.env, ACCOMMO_ENABLE_ROOM_KEYS_SCHEMA: "1", PORT: String(PORT), JWT_SECRET: "p0-test-secret-1234567890", ACCOMMO_DB_PATH: iso.dbPath }, stdio: "pipe" });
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
  const d = await api("/dashboard", {}, managerToken);
  roomId = d.body.rooms.find((r) => r.status === "vacant" && r.isClean)?.id;
  assert.ok(roomId);
});

after(async () => {
  try { server?.kill(); } catch {}
  await new Promise((r) => setTimeout(r, 500));
  assertLiveDbUnchanged(liveSnapshotBefore); // hard proof the live DB was untouched
  await cleanupIsolatedDb(iso); // deletes only this suite's temp directory
});

test("booking number + unpaid blocked", async () => {
  const r = await api("/bookings", { method: "POST", body: JSON.stringify({ roomId, guestName: "P0 Guest A", source: "manual", expectedNights: 1 }) }, managerToken);
  assert.equal(r.status, 201);
  assert.match(r.body.bookingNumber, /^BKG-\d{4}-\d{6}$/);
  bookingA = r.body.bookingId;
  await api("/payment-policy", { method: "PUT", body: JSON.stringify({ mode: "full" }) }, managerToken);
  const blocked = await api(`/bookings/${bookingA}/check-in`, { method: "POST" }, managerToken);
  assert.equal(blocked.status, 402);
});


test('payment retry reports actual status; intentional identical payments have separate keys',async()=>{
 const b=await api('/bookings',{method:'POST',body:JSON.stringify({roomId,guestName:'Synthetic Idempotency',source:'manual',checkInExpectedAt:'2035-01-01T10:00:00Z',checkOutExpectedAt:'2035-01-02T10:00:00Z'})},managerToken);assert.equal(b.status,201);
 const data={bookingId:b.body.bookingId,amount:12.5,method:'cash',idempotencyKey:'synthetic-focused-payment-a'};const send=body=>api('/payments',{method:'POST',body:JSON.stringify(body)},matronToken);const a=await send(data),retry=await send(data);assert.equal(a.status,201);assert.equal(retry.body.paymentId,a.body.paymentId);assert.equal(retry.body.status,'pending');
 assert.equal((await api('/payments/'+a.body.paymentId+'/verify',{method:'POST',body:JSON.stringify({status:'verified'})},matronToken)).status,403);assert.equal((await api('/payments/'+a.body.paymentId+'/verify',{method:'POST',body:JSON.stringify({status:'verified'})},managerToken)).status,200);const verified=await send(data);assert.equal(verified.body.paymentId,a.body.paymentId);assert.equal(verified.body.status,'verified');assert.equal(verified.body.duplicate,true);
 const second={...data,idempotencyKey:'synthetic-focused-payment-b'},c=await send(second);assert.equal(c.body.status,'pending');assert.notEqual(c.body.paymentId,a.body.paymentId);assert.equal((await send(second)).body.paymentId,c.body.paymentId);assert.equal((await api('/payments/'+c.body.paymentId+'/verify',{method:'POST',body:JSON.stringify({status:'rejected'})},managerToken)).status,200);assert.equal((await send(second)).body.status,'rejected');const rows=(await api('/dashboard',{},managerToken)).body.payments.filter(p=>p.bookingId===b.body.bookingId);assert.equal(rows.length,2);assert.deepEqual(rows.map(p=>p.amount),[12.5,12.5]);
});

test("unverified payment ignored; matron cannot verify; manager verifies then check-in", async () => {
  const d = await api("/dashboard", {}, managerToken);
  const need = d.body.bookings.find((x) => x.id === bookingA).requiredAmount;
  const p = await api("/payments", { method: "POST", body: JSON.stringify({ bookingId: bookingA, amount: need, method: "cash", idempotencyKey: "p0-a-1" }) }, matronToken);
  assert.equal(p.status, 201);
  assert.equal(p.body.status, "pending");
  assert.equal((await api(`/bookings/${bookingA}/check-in`, { method: "POST" }, managerToken)).status, 402);
  const pend = (await api("/dashboard", {}, managerToken)).body.payments.find((x) => x.bookingId === bookingA && x.status === "pending");
  assert.ok(pend);
  assert.equal((await api(`/payments/${pend.id}/verify`, { method: "POST", body: JSON.stringify({ status: "verified" }) }, matronToken)).status, 403);
  assert.equal((await api(`/payments/${pend.id}/verify`, { method: "POST", body: JSON.stringify({ status: "verified" }) }, managerToken)).status, 200);
  assert.equal((await api(`/bookings/${bookingA}/check-in`, { method: "POST" }, managerToken)).status, 200);
});

test("overlap rejected; duplicate payment idempotent", async () => {
  assert.equal((await api("/bookings", { method: "POST", body: JSON.stringify({ roomId, guestName: "Overlap Guy", source: "manual", expectedNights: 2 }) }, managerToken)).status, 409);
  const original=(await api("/dashboard",{},managerToken)).body.payments.find(p=>p.bookingId===bookingA);
  const dup = await api("/payments", { method: "POST", body: JSON.stringify({ bookingId: bookingA, amount: original.amount, method: "cash", idempotencyKey: "p0-a-1" }) }, matronToken);
  assert.equal(dup.status, 201);
  const d = await api("/dashboard", {}, managerToken);
  assert.equal(d.body.payments.filter((x) => x.bookingId === bookingA).length, 1);
});

test("deposit threshold enforced", async () => {
  const d0 = await api("/dashboard", {}, managerToken);
  const room2 = d0.body.rooms.find((r) => r.status === "vacant" && r.isClean && r.id !== roomId)?.id;
  assert.ok(room2);
  await api("/payment-policy", { method: "PUT", body: JSON.stringify({ mode: "deposit", deposit_percent: 50, deposit_fixed: 0 }) }, managerToken);
  const b = await api("/bookings", { method: "POST", body: JSON.stringify({ roomId: room2, guestName: "Deposit Guest", source: "manual", expectedNights: 1 }) }, managerToken);
  const req = (await api("/dashboard", {}, managerToken)).body.bookings.find((x) => x.id === b.body.bookingId).requiredAmount;
  const small = await api("/payments", { method: "POST", body: JSON.stringify({ bookingId: b.body.bookingId, amount: req - 10, method: "cash", idempotencyKey: "p0-dep-small" }) }, matronToken);
  await api(`/payments/${small.body.paymentId}/verify`, { method: "POST", body: JSON.stringify({ status: "verified" }) }, managerToken);
  assert.equal((await api(`/bookings/${b.body.bookingId}/check-in`, { method: "POST" }, managerToken)).status, 402);
  const top = await api("/payments", { method: "POST", body: JSON.stringify({ bookingId: b.body.bookingId, amount: 10, method: "cash", idempotencyKey: "p0-dep-top" }) }, matronToken);
  await api(`/payments/${top.body.paymentId}/verify`, { method: "POST", body: JSON.stringify({ status: "verified" }) }, managerToken);
  assert.equal((await api(`/bookings/${b.body.bookingId}/check-in`, { method: "POST" }, managerToken)).status, 200);
  await api("/payment-policy", { method: "PUT", body: JSON.stringify({ mode: "full" }) }, managerToken);
});

test("credit exception audited; matron blocked", async () => {
  const d0 = await api("/dashboard", {}, managerToken);
  const room3 = d0.body.rooms.find((r) => r.status === "vacant" && r.isClean)?.id;
  assert.ok(room3);
  const b = await api("/bookings", { method: "POST", body: JSON.stringify({ roomId: room3, guestName: "Credit Guest", source: "manual", expectedNights: 1 }) }, managerToken);
  assert.equal((await api("/payment-policy", { method: "PUT", body: JSON.stringify({ mode: "deposit" }) }, matronToken)).status, 403);
  assert.equal((await api(`/bookings/${b.body.bookingId}/credit-exception`, { method: "POST", body: JSON.stringify({ reason: "VIP approved" }) }, matronToken)).status, 403);
  assert.equal((await api(`/bookings/${b.body.bookingId}/credit-exception`, { method: "POST", body: JSON.stringify({ reason: "Manager approved VIP late payment promise" }) }, managerToken)).status, 201);
  assert.equal((await api(`/bookings/${b.body.bookingId}/check-in`, { method: "POST" }, managerToken)).status, 200);
  const logs = await api("/admin/audit-logs", {}, managerToken);
  assert.ok(logs.body.logs.some((l) => l.action === "credit-exception-approved" && Number(l.entityId) === Number(b.body.bookingId)));
});

test("dirty room blocked", async () => {
  await api(`/bookings/${bookingA}/check-out`, { method: "POST" }, managerToken);
  assert.equal((await api("/bookings", { method: "POST", body: JSON.stringify({ roomId, guestName: "Dirty Test", source: "manual", expectedNights: 1 }) }, managerToken)).status, 409);
});
