import {randomBytes} from 'node:crypto';
import { withRoomKey } from './helpers/room-key-fixtures.mjs';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {spawn,setClock} from './helpers/graceful-spawn.mjs';
import { DatabaseSync } from 'node:sqlite';
import { once } from 'node:events';
import { createIsolatedDbEnv, assertIsolated, fingerprintLiveDb, assertLiveDbUnchanged, cleanupIsolatedDb, BACKEND_DIR } from './helpers/db-isolation.mjs';

const iso = createIsolatedDbEnv('consolidated-booking');
const snapshot = fingerprintLiveDb();
const fixtureJwt=randomBytes(48).toString('hex');
const servers = [];
const bases = ['http://127.0.0.1:4211/api', 'http://127.0.0.1:4212/api'];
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
    env: { ...process.env, ACCOMMO_ENABLE_ROOM_KEYS_SCHEMA: "1", ACCOMMO_DB_PATH: iso.dbPath, PORT: String(4211 + index), JWT_SECRET: fixtureJwt,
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

test('rejected and voided history permits explicit cancellation without erasing financial records',async()=>{
  const room=rooms[2];
  for(const [index,kind] of ['rejected','voided'].entries()){
    const b=await api('/bookings',interval(room.id,`2039-01-${11+index*3}T10:00:00Z`,`2039-01-${12+index*3}T10:00:00Z`));assert.equal(b.status,201);const id=b.body.bookingId;
    const p=await api('/payments',{bookingId:id,amount:12.34,method:'cash'},matron);assert.equal(p.status,201);
    assert.equal((await api('/bookings/'+id+'/cancel',{revision:0,reason:'Await financial reversal'},matron)).status,409);
    assert.equal((await api('/payments/'+p.body.paymentId+'/verify',{status:kind==='rejected'?'rejected':'verified'},matron)).status,200);
    if(kind==='voided'){
      const pid=p.body.paymentId,path='/payments/'+pid+'/void',reason={reason:'Synthetic approved reversal'};
      const results=await Promise.all([0,1,0,1].map(worker=>api(path,reason,manager,worker)));
      assert.equal(results.filter(r=>r.status===200).length,1);
      assert.ok(results.filter(r=>r.status!==200).every(r=>r.status===400));
      assert.equal(db.prepare('SELECT count(*) AS n FROM payment_voids WHERE payment_id=?').get(pid).n,1);
      assert.equal(db.prepare("SELECT count(*) AS n FROM audit_logs WHERE action='payment-voided' AND entity_id=?").get(pid).n,1);
      const reversed=db.prepare('SELECT * FROM payments WHERE id=?').get(pid);
      db.prepare("UPDATE payments SET status='verified',voided_at=NULL WHERE id=?").run(pid);
      const before=db.prepare('SELECT * FROM payments WHERE id=?').get(pid);
      assert.equal((await api(path,reason,manager,1)).status,400);
      assert.deepEqual(db.prepare('SELECT * FROM payments WHERE id=?').get(pid),before);
      assert.equal(db.prepare('SELECT count(*) AS n FROM payment_voids WHERE payment_id=?').get(pid).n,1);
      assert.equal(db.prepare("SELECT count(*) AS n FROM audit_logs WHERE action='payment-voided' AND entity_id=?").get(pid).n,1);
      db.prepare('UPDATE payments SET status=?,voided_at=? WHERE id=?').run(reversed.status,reversed.voided_at,pid);
      assert.equal((await api('/bookings/'+id+'/manage')).body.booking.status,'expected');
    }
    const payments=db.prepare('SELECT * FROM payments WHERE booking_id=?').all(id),receipts=db.prepare('SELECT * FROM receipts WHERE booking_id=?').all(id);
    assert.equal((await api('/bookings/'+id+'/cancel',{revision:0,reason:'Guest no longer coming'},matron)).status,200);
    assert.deepEqual(db.prepare('SELECT * FROM payments WHERE booking_id=?').all(id),payments);assert.deepEqual(db.prepare('SELECT * FROM receipts WHERE booking_id=?').all(id),receipts);
    assert.equal((await api('/bookings/'+id+'/manage')).body.booking.status,'cancelled');
    const dashboard=(await api('/dashboard')).body;assert.ok(!dashboard.notifications.upcomingReservations.some(b=>b.id===id));assert.ok(!dashboard.notifications.outstandingPayments.some(b=>b.id===id));
    assert.ok(!(await api('/admin/reports/outstanding-balances')).body.balances.some(b=>b.id===id));
    const event=db.prepare("SELECT actor_user_id,details FROM audit_logs WHERE entity_id=? AND action='cancel-booking'").get(id);assert.equal(event.actor_user_id,2);assert.equal(JSON.parse(event.details).reason,'Guest no longer coming');
  }
});

test('audited paid price corrections reallocate stays, preserve original receipt rendering and proceed to check-in',async()=>{
  const initial=interval(rooms[2].id,'2039-03-01T10:00:00Z','2039-03-03T10:00:00Z');const id=(await api('/bookings',initial,matron)).body.bookingId;
  const p=await api('/payments',{bookingId:id,amount:100,method:'cash'},matron);assert.equal((await api('/payments/'+p.body.paymentId+'/verify',{status:'verified'},matron)).status,200);
  const originalPayment=db.prepare('SELECT * FROM payments WHERE id=?').get(p.body.paymentId),originalReceipt=db.prepare('SELECT * FROM receipts WHERE payment_id=?').get(p.body.paymentId),originalView=(await api('/receipts/'+p.body.paymentId)).body.receipt;
  const draft={revision:0,roomId:rooms[1].id,checkInExpectedAt:'2039-03-05T10:00:00Z',checkOutExpectedAt:'2039-03-07T10:00:00Z',correctedTotal:60,priceCorrectionReason:'Corrected agreed accommodation price'};
  assert.equal((await api('/bookings/'+id+'/amendment-quote',{...draft,priceCorrectionReason:undefined},matron)).status,400);
  assert.equal((await api('/bookings/'+id+'/amendment-quote',{...draft,correctedTotal:1.005},matron)).status,400);
  const quote=await api('/bookings/'+id+'/amendment-quote',draft,matron);assert.equal(quote.status,200);assert.equal(quote.body.total,60);assert.equal(quote.body.required,60);assert.equal(quote.body.outstanding,0);assert.equal(quote.body.overpayment,40);
  assert.equal((await api('/bookings/'+id+'/amend',{...draft,quotedTotal:60},matron)).status,200);
  assert.equal((await api('/bookings/'+id+'/amend',{...draft,quotedTotal:60},matron)).status,409);
  assert.deepEqual(db.prepare('SELECT * FROM payments WHERE id=?').get(p.body.paymentId),originalPayment);assert.deepEqual(db.prepare('SELECT * FROM receipts WHERE payment_id=?').get(p.body.paymentId),originalReceipt);
  const reprint=(await api('/receipts/'+p.body.paymentId)).body.receipt;for(const key of ['receiptNumber','amount','roomNumber','nights','total','required','checkInExpectedAt','checkOutExpectedAt'])assert.equal(reprint[key],originalView[key],key);
  const corrected=(await api('/bookings/'+id+'/manage')).body.booking;assert.equal(corrected.roomId,rooms[1].id);assert.equal(corrected.revision,1);
  const extend={...draft,revision:1,correctedTotal:undefined,priceCorrectionReason:undefined,checkOutExpectedAt:'2039-03-08T10:00:00Z'};const extended=(await api('/bookings/'+id+'/amendment-quote',extend,matron)).body;assert.equal(extended.total,90,'Saved corrected daily rate must persist');
  const auditEvent=JSON.parse(db.prepare("SELECT details FROM audit_logs WHERE entity_id=? AND action='amend-booking' ORDER BY id DESC LIMIT 1").get(id).details);assert.equal(auditEvent.reason,draft.priceCorrectionReason);
  assert.equal((await api('/bookings/'+id+'/check-in',{},matron)).status,200);
});

test('credit controls require Manager revocation, retain history and allow subsequent authorized cancellation',async()=>{
  const id=(await api('/bookings',interval(rooms[2].id,'2041-01-01T10:00:00Z','2041-01-02T10:00:00Z'),matron)).body.bookingId;
  assert.equal((await api('/bookings/'+id+'/credit-exception',{reason:'Original Manager credit approval'})).status,201);
  assert.equal((await api('/bookings/'+id+'/cancel',{revision:0,reason:'Guest cancelled credit stay'},matron)).status,409);
  assert.equal((await api('/bookings/'+id+'/credit-exception/revoke',{revision:0,reason:'Manager revocation required'},matron)).status,403);
  assert.equal((await api('/bookings/'+id+'/credit-exception/revoke',{revision:0,reason:'Guest no longer coming'})).status,200);
  assert.ok(db.prepare('SELECT revoked_at FROM credit_exceptions WHERE booking_id=?').get(id).revoked_at);
  assert.equal((await api('/bookings/'+id+'/credit-exception',{reason:'Explicit revised Manager approval'})).status,201);
  assert.equal((await api('/bookings/'+id+'/credit-exception/revoke',{revision:1,reason:'Final approved cancellation'})).status,200);
  assert.equal((await api('/bookings/'+id+'/cancel',{revision:2,reason:'Guest no longer coming'},matron)).status,200);
  assert.equal(db.prepare("SELECT count(*) n FROM audit_logs WHERE entity_id=? AND action='credit-exception-revoked'").get(id).n,2);
  assert.equal(db.prepare('SELECT count(*) n FROM payments WHERE booking_id=?').get(id).n,0);
});

test('legacy policy correction is explicit and deposit rounding is exact without changing historical rows',async()=>{
  const id=(await api('/bookings',interval(rooms[2].id,'2043-01-01T10:00:00Z','2043-01-02T10:00:00Z'),matron)).body.bookingId;
  db.prepare('UPDATE bookings SET policy_snapshot=? WHERE id=?').run('{}',id);
  const draft={revision:0,roomId:rooms[2].id,checkInExpectedAt:'2043-01-01T10:00:00Z',checkOutExpectedAt:'2043-01-02T10:00:00Z',correctedTotal:20,priceCorrectionReason:'Explicit legacy policy correction'};
  assert.equal((await api('/bookings/'+id+'/amendment-quote',draft,matron)).status,409);
  const current=await api('/bookings/'+id+'/amendment-quote',{...draft,useCurrentPolicy:true},matron);assert.equal(current.status,200);assert.equal(current.body.required,20);
  db.prepare('UPDATE bookings SET policy_snapshot=? WHERE id=?').run(JSON.stringify({mode:'deposit',deposit_percent:50,deposit_fixed:0,roomPrice:rooms[2].price}),id);
  const deposit=await api('/bookings/'+id+'/amendment-quote',{...draft,correctedTotal:.01},matron);assert.equal(deposit.status,200);assert.equal(deposit.body.total,.01);assert.equal(deposit.body.required,.01);
  const savedRate={mode:'deposit',deposit_percent:50,deposit_fixed:0,roomPrice:17.25};db.prepare('UPDATE bookings SET policy_snapshot=? WHERE id=?').run(JSON.stringify(savedRate),id);
  const rateQuote=await api('/bookings/'+id+'/amendment-quote',{...draft,correctedTotal:undefined,priceCorrectionReason:undefined},matron);assert.equal(rateQuote.status,200);assert.equal(rateQuote.body.total,17.25);assert.equal(rateQuote.body.required,8.63);assert.equal(JSON.parse(rateQuote.body.policySnapshot).roomPrice,17.25);
  db.prepare('UPDATE bookings SET expected_nights=0,policy_snapshot=? WHERE id=?').run(JSON.stringify({...savedRate,priceCorrection:{total:20,nights:1,reason:'Synthetic historical correction'}}),id);assert.equal((await api('/bookings/'+id+'/amendment-quote',{...draft,correctedTotal:undefined,priceCorrectionReason:undefined},matron)).status,409);
  assert.equal((await api('/bookings/'+id+'/amendment-quote',draft,matron)).status,200);
  assert.equal(db.prepare('SELECT booking_revision FROM bookings WHERE id=?').get(id).booking_revision,0);
});
