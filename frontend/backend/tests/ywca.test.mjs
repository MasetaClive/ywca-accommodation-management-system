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
const PORT = 4103;
const BASE = `http://localhost:${PORT}/api`;

// This suite runs against a private temporary database (ACCOMMO_DB_PATH), created
// before the server is spawned. The live database (backend/data/accommodation.db)
// is never deleted, restored, or otherwise touched. See helpers/db-isolation.mjs.
const iso = createIsolatedDbEnv("ywca");
let liveSnapshotBefore = null;
let server, managerToken = "", matronToken = "";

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
    env: { ...process.env, ACCOMMO_ENABLE_ROOM_KEYS_SCHEMA: "1", PORT: String(PORT), JWT_SECRET: "ywca-test-secret-1234567890", ACCOMMO_DB_PATH: iso.dbPath }, stdio: "pipe" });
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

test("member registration with new fields; existing records preserved", async () => {
  const before = await api("/clients", {}, managerToken);
  const n0 = before.body.clients.length;
  const c = await api("/clients", { method: "POST", body: JSON.stringify({
    first_name: "YWCA", surname: "Testmember", national_id: "63-9999999-Z-99",
    contact_number: "0771999999", nok_name: "Kin Test", nok_contact: "0771999998" }) }, matronToken);
  assert.equal(c.status, 201);
  const after = await api("/clients", {}, managerToken);
  assert.equal(after.body.clients.length, n0 + 1);
  const row = after.body.clients.find((x) => x.id === c.body.clientId);
  assert.equal(row.firstName, "YWCA"); assert.equal(row.nationalId, "63-9999999-Z-99");
  assert.equal(row.contactNumber, "0771999999"); assert.equal(row.nokName, "Kin Test");
  globalThis.__memberId = c.body.clientId;
});

test("guided availability + confirmation + partial payments accurate", async () => {
  const av = await api("/availability?nights=2", {}, matronToken);
  assert.equal(av.status, 200);
  assert.ok(av.body.rooms.length > 0);
  const room = av.body.rooms[0];
  const b = await api("/bookings", { method: "POST", body: JSON.stringify({ roomId: room.id, clientId: globalThis.__memberId, source: "manual", expectedNights: 2 }) }, matronToken);
  assert.equal(b.status, 201);
  const conf = await api(`/bookings/${b.body.bookingId}/confirmation`, {}, matronToken);
  assert.equal(conf.status, 200);
  assert.match(conf.body.bookingNumber, /^BKG-/);
  assert.equal(conf.body.paymentStatus, "pending-balance");
  const need = conf.body.required;
  const p1 = await api("/payments", { method: "POST", body: JSON.stringify({ bookingId: b.body.bookingId, amount: Math.floor(need / 2), method: "cash", idempotencyKey: "ywca-part-1" }) }, matronToken);
  await api(`/payments/${p1.body.paymentId}/verify`, { method: "POST", body: JSON.stringify({ status: "verified" }) }, managerToken);
  const conf2 = await api(`/bookings/${b.body.bookingId}/confirmation`, {}, matronToken);
  assert.equal(conf2.body.balance, Number((conf2.body.total - conf2.body.paid).toFixed(2)));
  globalThis.__bookingId = b.body.bookingId;
});

test("receipt unique + reprint creates nothing; pending never shown verified", async () => {
  const bid = globalThis.__bookingId;
  const p2 = await api("/payments", { method: "POST", body: JSON.stringify({ bookingId: bid, amount: 5, method: "cash", idempotencyKey: "ywca-pend-1" }) }, matronToken);
  // pending payment has no receipt yet
  assert.equal((await api(`/receipts/${p2.body.paymentId}`, {}, matronToken)).status, 404);
  const v = await api(`/payments/${p2.body.paymentId}/verify`, { method: "POST", body: JSON.stringify({ status: "verified" }) }, managerToken);
  assert.equal(v.status, 200);
  assert.match(v.body.receiptNumber, /^RCP-\d{4}-\d{6}$/);
  const r1 = await api(`/receipts/${v.body.receiptNumber}`, {}, matronToken);
  assert.equal(r1.status, 200);
  assert.equal(r1.body.receipt.paymentStatus, "verified");
  assert.ok(r1.body.receipt.bookingNumber);
  // reprint twice: same number, no new rows
  const before = (await api("/dashboard", {}, managerToken)).body.payments.length;
  await api(`/receipts/${v.body.receiptNumber}`, {}, matronToken);
  await api(`/receipts/${p2.body.paymentId}`, {}, matronToken);
  const after = (await api("/dashboard", {}, managerToken)).body.payments.length;
  assert.equal(before, after);
  globalThis.__receiptNo = v.body.receiptNumber;
  globalThis.__payId = p2.body.paymentId;
});

test("void retains history; matron cannot void; admin summary guarded", async () => {
  assert.equal((await api(`/payments/${globalThis.__payId}/void`, { method: "POST", body: JSON.stringify({ reason: "duplicate entry test" }) }, matronToken)).status, 403);
  assert.equal((await api(`/payments/${globalThis.__payId}/void`, { method: "POST", body: JSON.stringify({ reason: "duplicate entry test" }) }, managerToken)).status, 200);
  const r = await api(`/receipts/${globalThis.__receiptNo}`, {}, managerToken);
  assert.equal(r.status, 200);
  assert.equal(r.body.receipt.paymentStatus, "rejected");
  assert.ok(r.body.receipt.voidedAt);
  assert.equal((await api("/admin/summary", {}, matronToken)).status, 403);
  const s = await api("/admin/summary", {}, managerToken);
  assert.equal(s.status, 200);
  assert.ok(typeof s.body.incomeVerified === "number");
  assert.ok(Array.isArray(s.body.staff) && s.body.staff.length >= 2);
  assert.ok(Array.isArray(s.body.logins) && s.body.logins.length >= 2);
});

test("duplicate national_id warns but still registers", async () => {
  const res = await api("/clients", {
    method: "POST",
    body: JSON.stringify({
      first_name: "Dup", surname: "Tester", national_id: "63-9999999-Z-99",
      contact_number: "0772999999", nok_name: "Kin", nok_contact: "0771999997"
    })
  }, matronToken);
  assert.equal(res.status, 201);
  assert.ok(res.body.duplicateWarning);
  assert.equal(res.body.warningCode, undefined);
});

test("user disable/enable blocks and restores login", async () => {
  const users = await api("/admin/users", {}, managerToken);
  const target = users.body.users.find((u) => u.id !== 1 && u.email !== "manager@accommo.local");
  assert.ok(target);
  const disabled = await api(`/admin/users/${target.id}/disable`, { method: "PUT" }, managerToken);
  assert.equal(disabled.status, 200);
  const loginAttempt = await api("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: target.email, password: "ChangeMe123!" })
  });
  assert.equal(loginAttempt.status, 403);
  const enabled = await api(`/admin/users/${target.id}/enable`, { method: "PUT" }, managerToken);
  assert.equal(enabled.status, 200);
  const restored = await api("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: target.email, password: "ChangeMe123!" })
  });
  assert.equal(restored.status, 200);
});

test("financial report endpoints return aggregates", async () => {
  const end = new Date().toISOString().slice(0, 10);
  const start = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
  const fin = await api(`/admin/reports/financial?from=${start}&to=${end}&groupBy=month`, {}, managerToken);
  assert.equal(fin.status, 200);
  assert.ok(typeof fin.body.totalIncome === "number");
  assert.ok(typeof fin.body.incomeVerified === "number");
  const income = await api(`/admin/reports/income-by-period?from=${start}&to=${end}&groupBy=month`, {}, managerToken);
  assert.equal(income.status, 200);
  assert.ok(Array.isArray(income.body.incomeByPeriod));
  const methods = await api(`/admin/reports/payments-by-method?from=${start}&to=${end}`, {}, managerToken);
  assert.equal(methods.status, 200);
  assert.ok(Array.isArray(methods.body.paymentsByMethod));
  const balances = await api("/admin/reports/outstanding-balances", {}, managerToken);
  assert.equal(balances.status, 200);
  assert.ok(Array.isArray(balances.body.balances));
});

test("admin users list includes is_disabled flag", async () => {
  const res = await api("/admin/users", {}, managerToken);
  assert.equal(res.status, 200);
  assert.ok(Array.isArray(res.body.users));
  assert.ok("isDisabled" in res.body.users[0]);
});
