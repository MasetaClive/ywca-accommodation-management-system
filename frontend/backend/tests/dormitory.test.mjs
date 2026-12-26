import {test, before, after} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes, randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {DatabaseSync} from 'node:sqlite';
import {spawn, setClock} from './helpers/graceful-spawn.mjs';
import {assertIsolated, BACKEND_DIR, createIsolatedDbEnv, cleanupIsolatedDb} from './helpers/db-isolation.mjs';
import {syntheticAccounting} from './helpers/pastel-accounting-fixture.mjs';

const iso = createIsolatedDbEnv('dormitory');
const port = 4198;
const root = 'http://127.0.0.1:' + port + '/api';
const password = randomBytes(24).toString('hex');
const managerEmail = 'manager@dormitory.synthetic.test';
const matronEmail = 'matron@dormitory.synthetic.test';
const now = Date.now();
const start = new Date(now - 3600000).toISOString();
const end = new Date(now + 22 * 3600000).toISOString();
const interval = {checkInExpectedAt:start, checkOutExpectedAt:end};
let child, companion, fixtureEnv, db, manager, matron, roomId, privateRoom, typeId;
const range = '/availability?' + new URLSearchParams({start,end});

async function request(path, {body, token = manager, method = body === undefined ? 'GET' : 'POST'} = {}) {
  const response = await fetch(root + path, {
    method, signal:AbortSignal.timeout(8000),
    headers:{'Content-Type':'application/json', ...(token ? {Authorization:'Bearer ' + token} : {})},
    body:body === undefined ? undefined : JSON.stringify(body),
  });
  return {status:response.status, body:await response.json()};
}
function expectStatus(response, status) {
  assert.equal(response.status, status, JSON.stringify(response.body));
  return response.body;
}
const post = (path, body, token) => request(path,{body,token});
const bedsIn = data => data.rooms.filter(room => room.id === roomId);
const book = (bedNumber, guestName, token, room = roomId) =>
  post('/bookings',{roomId:room, bedNumber, guestName, source:'manual', ...interval},token);

before(async () => {
  const env = {...process.env, ACCOMMO_DB_PATH:iso.dbPath, PORT:String(port),
    ACCOMMO_HOST:'127.0.0.1', ACCOMMO_DEPLOYMENT:'local',
    ADMIN_EMAIL:managerEmail, ADMIN_PASSWORD:password, MATRON_EMAIL:matronEmail, MATRON_PASSWORD:password,
    ACCOMMO_ENABLE_ROOM_KEYS_SCHEMA:'1', ACCOMMO_ENABLE_STAFF_AUDIT_SCHEMA:'1',
    ACCOMMO_ENABLE_CUSTOMER_TYPES_SCHEMA:'1', JWT_SECRET:randomBytes(48).toString('hex')};
  assertIsolated(env);
  fixtureEnv=env;
  child = spawn(process.execPath,['--experimental-test-module-mocks','tests/helpers/room-type-race-worker.mjs'],{cwd:BACKEND_DIR,env,stdio:['ignore','pipe','pipe','ipc']});
  child.kill=()=>{if(child.connected)child.send({type:'close-isolated-fixture'});return true;};
  let logs = '';
  child.stdout.on('data', chunk => logs += chunk);
  child.stderr.on('data', chunk => logs += chunk);
  for (let attempt = 0; attempt < 100; attempt++) {
    if (child.exitCode !== null) throw Error(logs);
    if (logs.split('\n').some(line => {
      try {
        const event = JSON.parse(line);
        return event.event === 'listening' && event.pid === child.pid && event.port === port;
      } catch { return false; }
    })) break;
    await new Promise(resolve => setTimeout(resolve,100));
  }
  assert.match(logs, /"event":"listening"/);
  expectStatus(await request('/health'),200);
  manager = expectStatus(await post('/auth/login',{email:managerEmail,password},''),200).token;
  matron = expectStatus(await post('/auth/login',{email:matronEmail,password},''),200).token;
  privateRoom = expectStatus(await request('/dashboard'),200).rooms[0];
  typeId = expectStatus(await post('/admin/room-types',{name:'Dormitory',price:99}),201).id;
  roomId = expectStatus(await post('/admin/rooms',{number:'Synthetic-Dormitory',bedType:'Dormitory',bedCount:5,bedPrice:20}),201).id;
  db = new DatabaseSync(iso.dbPath);
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000');
});

after(async () => {
  db?.close();
  if(companion?.exitCode===null){const done=once(companion,'exit');companion.kill();await done;}
  if (child?.exitCode === null) {
    const done = once(child,'exit');
    child.kill();
    await done;
  }
  await cleanupIsolatedDb(iso);
});

test('dormitory configuration is Manager-only and private rooms reject bed allocation', async () => {
  const profile = {number:'Synthetic-Dormitory',bedType:'Dormitory',bedCount:5,bedPrice:20};
  expectStatus(await request('/admin/rooms/' + roomId,{body:profile,token:matron,method:'PUT'}),403);
  expectStatus(await request('/admin/room-types/' + typeId,{body:{name:'Private',price:99},method:'PUT'}),409);
  expectStatus(await post('/admin/rooms',{...profile,number:'Other-Room',bedType:privateRoom.bedType}),400);
  expectStatus(await book(1,'Invalid private bed',manager,privateRoom.id),400);
  expectStatus(await book(undefined,'Missing bed selection'),400);
  expectStatus(await book(6,'Out of range bed'),400);
  const privateBooking = expectStatus(await book(undefined,'Private room guest',manager,privateRoom.id),201);
  expectStatus(await book(undefined,'Private overlap',matron,privateRoom.id),409);
  assert.equal(db.prepare('SELECT bed_number FROM bookings WHERE id=?').get(privateBooking.bookingId).bed_number,null);
});

test('five overlapping beds stay independently payable, scannable and cleanable under contention', async () => {
  const offered = bedsIn(expectStatus(await request(range),200));
  assert.deepEqual(offered.map(r => [r.bedNumber,r.total]), [[1,20],[2,20],[3,20],[4,20],[5,20]]);
  const losingRequests = Array.from({length:5}, (_, index) => book(1,'Competing fixture ' + index,matron));
  const responses = await Promise.all([...Array.from({length:5},(_,index) =>
    book(index + 1,'Synthetic Dorm Guest ' + index,manager)),...losingRequests]);
  const winners = responses.filter(r => r.status === 201);
  assert.equal(winners.length,5);
  assert.equal(responses.filter(r => r.status === 409).length,5);
  expectStatus(await book(2,'Sixth confirmed attempt',matron),409);
  assert.equal(bedsIn(expectStatus(await request(range),200)).length,0);
  const bookings = db.prepare('SELECT id,client_id,bed_number,guest_name FROM bookings WHERE room_id=? ORDER BY bed_number').all(roomId);
  assert.equal(new Set(bookings.map(b => b.client_id)).size,5);
  assert.deepEqual(bookings.map(b => b.bed_number),[1,2,3,4,5]);
  assert.ok(bedsIn(expectStatus(await request('/dashboard'),200))[0].beds.every(b => b.status === 'reserved'));
  const barcode = expectStatus(await post('/admin/room-key-barcodes/' + roomId,{}),200).barcode;
  const wrongBarcode = expectStatus(await post('/admin/room-key-barcodes/' + privateRoom.id,{}),200).barcode;
  expectStatus(await post(`/bookings/${bookings[0].id}/check-in`,{barcode},matron),402);
  let paymentCount = 0;
  const receipts = new Set();
  for (const [index, booking] of bookings.entries()) {
    const amount = index + 1;
    for (const paymentAmount of [amount,20 - amount]) {
      const payment = expectStatus(await post('/payments',{bookingId:booking.id,amount:paymentAmount,method:'cash',idempotencyKey:randomUUID()},matron),201);
      assert.equal(payment.status,'pending','Matron recording must still require explicit verification');
      expectStatus(await post(`/payments/${payment.paymentId}/verify`,{status:'verified'},matron),200);
      const approved = db.prepare('SELECT status,verified_by_user_id,verified_at FROM payments WHERE id=?').get(payment.paymentId);
      assert.equal(approved.status,'verified');
      assert.equal(approved.verified_by_user_id,2);
      const approval = db.prepare("SELECT actor_user_id,details FROM audit_logs WHERE action='payment-verified' AND entity_id=?").get(payment.paymentId);
      assert.equal(approval.actor_user_id,2);
      assert.equal(JSON.parse(approval.details).approvingRole,'matron');
      assert.equal(JSON.parse(approval.details).approvedAt,approved.verified_at);
      expectStatus(await post(`/payments/${payment.paymentId}/verify`,{status:'verified'},matron),400);
      assert.equal(db.prepare('SELECT count(*) AS n FROM receipts WHERE payment_id=?').get(payment.paymentId).n,1);
      const receipt = expectStatus(await request('/receipts/' + payment.paymentId,{token:matron}),200).receipt;
      assert.equal(receipt.bookingId,booking.id);
      assert.equal(receipt.amount,paymentAmount);
      assert.equal(receipt.guestName,booking.guest_name);
      receipts.add(receipt.receiptNumber);
      paymentCount++;
      await new Promise(resolve => setTimeout(resolve,10));
    }
    const confirmation = expectStatus(await request(`/bookings/${booking.id}/confirmation`),200);
    assert.equal(confirmation.balance,0);
    await setClock(child,now + index * 60000);
    if (index === 0) expectStatus(await post(`/bookings/${booking.id}/check-in`,{barcode:wrongBarcode},matron),409);
    expectStatus(await post(`/bookings/${booking.id}/check-in`,{barcode},matron),200);
    assert.equal(db.prepare("SELECT count(*) AS n FROM bookings WHERE room_id=? AND status='checked-in'").get(roomId).n,index + 1);
  }
  assert.equal(receipts.size,10);
  assert.equal(db.prepare('SELECT count(DISTINCT checked_in_at) AS n FROM bookings WHERE room_id=?').get(roomId).n,5);
  assert.equal(db.prepare('SELECT count(DISTINCT paid_at) AS n FROM payments').get().n,paymentCount);
  const second = bookings[1];
  expectStatus(await post(`/bookings/${second.id}/check-out`,{barcode},matron),200);
  let beds = bedsIn(expectStatus(await request('/dashboard'),200))[0].beds;
  assert.deepEqual(beds.map(b => b.status),['occupied','cleaning','occupied','occupied','occupied']);
  expectStatus(await post(`/rooms/${roomId}/mark-cleaned`,{bedNumber:1},matron),409);
  assert.equal(bedsIn(expectStatus(await request(range),200)).length,0);
  expectStatus(await post(`/rooms/${roomId}/mark-cleaned`,{bedNumber:2},matron),200);
  assert.deepEqual(bedsIn(expectStatus(await request(range),200)).map(r => r.bedNumber),[2]);

  const next = expectStatus(await book(2,'Next guest on the cleaned bed',matron),201);
  await setClock(child, now + 10 * 60000);
  const fourth = bookings[3];
  expectStatus(await post(`/bookings/${fourth.id}/check-out`,{barcode},matron),200);
  const departures = db.prepare("SELECT checked_out_at FROM bookings WHERE id IN (?,?)").all(second.id,fourth.id);
  assert.equal(new Set(departures.map(row => row.checked_out_at)).size,2);
  assert.equal(db.prepare('SELECT status FROM bookings WHERE id=?').get(next.bookingId).status,'expected');
  assert.deepEqual(bedsIn(expectStatus(await request('/dashboard'),200))[0].beds.map(b => b.status),
    ['occupied','reserved','occupied','cleaning','occupied']);

  const dates = db.prepare('SELECT min(date(paid_at)) AS first, max(date(paid_at)) AS last FROM payments').get();
  const query = '?' + new URLSearchParams({period:'custom',from:dates.first,to:dates.last});
  const summary = expectStatus(await request('/admin/summary'),200);
  assert.equal(summary.incomeVerified,100);
  const preview = expectStatus(await request('/admin/pastel-export/preview' + query),200);
  assert.equal(preview.totalVerified,'100.00');
  assert.equal(preview.paymentCount,10);
  assert.equal(preview.clientCount,5);
  const cfg = expectStatus(await request('/admin/pastel-export/configuration',{method:'PUT',
    body:{revision:0,settings:syntheticAccounting()}}),200);
  expectStatus(await post('/admin/pastel-export/configuration/confirm',{revision:cfg.revision,confirmed:true}),200);
  const exported = expectStatus(await request('/admin/pastel-export/download' + query),200);
  assert.equal(exported.totalVerified,'100.00');
  assert.match(Buffer.from(exported.contentBase64,'base64').toString('ascii'),/Synthetic Dorm Guest/);
  assert.equal(db.prepare("SELECT count(*) AS n FROM audit_logs WHERE action='check-in'").get().n,5);
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('legacy whole-room reservations block overlapping beds and retain whole-room checkout', async () => {
  const legacyRoomId = expectStatus(await post('/admin/rooms',{number:'Synthetic-Legacy',bedType:'Dormitory'}),201).id;
  const legacyId = expectStatus(await book(undefined,'Legacy dormitory guest',manager,legacyRoomId),201).bookingId;
  expectStatus(await request('/admin/rooms/' + legacyRoomId,{method:'PUT',body:{
    number:'Synthetic-Legacy',bedType:'Dormitory',bedCount:5,bedPrice:20}}),200);
  assert.equal(db.prepare('SELECT bed_number FROM bookings WHERE id=?').get(legacyId).bed_number,null);
  expectStatus(await book(1,'Blocked by whole-room reservation',matron,legacyRoomId),409);
  const key = expectStatus(await post('/admin/room-key-barcodes/' + legacyRoomId,{}),200).barcode;
  const payment = expectStatus(await post('/payments',{bookingId:legacyId,amount:99,method:'cash',idempotencyKey:randomUUID()},matron),201);
  if (payment.status === 'pending') expectStatus(await post(`/payments/${payment.paymentId}/verify`,{status:'verified'}),200);
  expectStatus(await post(`/bookings/${legacyId}/check-in`,{barcode:key},matron),200);
  expectStatus(await book(3,'Blocked by whole-room occupancy',manager,legacyRoomId),409);
  expectStatus(await post(`/bookings/${legacyId}/check-out`,{barcode:key},matron),200);
  expectStatus(await book(3,'Blocked by whole-room cleaning',manager,legacyRoomId),409);
  expectStatus(await post(`/rooms/${legacyRoomId}/mark-cleaned`,{},matron),200);
  expectStatus(await book(3,'Available after legacy checkout',manager,legacyRoomId),201);
});


test('room-type rename revalidates dormitory configuration committed by another server before its write lock',async()=>{
  const room=expectStatus(await post('/admin/rooms',{number:'Synthetic-Race',bedType:'dorm'}),201).id;
  const type=db.prepare("SELECT id FROM room_types WHERE name='dorm'").get();assert.ok(type);
  companion=spawn(process.execPath,['src/server.js'],{cwd:BACKEND_DIR,env:{...fixtureEnv,PORT:'4199'},stdio:['ignore','pipe','pipe']});
  let output='';companion.stdout.on('data',d=>output+=d);companion.stderr.on('data',d=>output+=d);
  for(let i=0;i<100;i++){if(companion.exitCode!==null)throw Error('Companion server failed');if(output.includes('"event":"listening"'))break;await new Promise(r=>setTimeout(r,100));}
  assert.match(output,/"event":"listening"/);
  const id=randomUUID();let committedStatus;
  const completed=m=>{if(m?.type==='room-type-race-completed'&&m.id===id)committedStatus=m.status;};child.on('message',completed);
  try{
    await new Promise((resolve,reject)=>{const timer=setTimeout(()=>{child.off('message',listener);reject(Error('Race arm acknowledgement timed out'));},5000);function listener(m){if(m?.type==='room-type-race-armed'&&m.id===id){clearTimeout(timer);child.off('message',listener);resolve();}}child.on('message',listener);child.send({type:'arm-room-type-race',id,roomId:room,url:'http://127.0.0.1:4199/api/admin/rooms/'+room,token:manager,profile:{number:'Synthetic-Race',bedType:'dorm',bedCount:5,bedPrice:20}});});
    const before=db.prepare("SELECT count(*) AS n FROM audit_logs WHERE action='update-room-type' AND entity_id=?").get(type.id).n;
    const response=await request('/admin/room-types/'+type.id,{method:'PUT',body:{name:'Private-Race',price:99}});
    assert.equal(committedStatus,200,'The independent HTTP writer must commit before the rename lock');
    assert.equal(response.status,409,'A newly configured dormitory must not be renamed to a private type');
    assert.equal(response.body.message,'Configured dormitory rooms must retain the Dormitory type.');
    assert.deepEqual({...db.prepare('SELECT bed_type,dormitory_bed_count,dormitory_bed_price FROM rooms WHERE id=?').get(room)},{bed_type:'dorm',dormitory_bed_count:5,dormitory_bed_price:20});
    assert.equal(db.prepare('SELECT name FROM room_types WHERE id=?').get(type.id).name,'dorm');
    assert.equal(db.prepare("SELECT count(*) AS n FROM audit_logs WHERE action='update-room-type' AND entity_id=?").get(type.id).n,before);
    expectStatus(await request('/admin/room-types/'+type.id,{method:'PUT',token:matron,body:{name:'dorm',price:99}}),403);
    expectStatus(await request('/admin/room-types/'+type.id,{method:'PUT',token:'',body:{name:'dorm',price:99}}),401);
    const missing=await request('/admin/room-types/999999',{method:'PUT',body:{name:'Missing-Type',price:99}});expectStatus(missing,404);assert.equal(missing.body.message,'Room type not found.');
    const duplicate=await request('/admin/room-types/'+type.id,{method:'PUT',body:{name:'Dormitory',price:99}});expectStatus(duplicate,400);assert.deepEqual(duplicate.body.errors.name._errors,['Room type name already exists.']);
    const success=await request('/admin/room-types/'+type.id,{method:'PUT',body:{name:'dorm',price:99}});expectStatus(success,200);assert.equal(success.body.message,'Room type updated.');
    const event=db.prepare("SELECT actor_user_id,details FROM audit_logs WHERE action='update-room-type' AND entity_id=? ORDER BY id DESC LIMIT 1").get(type.id);assert.equal(event.actor_user_id,1);assert.equal(JSON.parse(event.details).old.name,'dorm');assert.deepEqual(JSON.parse(event.details).new,{name:'dorm',price:99});
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
  }finally{child.off('message',completed);}
});
