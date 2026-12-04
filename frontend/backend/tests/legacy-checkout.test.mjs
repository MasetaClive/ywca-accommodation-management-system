import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {spawn,setClock} from './helpers/graceful-spawn.mjs';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { initializeRoomKeySchema, roomKeySchemaReady } from '../src/room-keys.js';
import { createIsolatedDbEnv, assertIsolated, fingerprintLiveDb, assertLiveDbUnchanged, cleanupIsolatedDb, BACKEND_DIR } from './helpers/db-isolation.mjs';

const iso = createIsolatedDbEnv('legacy-checkout'), snapshot = fingerprintLiveDb();
assertIsolated();
const { db, initializeDatabase, runInTransaction } = await import('../src/db.js');
const base = 'http://127.0.0.1:4123/api';
let server, manager, matron, beforeRecords, initialEligibility, newKey;
const records = () => Object.fromEntries(['clients', 'bookings', 'payments', 'receipts'].map(t => [t, db.prepare(`SELECT * FROM ${t} ORDER BY id`).all()]));
async function api(path, body, token = manager) {
  if(body!==undefined && /\/bookings\/\d+\/check-in$/.test(path)){const row=db.prepare('SELECT check_in_expected_at FROM bookings WHERE id=?').get(Number(path.split('/')[2]));if(row)await setClock(server,Date.parse(row.check_in_expected_at));}
  const r = await fetch(base + path, { method: body === undefined ? 'GET' : 'POST', headers: {
    'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}),
  }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}
async function start() {
  assertIsolated(); let output = '';
  server = spawn(process.execPath, ['src/server.js'], { cwd: BACKEND_DIR, env: {
    ...process.env, ACCOMMO_DB_PATH: iso.dbPath, ACCOMMO_ENABLE_ROOM_KEYS_SCHEMA: '1', PORT: '4123', JWT_SECRET: 'legacy-test-secret-1234567890',
  }, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.on('data', d => { output += d; }); server.stderr.on('data', d => { output += d; });
  for (let i = 0; i < 100; i++) {
    if (server.exitCode !== null) throw new Error(output);
    try { if ((await fetch(base + '/health')).ok) return; } catch {}
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error(output || 'Isolated server startup timed out');
}
async function stop() {
  if (server && server.exitCode === null) { const exited = once(server, 'exit'); server.kill(); await exited; }
}
before(async () => {
  initializeDatabase({ ADMIN_EMAIL: 'manager@accommo.local', ADMIN_PASSWORD: 'ChangeMe123!', MATRON_EMAIL: 'matron@accommo.local', MATRON_PASSWORD: 'ChangeMe123!' });
  const clientId = Number(db.prepare("INSERT INTO clients (name,first_name,surname,created_at) VALUES ('Legacy Fixture','Legacy','Fixture','2020-01-01T00:00:00Z')").run().lastInsertRowid);
  for (const [id, room, status, actual] of [[8, 1, 'expected', null], [9, 3, 'expected', null], [10, 2, 'checked-in', '2020-01-01T12:00:00.000Z'], [11, 4, 'checked-out', '2020-01-01T12:00:00.000Z']]) {
    db.prepare(`INSERT INTO bookings (id,room_id,client_id,guest_name,source,expected_nights,status,check_in_expected_at,checked_in_at,created_at,booking_number,total_amount,required_amount,policy_snapshot)
      VALUES (?,?,?,'Legacy Fixture','manual',1,?,'2020-01-01T12:00:00.000Z',?,'2020-01-01T00:00:00Z',?,50,50,'{"mode":"full"}')`)
      .run(id, room, clientId, status, actual, `BKG-2020-${String(id).padStart(6, '0')}`);
  }
  db.prepare("UPDATE rooms SET status='occupied',current_booking_id=10 WHERE id=2").run();
  const payment = db.prepare("INSERT INTO payments (booking_id,amount,method,paid_at,created_by_user_id,status,reference) VALUES (10,50,'cash','2020-01-01T12:00:00Z',1,'verified','Historical fixture')").run();
  db.prepare("INSERT INTO receipts (receipt_number,payment_id,booking_id,created_at,created_by_user_id) VALUES ('RCP-2020-000001',?,10,'2020-01-01T12:00:00Z',1)").run(Number(payment.lastInsertRowid));
  beforeRecords = records();
  await start();
  manager = (await api('/auth/login', { email: 'manager@accommo.local', password: 'ChangeMe123!' }, '')).body.token;
  matron = (await api('/auth/login', { email: 'matron@accommo.local', password: 'ChangeMe123!' }, '')).body.token;
  assert.ok(manager); assert.ok(matron);
});
after(async () => { await stop(); db.close(); assertLiveDbUnchanged(snapshot); await cleanupIsolatedDb(iso); });

test('activation snapshots only existing occupied stays without rewriting historical records', () => {
  assert.ok(roomKeySchemaReady(db)); assert.deepEqual(records(), beforeRecords);
  initialEligibility = db.prepare('SELECT * FROM room_key_legacy_checkouts').all();
  assert.equal(initialEligibility.length, 1); assert.equal(initialEligibility[0].booking_id, 10);
  assert.equal(initialEligibility[0].room_id, 2); assert.equal(initialEligibility[0].checked_in_at, beforeRecords.bookings.find(b => b.id === 10).checked_in_at);
  assert.ok(initialEligibility[0].captured_at); assert.equal(initialEligibility[0].consumed_at, null);
});
test('upgrading an already-existing barcode registry never grants retroactive eligibility', () => {
  const memory = new DatabaseSync(':memory:');
  try {
    memory.exec(`CREATE TABLE users(id INTEGER PRIMARY KEY);
      CREATE TABLE rooms(id INTEGER PRIMARY KEY,status TEXT,current_booking_id INTEGER);
      CREATE TABLE bookings(id INTEGER PRIMARY KEY,room_id INTEGER,status TEXT,checked_in_at TEXT);
      CREATE TABLE room_key_barcodes(id INTEGER PRIMARY KEY,room_id INTEGER,active INTEGER);
      INSERT INTO rooms VALUES(1,'occupied',1);
      INSERT INTO bookings VALUES(1,1,'checked-in','2020-01-01T12:00:00Z');`);
    initializeRoomKeySchema(memory);
    assert.equal(memory.prepare('SELECT count(*) AS n FROM room_key_legacy_checkouts').get().n, 0);
    assert.ok(roomKeySchemaReady(memory));
  } finally { memory.close(); }
});
test('inconsistent occupied stays block activation and roll back the complete schema and marker', () => {
  for (const [status, pointer, actual] of [['checked-in',1,null],['checked-in',null,'2020-01-01T12:00:00Z'],['expected',1,null]]) {
    const memory = new DatabaseSync(':memory:');
    try {
      memory.exec(`CREATE TABLE users(id INTEGER PRIMARY KEY);
        CREATE TABLE rooms(id INTEGER PRIMARY KEY,status TEXT,current_booking_id INTEGER);
        CREATE TABLE bookings(id INTEGER PRIMARY KEY,room_id INTEGER,status TEXT,checked_in_at TEXT);`);
      memory.prepare("INSERT INTO rooms VALUES(1,'occupied',?)").run(pointer);
      memory.prepare('INSERT INTO bookings VALUES(1,1,?,?)').run(status,actual);
      const before=memory.prepare('SELECT * FROM bookings').all();
      memory.exec('BEGIN IMMEDIATE');
      try { assert.throws(()=>initializeRoomKeySchema(memory),/Barcode activation blocked: inconsistent occupied stays/); }
      finally { memory.exec('ROLLBACK'); }
      assert.equal(memory.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name LIKE 'room_key_%'").get().n,0);
      assert.deepEqual(memory.prepare('SELECT * FROM bookings').all(),before);
    } finally { memory.close(); }
  }
});
test('eligibility reporting is authenticated and bound to booking, room, actual stay and occupancy', async () => {
  assert.equal((await api('/bookings/10/checkout-requirements', undefined, '')).status, 401);
  assert.equal((await api('/bookings/10/checkout-requirements', undefined, matron)).body.legacyCheckoutAllowed, true);
  assert.equal((await api('/bookings/8/checkout-requirements')).status, 409);
  assert.equal((await api('/bookings/999/checkout-requirements')).status, 404);
  const actual = initialEligibility[0].checked_in_at;
  db.prepare('UPDATE bookings SET checked_in_at=? WHERE id=10').run('2021-01-01T12:00:00Z');
  assert.equal((await api('/bookings/10/checkout-requirements')).body.legacyCheckoutAllowed, false);
  assert.equal((await api('/bookings/10/check-out', {})).status, 400);
  db.prepare('UPDATE bookings SET checked_in_at=? WHERE id=10').run(actual);
  db.prepare('UPDATE bookings SET room_id=1 WHERE id=10').run();
  assert.equal((await api('/bookings/10/checkout-requirements')).body.legacyCheckoutAllowed, false);
  db.prepare('UPDATE bookings SET room_id=2 WHERE id=10').run();
  db.prepare('UPDATE rooms SET current_booking_id=NULL WHERE id=2').run();
  assert.equal((await api('/bookings/10/check-out', {})).status, 409);
  db.prepare('UPDATE rooms SET current_booking_id=10 WHERE id=2').run();
});
test('unauthorized or wrong-key requests do not consume eligibility; no HTTP route can grant it', async () => {
  assert.equal((await api('/bookings/10/check-out', {}, '')).status, 401);
  assert.equal((await api('/bookings/10/check-out', { barcode: 'wrong' }, matron)).status, 409);
  assert.equal((await api('/bookings/9/checkout-requirements', { legacyCheckoutAllowed: true })).status, 404);
  assert.equal(db.prepare('SELECT consumed_at FROM room_key_legacy_checkouts WHERE booking_id=10').get().consumed_at, null);
});
test('normal post-activation check-in requires verified payment AND a scanned key despite forged flags/timestamps', async () => {
  const forge = { legacyCheckoutAllowed: true, legacy: true, bookingId: 10, checkedInAt: '1990-01-01T00:00:00Z' };
  newKey = (await api('/admin/room-key-barcodes/1', {})).body.barcode;
  assert.equal((await api('/bookings/8/check-in', { ...forge, barcode: newKey }, matron)).status, 402);
  const payment = await api('/payments', { bookingId: 8, amount: 50, method: 'cash', idempotencyKey: 'legacy-test-payment' });
  assert.equal(payment.status, 201);
  assert.equal((await api(`/payments/${payment.body.paymentId}/verify`, { status: 'verified' })).status, 200);
  assert.equal((await api('/bookings/8/check-in', forge, matron)).status, 400);
  assert.equal((await api('/bookings/8/check-in', { ...forge, barcode: newKey }, matron)).status, 200);
  assert.notEqual(db.prepare('SELECT checked_in_at FROM bookings WHERE id=8').get().checked_in_at, forge.checkedInAt);
  assert.equal((await api('/bookings/8/checkout-requirements', undefined, matron)).body.legacyCheckoutAllowed, false);
  assert.equal((await api('/bookings/8/check-out', forge, matron)).status, 400);
  assert.equal(db.prepare('SELECT count(*) AS n FROM room_key_legacy_checkouts').get().n, 1);
});
test('restart does not expand or change the snapshot to include newly checked-in guests', async () => {
  await stop(); await start();
  assert.deepEqual(db.prepare('SELECT * FROM room_key_legacy_checkouts').all(), initialEligibility);
  assert.equal((await api('/bookings/8/checkout-requirements')).body.legacyCheckoutAllowed, false);
  assert.equal((await api('/bookings/8/check-out', {})).status, 400);
});
test('manager cannot bypass a new stay barcode requirement with flags, timestamps or another room key', async () => {
  const forged={legacy:true,legacyCheckoutAllowed:true,bookingId:10,checkedInAt:initialEligibility[0].checked_in_at};
  assert.equal((await api('/bookings/8/check-out',forged,manager)).status,400);
  const other=(await api('/admin/room-key-barcodes/3',{})).body.barcode;
  assert.equal((await api('/bookings/8/check-out',{...forged,barcode:other},manager)).status,409);
  assert.equal(db.prepare('SELECT status FROM bookings WHERE id=8').get().status,'checked-in');
  assert.equal(db.prepare('SELECT count(*) AS n FROM room_key_legacy_checkouts WHERE booking_id=8').get().n,0);
});
test('failed checkout rolls back eligibility consumption, booking and room changes together', async () => {
  db.exec(`CREATE TRIGGER isolated_checkout_audit_failure BEFORE INSERT ON audit_logs
    WHEN NEW.action='check-out' AND NEW.entity_id=10 BEGIN SELECT RAISE(ABORT,'Isolated test failure'); END;`);
  try {
    assert.equal((await api('/bookings/10/check-out', {}, matron)).status, 500);
    assert.equal(db.prepare('SELECT consumed_at FROM room_key_legacy_checkouts WHERE booking_id=10').get().consumed_at, null);
    assert.equal(db.prepare('SELECT status FROM bookings WHERE id=10').get().status, 'checked-in');
    assert.equal(db.prepare('SELECT status FROM rooms WHERE id=2').get().status, 'occupied');
  } finally { db.exec('DROP TRIGGER isolated_checkout_audit_failure'); }
});
test('eligible legacy guest checks out once without barcode, with actor audit and cleaning preserved', async () => {
  const results = await Promise.all([0, 1, 2].map(() => api('/bookings/10/check-out', {}, matron)));
  assert.equal(results.filter(r => r.status === 200).length, 1);
  assert.ok(results.filter(r => r.status !== 200).every(r => [400, 409].includes(r.status)));
  const eligibility = db.prepare('SELECT * FROM room_key_legacy_checkouts WHERE booking_id=10').get();
  const actor = db.prepare("SELECT id FROM users WHERE role='matron'").get().id;
  assert.ok(eligibility.consumed_at); assert.equal(eligibility.consumed_by_user_id, actor);
  const room = db.prepare('SELECT status,is_clean,current_booking_id FROM rooms WHERE id=2').get();
  assert.equal(room.status, 'cleaning'); assert.equal(room.is_clean, 0); assert.equal(room.current_booking_id, null);
  const booking = db.prepare('SELECT status,checked_out_at FROM bookings WHERE id=10').get();
  assert.equal(booking.status, 'checked-out'); assert.equal(booking.checked_out_at, eligibility.consumed_at);
  const logs = db.prepare("SELECT * FROM audit_logs WHERE action='check-out' AND entity_id=10").all();
  assert.equal(logs.length, 1); assert.equal(logs[0].actor_user_id, actor); assert.equal(JSON.parse(logs[0].details).legacyCheckout, true);
  assert.deepEqual(db.prepare('SELECT * FROM payments WHERE booking_id=10').all(), beforeRecords.payments);
  assert.deepEqual(db.prepare('SELECT * FROM receipts WHERE booking_id=10').all(), beforeRecords.receipts);
  assert.deepEqual(db.prepare('SELECT * FROM clients ORDER BY id').all(), beforeRecords.clients);
});
test('consumed eligibility remains consumed across reinitialization; new barcode stays still require scanning', async () => {
  const consumed = db.prepare('SELECT * FROM room_key_legacy_checkouts').all();
  runInTransaction(() => initializeRoomKeySchema(db));
  assert.deepEqual(db.prepare('SELECT * FROM room_key_legacy_checkouts').all(), consumed);
  assert.equal((await api('/bookings/10/check-out', {})).status, 400);
  assert.equal((await api('/bookings/8/check-out', {})).status, 400);
  assert.equal((await api('/bookings/8/check-out', { barcode: newKey }, matron)).status, 200);
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
});
