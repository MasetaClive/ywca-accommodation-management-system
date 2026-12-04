import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from './helpers/graceful-spawn.mjs';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { initializeRoomKeySchema, validateRoomKey, generateRoomKeyBarcode } from '../src/room-keys.js';
import { createIsolatedDbEnv, assertIsolated, fingerprintLiveDb, assertLiveDbUnchanged, cleanupIsolatedDb, BACKEND_DIR } from './helpers/db-isolation.mjs';

const iso = createIsolatedDbEnv('room-keys'), snapshot = fingerprintLiveDb();
const base = 'http://127.0.0.1:4120/api';
let server, db, manager, matron, rooms, key, otherKey, bookingId;
async function api(path, body, token = manager) {
  const r = await fetch(base + path, { method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: r.status, body: await r.json() };
}
before(async () => {
  assertIsolated(); let output = '';
  server = spawn(process.execPath, ['src/server.js'], { cwd: BACKEND_DIR, env: {
    ...process.env, ACCOMMO_DB_PATH: iso.dbPath, ACCOMMO_ENABLE_ROOM_KEYS_SCHEMA: '1', PORT: '4120', JWT_SECRET: 'room-keys-isolated-secret-123456',
    ADMIN_EMAIL: 'manager@accommo.local', ADMIN_PASSWORD: 'ChangeMe123!', MATRON_EMAIL: 'matron@accommo.local', MATRON_PASSWORD: 'ChangeMe123!',
  }, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.on('data', d => { output += d; }); server.stderr.on('data', d => { output += d; });
  let ready = false;
  for (let i = 0; i < 100; i++) {
    if (server.exitCode !== null) throw new Error(output);
    try { if ((await fetch(base + '/health')).ok) { ready = true; break; } } catch {}
    await new Promise(r => setTimeout(r, 100));
  }
  assert.ok(ready, output);
  manager = (await api('/auth/login', { email: 'manager@accommo.local', password: 'ChangeMe123!' }, '')).body.token;
  matron = (await api('/auth/login', { email: 'matron@accommo.local', password: 'ChangeMe123!' }, '')).body.token;
  assert.ok(manager); assert.ok(matron);
  db = new DatabaseSync(iso.dbPath); db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000');
  rooms = (await api('/dashboard')).body.rooms.filter(r => r.status === 'vacant' && r.isClean);
  assert.ok(rooms.length >= 2);
});
after(async () => {
  db?.close();
  if (server && server.exitCode === null) { const exited = once(server, 'exit'); server.kill(); await exited; }
  assertLiveDbUnchanged(snapshot); await cleanupIsolatedDb(iso);
});

test('explicit schema activation; random credentials; schema initialization is additive and repeatable', () => {
  const memory = new DatabaseSync(':memory:');
  assert.throws(() => validateRoomKey(memory, 1, '1'), e => e.status === 503);
  assert.equal(memory.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name='room_key_barcodes'").get().n, 0);
  memory.close();
  const before = db.prepare('SELECT count(*) AS n FROM bookings').get().n;
  initializeRoomKeySchema(db); initializeRoomKeySchema(db);
  assert.equal(db.prepare('SELECT count(*) AS n FROM bookings').get().n, before);
  const values = new Set(Array.from({ length: 1000 }, generateRoomKeyBarcode));
  assert.equal(values.size, 1000); for (const value of values) assert.match(value, /^\d{40}$/);
});
test('only a manager can generate, view or revoke keys; one barcode cannot belong to two rooms', async () => {
  assert.equal((await api('/room-key-scanning', undefined, '')).status, 401);
  assert.deepEqual((await api('/room-key-scanning', undefined, matron)).body, { enabled: true, format: 'CODE128C' });
  assert.equal((await api('/admin/room-key-barcodes', undefined, '')).status, 401);
  assert.equal((await api('/admin/room-key-barcodes', undefined, matron)).status, 403);
  assert.equal((await api(`/admin/room-key-barcodes/${rooms[0].id}`, {}, matron)).status, 403);
  assert.equal((await api(`/admin/room-key-barcodes/${rooms[0].id}/revoke`, { reason: 'Lost key' }, matron)).status, 403);
  const created = await api(`/admin/room-key-barcodes/${rooms[0].id}`, {}); assert.equal(created.status, 200); key = created.body;
  otherKey = (await api(`/admin/room-key-barcodes/${rooms[1].id}`, {})).body;
  assert.notEqual(key.barcode, otherKey.barcode); assert.match(key.barcode, /^\d{40}$/);
  assert.throws(() => db.prepare('INSERT INTO room_key_barcodes (room_id,barcode,created_at,created_by_user_id) VALUES (?,?,?,?)')
    .run(rooms[1].id, key.barcode, key.assignedAt, 1), /UNIQUE/);
  assert.throws(() => db.prepare('INSERT INTO room_key_barcodes (room_id,barcode,created_at,created_by_user_id) VALUES (?,?,?,?)')
    .run(rooms[0].id, generateRoomKeyBarcode(), key.assignedAt, 1), /UNIQUE/);
  assert.equal((await api(`/admin/room-key-barcodes/${rooms[0].id}`, {})).status, 400);
});
test('correct key cannot bypass payment verification; rejected keys leave selected booking unchanged', async () => {
  const booking = await api('/bookings', { roomId: rooms[0].id, guestName: 'Isolated Key Guest', source: 'manual', expectedNights: 1 });
  assert.equal(booking.status, 201); bookingId = booking.body.bookingId;
  const total = db.prepare('SELECT required_amount FROM bookings WHERE id=?').get(bookingId).required_amount;
  const payment = await api('/payments', { bookingId, amount: total, method: 'cash', idempotencyKey: 'room-key-pending-payment' }, matron);
  assert.equal(payment.status, 201); assert.equal(payment.body.status, 'pending');
  assert.equal((await api(`/bookings/${bookingId}/check-in`, { barcode: key.barcode }, matron)).status, 402);
  assert.equal((await api(`/payments/${payment.body.paymentId}/verify`, { status: 'verified' }, matron)).status, 403);
  assert.equal((await api(`/payments/${payment.body.paymentId}/verify`, { status: 'verified' })).status, 200);
  for (const barcode of [otherKey.barcode, generateRoomKeyBarcode(), 'invalid']) {
    const rejected = await api(`/bookings/${bookingId}/check-in`, { barcode }, matron);
    assert.equal(rejected.status, 409); assert.match(rejected.body.message, /Wrong, unknown or inactive/);
  }
  assert.equal((await api(`/bookings/${bookingId}/check-in`, {}, matron)).status, 400);
  assert.equal(db.prepare('SELECT checked_in_at FROM bookings WHERE id=?').get(bookingId).checked_in_at, null);
  assert.equal(db.prepare('SELECT status FROM rooms WHERE id=?').get(rooms[1].id).status, 'vacant');
});
test('room readiness still applies; correct key checks in once and records staff/timestamp', async () => {
  db.prepare('UPDATE rooms SET is_clean=0 WHERE id=?').run(rooms[0].id);
  assert.equal((await api(`/bookings/${bookingId}/check-in`, { barcode: key.barcode }, matron)).status, 409);
  db.prepare('UPDATE rooms SET is_clean=1 WHERE id=?').run(rooms[0].id);
  const results = await Promise.all([0, 1, 2].map(() => api(`/bookings/${bookingId}/check-in`, { barcode: key.barcode }, matron)));
  assert.equal(results.filter(r => r.status === 200).length, 1);
  assert.ok(results.filter(r => r.status !== 200).every(r => [400, 409].includes(r.status)));
  const booking = db.prepare('SELECT status,checked_in_at FROM bookings WHERE id=?').get(bookingId);
  assert.equal(booking.status, 'checked-in'); assert.ok(Number.isFinite(Date.parse(booking.checked_in_at)));
  const logs = db.prepare("SELECT actor_user_id,details FROM audit_logs WHERE action='check-in' AND entity_id=?").all(bookingId);
  assert.equal(logs.length, 1); assert.equal(logs[0].actor_user_id, db.prepare("SELECT id FROM users WHERE role='matron'").get().id);
  assert.equal(JSON.parse(logs[0].details).roomKeyId, key.keyId);
});
test('lost key replacement revokes old barcode atomically and keeps an audit trail', async () => {
  const old = key;
  assert.equal((await api(`/admin/room-key-barcodes/${rooms[0].id}`, { reason: 'no' })).status, 400);
  assert.equal(db.prepare('SELECT active FROM room_key_barcodes WHERE id=?').get(old.keyId).active, 1);
  const replacement = await api(`/admin/room-key-barcodes/${rooms[0].id}`, { reason: 'Lost physical key replaced' });
  assert.equal(replacement.status, 200); key = replacement.body;
  const previous = db.prepare('SELECT * FROM room_key_barcodes WHERE id=?').get(old.keyId);
  assert.equal(previous.active, 0); assert.ok(previous.revoked_at); assert.ok(previous.revoked_by_user_id);
  assert.equal((await api(`/bookings/${bookingId}/check-out`, { barcode: old.barcode }, matron)).status, 409);
  const history = await api(`/admin/room-key-barcodes/${rooms[0].id}/history`);
  assert.equal(history.body.history.length, 2); assert.ok(history.body.history.every(k => !Object.hasOwn(k, 'barcode')));
  assert.equal(db.prepare("SELECT count(*) AS n FROM audit_logs WHERE action='room-key-replaced'").get().n, 1);
});
test('wrong, inactive, revoked and missing checkout keys cannot release a room', async () => {
  assert.equal((await api(`/bookings/${bookingId}/check-out`, { barcode: otherKey.barcode }, matron)).status, 409);
  assert.equal((await api(`/bookings/${bookingId}/check-out`, {}, matron)).status, 400);
  db.prepare('UPDATE room_key_barcodes SET active=0 WHERE id=?').run(key.keyId);
  assert.equal((await api(`/bookings/${bookingId}/check-out`, { barcode: key.barcode }, matron)).status, 409);
  assert.throws(()=>db.prepare('UPDATE room_key_barcodes SET active=1 WHERE id=?').run(key.keyId), /cannot be reactivated/);
  key=(await api(`/admin/room-key-barcodes/${rooms[0].id}`,{})).body;
  db.prepare('UPDATE room_key_barcodes SET revoked_at=? WHERE id=?').run(new Date().toISOString(),key.keyId);
  assert.equal((await api(`/bookings/${bookingId}/check-out`, { barcode: key.barcode }, matron)).status, 409);
  key=(await api(`/admin/room-key-barcodes/${rooms[0].id}`,{reason:'Replace invalid returned label'})).body;
  assert.equal(db.prepare('SELECT status FROM bookings WHERE id=?').get(bookingId).status, 'checked-in');
});
test('correct returned key checks out once, records staff/time and preserves cleaning requirement', async () => {
  const results = await Promise.all([0, 1, 2].map(() => api(`/bookings/${bookingId}/check-out`, { barcode: key.barcode }, matron)));
  assert.equal(results.filter(r => r.status === 200).length, 1);
  assert.ok(results.filter(r => r.status !== 200).every(r => [400, 409].includes(r.status)));
  const booking = db.prepare('SELECT status,checked_out_at FROM bookings WHERE id=?').get(bookingId);
  assert.equal(booking.status, 'checked-out'); assert.ok(Number.isFinite(Date.parse(booking.checked_out_at)));
  const room = db.prepare('SELECT status,is_clean,current_booking_id FROM rooms WHERE id=?').get(rooms[0].id);
  assert.equal(room.status, 'cleaning'); assert.equal(room.is_clean, 0); assert.equal(room.current_booking_id, null);
  const logs = db.prepare("SELECT actor_user_id FROM audit_logs WHERE action='check-out' AND entity_id=?").all(bookingId);
  assert.equal(logs.length, 1); assert.equal(logs[0].actor_user_id, db.prepare("SELECT id FROM users WHERE role='matron'").get().id);
});
test('explicit manager revocation disables the label and is audited', async () => {
  assert.equal((await api(`/admin/room-key-barcodes/${rooms[1].id}/revoke`, { reason: 'Damaged physical key' })).status, 200);
  assert.throws(() => validateRoomKey(db, rooms[1].id, otherKey.barcode), e => e.status === 409);
  const listed = (await api('/admin/room-key-barcodes')).body.rooms.find(r => r.id === rooms[1].id);
  assert.equal(listed.barcode, null);
  assert.equal(db.prepare("SELECT count(*) AS n FROM audit_logs WHERE action='room-key-revoked' AND json_extract(details,'$.keyId')=?").get(otherKey.keyId).n, 1);
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
});

test('room deletion preserves key history', async () => {
  const r = await fetch(base + `/admin/rooms/${rooms[1].id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${manager}` } });
  assert.equal(r.status, 409); assert.match((await r.json()).message, /key history/);
  assert.ok(db.prepare('SELECT id FROM rooms WHERE id=?').get(rooms[1].id));
  assert.ok(db.prepare('SELECT id FROM room_key_barcodes WHERE id=?').get(otherKey.keyId));
});

test('print authorization, stale labels, identity/history guards and management audit rollback',async()=>{
 const roomId=rooms[2].id;
 const concurrent=await Promise.all([api(`/admin/room-key-barcodes/${roomId}`,{}),api(`/admin/room-key-barcodes/${roomId}`,{})]);
 assert.equal(concurrent.filter(r=>r.status===200).length,1);assert.equal(db.prepare('SELECT count(*) n FROM room_key_barcodes WHERE room_id=? AND active=1').get(roomId).n,1);
 const current=concurrent.find(r=>r.status===200).body;
 for(const [token,status] of [[matron,403],['',401]]){
  assert.equal((await api(`/admin/room-key-barcodes/${roomId}/print`,{keyId:current.keyId},token)).status,status);
  assert.equal((await api(`/admin/room-key-barcodes/${roomId}/history`,undefined,token)).status,status);
 }
 assert.equal((await api(`/admin/room-key-barcodes/${roomId}/print`,{})).status,400);
 assert.equal((await api(`/admin/room-key-barcodes/${roomId}/print`,{keyId:current.keyId})).body.barcode,current.barcode);
 const event=db.prepare("SELECT * FROM audit_logs WHERE action='room-key-print-requested' ORDER BY id DESC LIMIT 1").get();assert.equal(event.actor_user_id,1);assert.equal(JSON.parse(event.details).keyId,current.keyId);assert.ok(Number.isFinite(Date.parse(event.created_at)));
 assert.throws(()=>db.prepare('UPDATE room_key_barcodes SET room_id=? WHERE id=?').run(rooms[3].id,current.keyId),/identity/);
 assert.throws(()=>db.prepare('DELETE FROM room_key_barcodes WHERE id=?').run(current.keyId),/retained/);
 assert.throws(()=>db.prepare('INSERT INTO room_key_barcodes(room_id,barcode,created_at,created_by_user_id) VALUES (?,?,?,1)').run(roomId,'invalid',new Date().toISOString()),/40 numeric/);
 const count=db.prepare('SELECT count(*) n FROM room_key_barcodes').get().n;
 db.exec("CREATE TRIGGER isolated_key_audit_failure BEFORE INSERT ON audit_logs WHEN NEW.action='room-key-generated' BEGIN SELECT RAISE(ABORT,'synthetic audit failure'); END");
 assert.equal((await api(`/admin/room-key-barcodes/${roomId}`,{reason:'Lost key replacement rollback'})).status,500);
 db.exec('DROP TRIGGER isolated_key_audit_failure');
 assert.equal(db.prepare('SELECT count(*) n FROM room_key_barcodes').get().n,count);assert.equal(db.prepare('SELECT active FROM room_key_barcodes WHERE id=?').get(current.keyId).active,1);
 const replacement=(await api(`/admin/room-key-barcodes/${roomId}`,{reason:'Lost label replaced safely'})).body;
 assert.equal((await api(`/admin/room-key-barcodes/${roomId}/print`,{keyId:current.keyId})).status,409);
 assert.throws(()=>db.prepare('UPDATE room_key_barcodes SET active=1 WHERE id=?').run(current.keyId),/reactivated/);
 assert.throws(()=>db.prepare('INSERT INTO room_key_barcodes(room_id,barcode,created_at,created_by_user_id) VALUES (?,?,?,1)').run(rooms[3].id,current.barcode,new Date().toISOString()),/UNIQUE/);
 const history=await api(`/admin/room-key-barcodes/${roomId}/history`);assert.ok(history.body.events.some(e=>e.action==='room-key-generated'));assert.ok(history.body.events.some(e=>e.action==='room-key-print-requested'));
 assert.ok(!JSON.stringify(db.prepare("SELECT details FROM audit_logs WHERE action LIKE 'room-key-%'").all()).includes(replacement.barcode));
});

test('barcode checkout rechecks verified balance and preserves authorized credit exceptions',async()=>{
 const roomId=rooms[3].id,key=(await api(`/admin/room-key-barcodes/${roomId}`,{})).body;
 const booking=(await api('/bookings',{roomId,guestName:'Isolated Balance Guest',source:'manual',expectedNights:1})).body.bookingId;
 const amount=db.prepare('SELECT total_amount n FROM bookings WHERE id=?').get(booking).n;
 const payment=(await api('/payments',{bookingId:booking,amount,method:'cash'})).body.paymentId;
 await api(`/payments/${payment}/verify`,{status:'verified'});
 assert.equal((await api(`/bookings/${booking}/check-in`,{barcode:key.barcode},matron)).status,200);
 await api(`/payments/${payment}/void`,{reason:'Synthetic balance verification test'});
 assert.equal((await api(`/bookings/${booking}/check-out`,{barcode:key.barcode},matron)).status,402);
 assert.equal(db.prepare('SELECT status FROM bookings WHERE id=?').get(booking).status,'checked-in');
 const replacement=(await api('/payments',{bookingId:booking,amount,method:'cash'})).body.paymentId;
 await api(`/payments/${replacement}/verify`,{status:'verified'});
 assert.equal((await api(`/bookings/${booking}/check-out`,{barcode:key.barcode},matron)).status,200);
 assert.equal(db.prepare('SELECT is_clean FROM rooms WHERE id=?').get(roomId).is_clean,0);
 await api(`/rooms/${roomId}/mark-cleaned`,{});
 const creditBooking=(await api('/bookings',{roomId,guestName:'Isolated Approved Credit',source:'manual',expectedNights:1})).body.bookingId;
 assert.equal((await api(`/bookings/${creditBooking}/credit-exception`,{reason:'Approved synthetic credit'},matron)).status,403);
 assert.equal((await api(`/bookings/${creditBooking}/credit-exception`,{reason:'Approved synthetic credit'})).status,201);
 assert.equal((await api(`/bookings/${creditBooking}/check-in`,{barcode:key.barcode},matron)).status,200);
 assert.equal((await api(`/bookings/${creditBooking}/check-out`,{barcode:key.barcode},matron)).status,200);
});
