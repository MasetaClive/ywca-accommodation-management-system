import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {DatabaseSync} from 'node:sqlite';
import {spawn} from './helpers/graceful-spawn.mjs';
import {createIsolatedDbEnv,assertIsolated,cleanupIsolatedDb,BACKEND_DIR} from './helpers/db-isolation.mjs';
const iso=createIsolatedDbEnv('students');
const password=randomBytes(24).toString('hex'),secret=randomBytes(48).toString('hex');
const servers=[],bases=['http://127.0.0.1:4206/api','http://127.0.0.1:4207/api'];
const now=Date.now(),start=new Date(now-3600000).toISOString(),end=new Date(now+23*3600000).toISOString();
const dates={checkInExpectedAt:start,checkOutExpectedAt:end};
let db,manager,matron,roomId,privateRoom,studentsType;
async function api(path,{body,token=manager,method=body===undefined?'GET':'POST',worker=0}={}){
 const r=await fetch(bases[worker]+path,{method,signal:AbortSignal.timeout(8000),headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:body===undefined?undefined:JSON.stringify(body)});
 return {status:r.status,body:await r.json()};
}
const ok=(r,status=200)=>{assert.equal(r.status,status,JSON.stringify(r.body));return r.body;};
const post=(path,body,token=manager,worker=0)=>api(path,{body,token,worker});
const bedBookings=()=>db.prepare('SELECT id,bed_number AS bedNumber,guest_name AS guestName FROM bookings WHERE room_id=? ORDER BY bed_number').all(roomId);
const availability=async()=>ok(await api('/availability?'+new URLSearchParams({start,end}))).rooms.filter(r=>r.id===roomId);
before(async()=>{
 const env={...process.env,ACCOMMO_DB_PATH:iso.dbPath,ACCOMMO_DEPLOYMENT:'local',ACCOMMO_HOST:'127.0.0.1',JWT_SECRET:secret,ADMIN_EMAIL:'manager@students.synthetic.test',ADMIN_PASSWORD:password,MATRON_EMAIL:'matron@students.synthetic.test',MATRON_PASSWORD:password,ACCOMMO_ENABLE_STAFF_AUDIT_SCHEMA:'1',ACCOMMO_ENABLE_ROOM_KEYS_SCHEMA:'1',ACCOMMO_ENABLE_CUSTOMER_TYPES_SCHEMA:'1'};
 assertIsolated(env);
 for(let index=0;index<2;index++){
  let output='';const child=spawn(process.execPath,['src/server.js'],{cwd:BACKEND_DIR,env:{...env,PORT:String(4206+index)},stdio:['ignore','pipe','pipe']});servers.push(child);child.stdout.on('data',d=>output+=d);child.stderr.on('data',d=>output+=d);
  for(let attempt=0;attempt<100;attempt++){if(child.exitCode!==null)throw Error('Isolated Students server exited');if(output.split('\n').some(line=>{try{const e=JSON.parse(line);return e.event==='listening'&&e.pid===child.pid&&e.port===4206+index;}catch{return false;}}))break;await new Promise(r=>setTimeout(r,100));}
  assert.match(output,/"event":"listening"/);
 }
 manager=ok(await post('/auth/login',{email:'manager@students.synthetic.test',password},'' )).token;
 matron=ok(await post('/auth/login',{email:'matron@students.synthetic.test',password},'' )).token;
 db=new DatabaseSync(iso.dbPath);db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000');
 privateRoom=ok(await api('/dashboard')).rooms[0];
 studentsType=db.prepare("SELECT id,price FROM room_types WHERE name='Students'").get();
});
after(async()=>{db?.close();for(const child of servers){if(child.exitCode===null){const done=once(child,'exit');child.kill();await done;}}await cleanupIsolatedDb(iso);});

test('Students inherits its existing dorm catalog rate and reuses Manager-only explicit bed configuration',async()=>{
 assert.ok(studentsType,'Students profile must be available without changing existing profiles');
 assert.equal(studentsType.price,db.prepare("SELECT price FROM room_types WHERE name='dorm'").get().price);
 assert.equal(db.prepare("SELECT count(*) AS n FROM rooms WHERE lower(trim(bed_type))='students'").get().n,0,'Startup must not convert rooms');
 roomId=ok(await post('/admin/rooms',{number:'Synthetic-Students',bedType:'Students',bedCount:3,bedPrice:12.35}),201).id;
 ok(await api('/admin/rooms/'+roomId,{method:'PUT',token:matron,body:{number:'Synthetic-Students',bedType:'Students',bedCount:4,bedPrice:12.35}}),403);
 ok(await api('/admin/room-types/'+studentsType.id,{method:'PUT',body:{name:'Private Students',price:studentsType.price}}),409);
 const beds=await availability();assert.deepEqual(beds.map(r=>[r.bedNumber,r.total]),[[1,12.35],[2,12.35],[3,12.35]]);
 ok(await post('/bookings',{roomId,bedNumber:4,guestName:'Synthetic invalid bed',source:'manual',...dates},matron),400);
 ok(await post('/bookings',{roomId:privateRoom.id,bedNumber:1,guestName:'Synthetic private bed',source:'manual',...dates},matron),400);
});

test('Students reservations contend across two writers while payments keys checkout and cleaning stay per bed',async()=>{
 const book=(bedNumber,guestName,worker)=>post('/bookings',{roomId,bedNumber,guestName,source:'manual',...dates},matron,worker);
 const results=await Promise.all([book(1,'Synthetic Student A',0),book(1,'Synthetic Student A contender',1),book(2,'Synthetic Student B',1),book(3,'Synthetic Student C',0)]);
 assert.equal(results.filter(r=>r.status===201).length,3);assert.equal(results.filter(r=>r.status===409).length,1);
 assert.equal((await availability()).length,0);
 const bookings=bedBookings();assert.deepEqual(bookings.map(b=>b.bedNumber),[1,2,3]);
 const key=ok(await post('/admin/room-key-barcodes/'+roomId,{})).barcode;
 const wrong=ok(await post('/admin/room-key-barcodes/'+privateRoom.id,{})).barcode;
 ok(await post('/admin/room-key-barcodes/'+roomId,{},matron),403);
 ok(await post('/bookings/'+bookings[0].id+'/check-in',{barcode:key},matron),402);
 const receipts=new Set();
 for(const [index,booking] of bookings.entries()){
  const payment=ok(await post('/payments',{bookingId:booking.id,amount:12.35,method:'cash',idempotencyKey:randomUUID()},matron,index%2),201);
  assert.equal(payment.status,'pending');ok(await post('/payments/'+payment.paymentId+'/verify',{status:'verified'},matron,(index+1)%2));
  const receipt=ok(await api('/receipts/'+payment.paymentId,{token:matron})).receipt;assert.equal(receipt.bookingId,booking.id);assert.equal(receipt.amount,12.35);receipts.add(receipt.receiptNumber);
  ok(await post('/payments/'+payment.paymentId+'/verify',{status:'verified'},manager),400);
  assert.equal(db.prepare('SELECT count(*) AS n FROM receipts WHERE payment_id=?').get(payment.paymentId).n,1);
  if(index===0)ok(await post('/bookings/'+booking.id+'/check-in',{barcode:wrong},matron),409);
  ok(await post('/bookings/'+booking.id+'/check-in',{barcode:key},matron,index%2));
 }
 assert.equal(receipts.size,3);assert.equal(db.prepare("SELECT count(*) AS n FROM bookings WHERE room_id=? AND status='checked-in'").get(roomId).n,3);
 const departed=bookings[1];ok(await post('/bookings/'+departed.id+'/check-out',{barcode:key},matron,1));
 let room=ok(await api('/dashboard')).rooms.find(r=>r.id===roomId);assert.deepEqual(room.beds.map(b=>b.status),['occupied','cleaning','occupied']);
 ok(await post('/rooms/'+roomId+'/mark-cleaned',{bedNumber:1},matron),409);
 assert.equal((await availability()).length,0);
 ok(await post('/rooms/'+roomId+'/mark-cleaned',{bedNumber:2},matron));
 assert.deepEqual((await availability()).map(b=>b.bedNumber),[2]);
 ok(await book(2,'Synthetic next Student B',1),201);
 assert.equal(db.prepare('SELECT count(*) AS n FROM room_key_barcodes WHERE room_id=? AND active=1').get(roomId).n,1);
 room=ok(await api('/dashboard')).rooms.find(r=>r.id===roomId);assert.deepEqual(room.beds.map(b=>b.status),['occupied','reserved','occupied']);
 const privateBooking=ok(await post('/bookings',{roomId:privateRoom.id,guestName:'Synthetic private compatibility',source:'manual',...dates}),201);
 const privateAmount=db.prepare('SELECT total_amount AS total FROM bookings WHERE id=?').get(privateBooking.bookingId).total;
 const payment=ok(await post('/payments',{bookingId:privateBooking.bookingId,amount:privateAmount,method:'cash',idempotencyKey:randomUUID()}),201);ok(await post('/payments/'+payment.paymentId+'/verify',{status:'verified'}));
 ok(await post('/bookings/'+privateBooking.bookingId+'/check-in',{barcode:wrong}));ok(await post('/bookings/'+privateBooking.bookingId+'/check-out',{barcode:wrong}));
 assert.equal(db.prepare('SELECT is_clean FROM rooms WHERE id=?').get(privateRoom.id).is_clean,0);
 const expectedCents=3705+Math.round(privateAmount*100),summary=ok(await api('/admin/summary'));assert.equal(Math.round(summary.incomeVerified*100),expectedCents);
 const paid=db.prepare('SELECT paid_at FROM payments').all().map(p=>new Date(Date.parse(p.paid_at)+7200000).toISOString().slice(0,10)).sort();
 const preview=ok(await api('/admin/pastel-export/preview?'+new URLSearchParams({period:'custom',from:paid[0],to:paid.at(-1)})));assert.equal(preview.totalVerified,(expectedCents/100).toFixed(2));assert.equal(preview.paymentCount,4);
 assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
});
