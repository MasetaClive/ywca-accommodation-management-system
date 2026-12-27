import { withRoomKey } from './helpers/room-key-fixtures.mjs';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {spawn,setClock} from './helpers/graceful-spawn.mjs';
import { DatabaseSync } from 'node:sqlite';
import { once } from 'node:events';
import { createIsolatedDbEnv, assertIsolated, fingerprintLiveDb, assertLiveDbUnchanged, cleanupIsolatedDb, BACKEND_DIR } from './helpers/db-isolation.mjs';

const iso = createIsolatedDbEnv('reception');
const snapshot = fingerprintLiveDb();
const servers = [];
const bases = ['http://127.0.0.1:4111/api', 'http://127.0.0.1:4112/api'];
let manager, matron, db, migrationDb, rooms, clientId;
async function api(path, body, token = manager, worker = 0) {
  if(body!==undefined && /\/bookings\/\d+\/check-in$/.test(path)){const id=Number(path.split('/')[2]);const row=db.prepare('SELECT check_in_expected_at FROM bookings WHERE id=?').get(id);if(row)await setClock(servers[worker],Date.parse(row.check_in_expected_at));}
  const options = withRoomKey(iso.dbPath, path, { method: body === undefined ? 'GET' : 'POST', ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const r = await fetch(bases[worker] + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...options,
  });
  return { status: r.status, body: await r.json() };
}
async function startWorker(index) {
  assertIsolated();
  let output = '';
  const server = spawn(process.execPath, ['src/server.js'], {
    cwd: BACKEND_DIR,
    env: { ...process.env, ACCOMMO_ENABLE_ROOM_KEYS_SCHEMA: "1", ACCOMMO_DB_PATH: iso.dbPath, PORT: String(4111 + index), JWT_SECRET: 'isolated-reception-secret-123456',
      ADMIN_EMAIL: 'manager@accommo.local', ADMIN_PASSWORD: 'ChangeMe123!', MATRON_EMAIL: 'matron@accommo.local', MATRON_PASSWORD: 'ChangeMe123!' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  servers.push(server);
  server.stdout.on('data', d => { output += d; });
  server.stderr.on('data', d => { output += d; });
  for (let i = 0; i < 100; i++) {
    if (server.exitCode !== null) throw new Error(output);
    try { if ((await fetch(bases[index] + '/health')).ok) return; } catch {}
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error('Isolated server failed to start: ' + output);
}
before(async () => {
  await startWorker(0);
  await startWorker(1); // Independent SQLite writers, same isolated database.
  manager = (await api('/auth/login', { email: 'manager@accommo.local', password: 'ChangeMe123!' }, '')).body.token;
  matron = (await api('/auth/login', { email: 'matron@accommo.local', password: 'ChangeMe123!' }, '')).body.token;
  assert.ok(manager); assert.ok(matron);
  db = new DatabaseSync(iso.dbPath); db.exec('PRAGMA busy_timeout = 5000');
  rooms = (await api('/dashboard')).body.rooms;
  const c = await api('/clients', { first_name: 'Isolated', surname: 'Reception', national_id: 'TEST-RECEPTION-ID', contact_number: '000000', nok_name: 'Test Kin', nok_contact: '000001', reuseExisting: true }, matron);
  assert.equal(c.status, 201); clientId = c.body.clientId;
});
after(async () => {
  db?.close();
  migrationDb?.close();
  for (const server of servers) {
    if (server.exitCode === null) { const exited = once(server, 'exit'); server.kill(); await exited; }
  }
  assertLiveDbUnchanged(snapshot);
  await cleanupIsolatedDb(iso);
});
const interval = (roomId, start, end) => ({ roomId, clientId, source: 'manual', checkInExpectedAt: start, checkOutExpectedAt: end });
let bookingId, total;

test('exact interval persistence, authoritative billing, availability and legacy fallback', async () => {
  const start = '2030-01-02T14:30:00+02:00', end = '2030-01-03T16:00:00+02:00';
  const available = await api('/availability?start=' + encodeURIComponent(start) + '&end=' + encodeURIComponent(end));
  assert.equal(available.status, 200); assert.equal(available.body.nights, 2);
  const room = available.body.rooms.find(r => r.id === rooms[0].id);
  assert.equal(room.total, room.price * 2);
  const b = await api('/bookings', { ...interval(room.id, start, end), expectedNights: 1, total: 0 }, matron);
  assert.equal(b.status, 201); bookingId = b.body.bookingId; total = room.total;
  const row = db.prepare('SELECT * FROM bookings WHERE id = ?').get(bookingId);
  assert.equal(row.check_in_expected_at, '2030-01-02T12:30:00.000Z');
  assert.equal(row.check_out_expected_at, '2030-01-03T14:00:00.000Z');
  assert.equal(row.expected_nights, 2); assert.equal(row.total_amount, total);
  assert.equal(row.status, 'expected'); assert.equal(row.checked_in_at, null);
  const conflict = await api('/bookings', interval(room.id, start, end)); assert.equal(conflict.status, 409);
  const boundary = await api('/bookings', interval(room.id, end, '2030-01-04T16:00:00+02:00')); assert.equal(boundary.status, 201);
  const remaining = await api('/availability?start=' + encodeURIComponent(start) + '&end=' + encodeURIComponent(end));
  assert.ok(!remaining.body.rooms.some(r => r.id === room.id));
  assert.equal((await api('/bookings', interval(rooms[1].id, end, start))).status, 400);
  assert.equal((await api('/bookings', interval(rooms[1].id, start, start))).status, 400);
  assert.equal((await api('/availability?start=bad&end=bad')).status, 400);
  assert.equal((await api('/availability?nights=1.5')).status, 400);
  const legacy = await api('/bookings', { roomId: rooms[1].id, clientId, source: 'manual', expectedNights: 2, checkInExpectedAt: '2030-02-01T10:00:00Z' });
  assert.equal(legacy.status, 201);
  // Represent an untouched legacy row: no stored planned departure; actual timestamps retained.
  db.prepare("UPDATE bookings SET check_out_expected_at = NULL, checked_in_at = ?, checked_out_at = ? WHERE id = ?").run('2029-01-01T10:00:00Z', '2029-01-02T10:00:00Z', legacy.body.bookingId);
  const beforeRow = db.prepare('SELECT * FROM bookings WHERE id = ?').get(legacy.body.bookingId);
  const { initializeDatabase, db: isolatedMigrationDb } = await import('../src/db.js');
  migrationDb = isolatedMigrationDb;
  initializeDatabase({}); // Only iso.dbPath is set; test migration idempotency.
  assert.deepEqual(db.prepare('SELECT * FROM bookings WHERE id = ?').get(legacy.body.bookingId), beforeRow);
  assert.equal((await api('/bookings', interval(rooms[1].id, '2030-02-02T10:00:00Z', '2030-02-04T10:00:00Z'))).status, 409);
  assert.equal((await api('/bookings/' + legacy.body.bookingId + '/confirmation')).body.checkoutDate, '2030-02-03T10:00:00.000Z');
});

test('concurrent overlapping requests from two servers produce one booking', async () => {
  const payload = interval(rooms[2].id, '2030-03-01T10:00:00Z', '2030-03-02T10:00:00Z');
  const results = await Promise.all([api('/bookings', payload, manager, 0), api('/bookings', payload, matron, 1)]);
  assert.deepEqual(results.map(r => r.status).sort(), [201, 409]);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM bookings WHERE room_id = ? AND check_in_expected_at = ?").get(rooms[2].id, payload.checkInExpectedAt.replace('Z', '.000Z')).count, 1);
});

test('customer reuse returns the original ID with no duplicate insertion', async () => {
  const count = db.prepare('SELECT COUNT(*) AS count FROM clients').get().count;
  const body = { first_name: 'Renamed', surname: 'Customer', national_id: 'TEST-RECEPTION-ID', reuseExisting: true };
  const results = await Promise.all([api('/clients', body, matron, 0), api('/clients', body, manager, 1)]);
  for (const r of results) { assert.equal(r.status, 200); assert.equal(r.body.clientId, clientId); }
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM clients').get().count, count);
  assert.equal((await api('/clients', { first_name: 'Isolated', surname: 'Reception', national_id: 'DIFFERENT-ID', reuseExisting: true })).status, 409);
});

test('electronic reference validation, pending acknowledgment, permissions, receipts and selected booking check-in', async () => {
  assert.equal((await api('/bookings/' + bookingId + '/check-in', {}, matron)).status, 402);
  for (const method of ['zipit', 'bank_transfer']) {
    assert.equal((await api('/payments', { bookingId, amount: 1, method, reference: ' ' }, matron)).status, 400);
  }
  const pay = await api('/payments', { bookingId, amount: total / 2, method: 'zipit', reference: 'TEST-ZIPIT-POP', idempotencyKey: 'test-zipit' }, matron);
  assert.equal(pay.status, 201);
  const ack = await api('/payments/' + pay.body.paymentId + '/acknowledgment', undefined, matron);
  assert.equal(ack.body.kind, 'acknowledgment'); assert.equal(ack.body.receipt.paymentStatus, 'pending');
  assert.equal(ack.body.receipt.receiptNumber, undefined);
  assert.equal((await api('/receipts/' + pay.body.paymentId)).status, 404);
  assert.equal((await api('/payments/' + pay.body.paymentId + '/verify', { status: 'verified' }, '')).status, 401);
  assert.equal((await api('/payments/' + pay.body.paymentId + '/verify', { status: 'verified' }, 'invalid-token')).status,401);
  const v = await api('/payments/' + pay.body.paymentId + '/verify', { status: 'verified' }, matron);
  assert.equal(v.status, 200); assert.match(v.body.receiptNumber, /^RCP-\d{4}-\d{6}$/);
  const approved=db.prepare('SELECT verified_by_user_id,verified_at FROM payments WHERE id=?').get(pay.body.paymentId);assert.equal(approved.verified_by_user_id,2);assert.ok(Number.isFinite(Date.parse(approved.verified_at)));
  const event=db.prepare("SELECT actor_user_id,details FROM audit_logs WHERE action='payment-verified' AND entity_id=? ORDER BY id DESC LIMIT 1").get(pay.body.paymentId);assert.equal(event.actor_user_id,2);assert.equal(JSON.parse(event.details).approvingRole,'matron');assert.equal(JSON.parse(event.details).approvedAt,approved.verified_at);
  const countBeforeDuplicate=db.prepare('SELECT COUNT(*) n FROM receipts WHERE payment_id=?').get(pay.body.paymentId).n;assert.equal(countBeforeDuplicate,1);
  assert.equal((await api('/payments/' + pay.body.paymentId + '/verify', { status: 'verified' })).status, 400);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM receipts WHERE payment_id=?').get(pay.body.paymentId).n,countBeforeDuplicate);
  assert.equal((await api('/bookings/' + bookingId + '/check-in', {}, matron)).status, 402);
  const p2 = await api('/payments', { bookingId, amount: total / 2, method: 'bank_transfer', reference: 'TEST-BANK-POP', idempotencyKey: 'test-bank' }, matron);
  assert.equal(p2.status, 201);
  await api('/payments/' + p2.body.paymentId + '/verify', { status: 'verified' }, matron);
  const receiptCount = db.prepare('SELECT COUNT(*) AS count FROM receipts').get().count;
  for (let i = 0; i < 2; i++) {
    const receipt = (await api('/receipts/' + pay.body.paymentId, undefined, matron)).body.receipt;
    assert.equal(receipt.verifiedPaid, total); assert.equal(receipt.checkInExpectedAt, '2030-01-02T12:30:00.000Z');
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM receipts').get().count, receiptCount);
  db.prepare('UPDATE rooms SET is_clean = 0 WHERE id = ?').run(rooms[0].id);
  assert.equal((await api('/bookings/' + bookingId + '/check-in', {}, matron)).status, 409);
  db.prepare('UPDATE rooms SET is_clean = 1, is_under_maintenance = 1 WHERE id = ?').run(rooms[0].id);
  assert.equal((await api('/bookings/' + bookingId + '/check-in', {}, matron)).status, 409);
  db.prepare('UPDATE rooms SET is_under_maintenance = 0 WHERE id = ?').run(rooms[0].id);
  const result = await api('/bookings/' + bookingId + '/check-in', {}, matron);
  assert.equal(result.status, 200); // Pointer was overwritten by a later, nonoverlapping booking.
  assert.equal(db.prepare('SELECT current_booking_id FROM rooms WHERE id = ?').get(rooms[0].id).current_booking_id, bookingId);
  assert.equal((await api('/bookings/' + bookingId + '/check-in', {}, matron)).status, 400);
});

test('cash stays pending; exceptions remain manager-only and allow check-in', async () => {
  const b = await api('/bookings', interval(rooms[3].id, '2030-04-01T10:00:00Z', '2030-04-02T10:00:00Z'));
  assert.equal(b.status, 201);
  const cash = await api('/payments', { bookingId: b.body.bookingId, amount: 1, method: 'cash' }, matron);
  assert.equal(cash.status, 201); assert.equal(cash.body.status, 'pending');
  assert.equal((await api('/bookings/' + b.body.bookingId + '/credit-exception', { reason: 'Isolated test exception' }, matron)).status, 403);
  assert.equal((await api('/bookings/' + b.body.bookingId + '/credit-exception', { reason: 'Isolated test exception' })).status, 201);
  assert.equal((await api('/bookings/' + b.body.bookingId + '/check-in', {}, matron)).status, 200);
});

test('payment submission matrix: valid methods, references, booking IDs, authorization and idempotency', async () => {
  for (const method of ['cash', 'zipit', 'bank_transfer']) {
    const body = { bookingId, amount: 1.25, method, ...(method === 'cash' ? {} : { reference: 'ISOLATED-' + method }) };
    const result = await api('/payments', body, matron);
    assert.equal(result.status, 201);
    assert.equal(result.body.status, 'pending');
    const row = db.prepare('SELECT * FROM payments WHERE id = ?').get(result.body.paymentId);
    assert.equal(row.booking_id, bookingId); assert.equal(row.amount, 1.25); assert.equal(row.method, method); assert.equal(row.status, 'pending');
    assert.equal((await api('/receipts/' + result.body.paymentId)).status, 404);
    if (method !== 'cash') {
      assert.equal(row.reference, body.reference);
      assert.equal((await api('/payments', { bookingId, amount: 1, method }, matron)).status, 400);
    }
  }
  assert.equal((await api('/payments', { bookingId: 999999999, amount: 1, method: 'cash' }, matron)).status, 404);
  assert.equal((await api('/payments', { bookingId: 0, amount: 1, method: 'cash' }, matron)).status, 400);
  assert.equal((await api('/payments', { bookingId, amount: 1, method: 'cash' }, '')).status, 401);
  const countBefore = db.prepare('SELECT COUNT(*) AS count FROM payments').get().count;
  const payload = { bookingId, amount: 1, method: 'cash', idempotencyKey: 'isolated-payment-retry-key' };
  const repeated = await Promise.all([api('/payments', payload, matron, 0), api('/payments', payload, matron, 1)]);
  assert.deepEqual(repeated.map(r => r.status), [201, 201]);
  assert.equal(repeated[0].body.paymentId, repeated[1].body.paymentId);
  assert.equal((await api('/payments',payload,manager)).status,409);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM payments').get().count, countBefore + 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM audit_logs WHERE action = 'record-payment' AND entity_id = ?").get(repeated[0].body.paymentId).count, 1);
});

test('manager cannot set occupancy or cleaning, including when a stored room pointer is stale', async () => {
  async function admin(route, method, body, token=manager) {
    const result = await fetch(bases[0]+route,{method,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(body)});
    return result.status;
  }
  const ready=rooms[2], occupied=rooms[0];
  const profile = (room,status) => ({number:room.number,bedType:room.bedType,status});
  assert.equal(await admin('/admin/rooms','POST',{...profile(ready,'occupied'),number:'TEST-MANUAL'}),409);
  assert.equal(await admin('/admin/rooms/'+ready.id,'PUT',profile(ready,'occupied')),409);
  assert.equal(await admin('/admin/rooms/'+occupied.id,'PUT',profile(occupied,'vacant')),409);
  assert.equal(await admin('/admin/rooms/'+occupied.id,'PUT',{number:occupied.number,bedType:occupied.bedType,is_under_maintenance:1}),409);
  assert.equal(await admin('/admin/rooms/'+occupied.id,'DELETE',undefined),409);
  assert.equal(await admin('/admin/rooms/'+ready.id,'PUT',profile(ready,'occupied'),matron),403);
  assert.equal((await api('/rooms/'+occupied.id+'/mark-cleaned',{},matron)).status,409);
  db.prepare("UPDATE rooms SET status='vacant',current_booking_id=NULL WHERE id=?").run(occupied.id);
  try {
    assert.equal((await api('/dashboard')).body.rooms.find(r=>r.id===occupied.id).status,'occupied');
    assert.equal(await admin('/admin/rooms/'+occupied.id,'PUT',profile(occupied,'vacant')),409);
    assert.equal((await api('/bookings',interval(occupied.id,'2031-03-01T10:00:00Z','2031-03-02T10:00:00Z'))).status,409);
  } finally {
    db.prepare("UPDATE rooms SET status='occupied',current_booking_id=? WHERE id=?").run(bookingId,occupied.id);
  }
  const original=db.prepare('SELECT status,is_clean,current_booking_id FROM rooms WHERE id=?').get(ready.id);
  db.prepare("UPDATE rooms SET status='cleaning',is_clean=0,current_booking_id=NULL WHERE id=?").run(ready.id);
  try {
    assert.equal(await admin('/admin/rooms/'+ready.id,'PUT',profile(ready,'vacant')),409);
    assert.equal((await api('/rooms/'+ready.id+'/mark-cleaned',{},matron)).status,200);
    assert.equal(db.prepare('SELECT status FROM rooms WHERE id=?').get(ready.id).status,'check-in expected');
  } finally {
    db.prepare('UPDATE rooms SET status=?,is_clean=?,current_booking_id=? WHERE id=?').run(original.status,original.is_clean,original.current_booking_id,ready.id);
  }
});

test('unpaid cancellation releases only its interval and rejects repeats, payments and checked-in cancellation', async () => {
  const room=rooms[2], input=interval(room.id,'2031-01-01T10:00:00Z','2031-01-02T10:00:00Z');
  const result=await api('/bookings',input,matron);
  assert.equal(result.status,201);
  const id=result.body.bookingId, route='/bookings/'+id;
  const body={revision:0,reason:'Synthetic reservation cancelled'};
  const availability='/availability?'+new URLSearchParams({start:input.checkInExpectedAt,end:input.checkOutExpectedAt});
  assert.ok(!(await api(availability)).body.rooms.some(r=>r.id===room.id));
  assert.equal((await api(route+'/cancel',body,'')).status,401);
  assert.equal((await api(route+'/cancel',{revision:0,reason:'   '},matron)).status,400);
  assert.equal((await api(route+'/cancel',body,matron)).status,200);
  assert.equal((await api(route+'/cancel',body,matron,1)).status,409);
  assert.equal((await api(route+'/confirmation')).body.status,'cancelled');
  assert.ok((await api(availability)).body.rooms.some(r=>r.id===room.id));
  assert.equal((await api('/payments',{bookingId:id,amount:1,method:'cash'},matron)).status,400);
  assert.equal((await api('/bookings/'+bookingId+'/cancel',body,manager)).status,409);
  const completed=await api('/bookings',interval(room.id,'2031-01-03T10:00:00Z','2031-01-04T10:00:00Z'));
  assert.equal(completed.status,201);
  db.prepare("UPDATE bookings SET status='checked-out' WHERE id=?").run(completed.body.bookingId);
  assert.equal((await api('/bookings/'+completed.body.bookingId+'/cancel',body,manager)).status,409);
  assert.equal((await api(route+'/amend',{revision:1,roomId:room.id,quotedTotal:0,checkInExpectedAt:input.checkInExpectedAt,checkOutExpectedAt:input.checkOutExpectedAt})).status,409);
  const logs=db.prepare("SELECT actor_user_id,details FROM audit_logs WHERE action='cancel-booking' AND entity_id=?").all(id);
  assert.equal(logs.length,1);
  assert.equal(logs[0].actor_user_id,2);
  assert.equal(JSON.parse(logs[0].details).after.status,'cancelled');
});

test('authoritative amendments reject overlap, occupied rooms and stale edits across two writers', async () => {
  const room=rooms[2], other=rooms[1];
  const input=interval(room.id,'2031-02-01T10:00:00Z','2031-02-02T10:00:00Z');
  const created=await api('/bookings',input);
  const id=created.body.bookingId, route='/bookings/'+id;
  const old=(await api(route+'/manage')).body.booking;
  const draft={revision:0,roomId:other.id,checkInExpectedAt:'2031-02-01T10:00:00Z',checkOutExpectedAt:'2031-02-03T10:00:00Z'};
  assert.equal((await api(route+'/amendment-quote',{...draft,roomId:rooms[0].id})).status,409);
  assert.equal((await api('/bookings',interval(other.id,'2031-02-03T10:00:00Z','2031-02-04T10:00:00Z'))).status,201);
  assert.equal((await api(route+'/amendment-quote',{...draft,checkOutExpectedAt:'2031-02-03T11:00:00Z'})).status,409);
  assert.equal((await api(route+'/amendment-quote',{...draft,checkOutExpectedAt:'2031-01-31T10:00:00Z'})).status,400);
  const quote=await api(route+'/amendment-quote',draft,matron);
  assert.equal(quote.status,200);
  assert.equal(quote.body.total,other.price*2);
  assert.ok(quote.body.difference>0);
  assert.equal((await api(route+'/amend',{...draft,quotedTotal:quote.body.total+1})).status,409);
  const payload={...draft,quotedTotal:quote.body.total};
  const results=await Promise.all([api(route+'/amend',payload,matron,0),api(route+'/amend',payload,manager,1)]);
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
  const lower={...draft,revision:1,checkOutExpectedAt:'2031-02-02T10:00:00Z'};
  const cheaper=await api(route+'/amendment-quote',lower);
  assert.equal(cheaper.body.difference,-other.price);
  assert.equal((await api(route+'/amend',{...lower,quotedTotal:cheaper.body.total})).status,200);
  const saved=(await api(route+'/manage')).body.booking;
  assert.equal(saved.bookingNumber,old.bookingNumber);
  assert.equal(saved.roomId,other.id);
  assert.equal(saved.total,other.price);
  assert.equal(saved.revision,2);
  const logs=db.prepare("SELECT details FROM audit_logs WHERE action='amend-booking' AND entity_id=? ORDER BY id").all(id);
  assert.equal(logs.length,2);
  assert.equal(JSON.parse(logs[0].details).before.roomId,room.id);
});

test('active payments block cancellation while controlled amendments preserve payment and receipt rows', async () => {
  const room=rooms[2], input=interval(room.id,'2031-04-01T10:00:00Z','2031-04-02T10:00:00Z');
  const created=await api('/bookings',input);
  const id=created.body.bookingId, route='/bookings/'+id;
  const pay=await api('/payments',{bookingId:id,amount:room.price*3,method:'cash'});
  assert.equal(pay.status,201);
  const draft={revision:0,roomId:room.id,checkInExpectedAt:input.checkInExpectedAt,checkOutExpectedAt:input.checkOutExpectedAt};
  const pending=await api(route+'/manage');
  assert.equal(pending.body.payment.pending,room.price*3);
  assert.equal((await api(route+'/cancel',{revision:0,reason:'Pending money requires review'},matron)).status,409);
  assert.equal((await api(route+'/amend',{...draft,quotedTotal:room.price})).status,200);
  draft.revision=1;
  assert.equal((await api('/payments/'+pay.body.paymentId+'/verify',{status:'verified'})).status,200);
  const payment=db.prepare('SELECT * FROM payments WHERE id=?').get(pay.body.paymentId);
  const receipt=db.prepare('SELECT * FROM receipts WHERE payment_id=?').get(pay.body.paymentId);
  assert.ok(receipt);
  const quote=await api(route+'/amendment-quote',draft);
  assert.equal(quote.body.overpayment,room.price*2);
  assert.equal(quote.body.restriction,null);
  assert.equal((await api(route+'/cancel',{revision:1,reason:'Verified funds require review'})).status,409);
  assert.equal((await api(route+'/amend',{...draft,quotedTotal:room.price})).status,200);
  assert.deepEqual(db.prepare('SELECT * FROM payments WHERE id=?').get(pay.body.paymentId),payment);
  assert.deepEqual(db.prepare('SELECT * FROM receipts WHERE payment_id=?').get(pay.body.paymentId),receipt);
});
