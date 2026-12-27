import { test,before,after } from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from './helpers/graceful-spawn.mjs';
import { once } from 'node:events';
import { initializeAccountingSchema } from '../src/accounting/schema.js';
import { createToken } from '../src/auth.js';
import { createIsolatedDbEnv,assertIsolated,fingerprintLiveDb,assertLiveDbUnchanged,cleanupIsolatedDb,BACKEND_DIR } from './helpers/db-isolation.mjs';

// Deliberately use booking 20: no request to booking 10 is made, even in fixtures.
const iso=createIsolatedDbEnv('pre-barcode-checkout'),snapshot=fingerprintLiveDb();
assertIsolated();
const {db,initializeDatabase}=await import('../src/db.js');
const base='http://127.0.0.1:4127/api',secret='pre-barcode-isolated-secret-123456';
let server,manager,matron,originalAudit,originalFinancial;
const now='2026-01-01T12:00:00.000Z';
const tables=['clients','payments','receipts','staff_shifts','accounting_batches','accounting_payment_postings','accounting_batch_events'];
const financial=()=>Object.fromEntries(tables.map(t=>[t,db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all()]));
async function api(path,body,token=manager) {
  const r=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
  return {status:r.status,body:await r.json().catch(()=>({}))};
}
before(async()=>{
  initializeDatabase({ADMIN_EMAIL:'manager@accommo.local',ADMIN_PASSWORD:'ChangeMe123!',MATRON_EMAIL:'matron@accommo.local',MATRON_PASSWORD:'ChangeMe123!'});
  initializeAccountingSchema(db);
  const cid=Number(db.prepare("INSERT INTO clients (name,first_name,surname,created_at) VALUES ('Isolated Checkout','Isolated','Checkout',?)").run(now).lastInsertRowid);
  for(const [id,room,status,actual] of [[20,2,'checked-in',now],[21,1,'checked-in',now],[22,3,'expected',null]]) {
    db.prepare(`INSERT INTO bookings (id,room_id,client_id,guest_name,source,expected_nights,status,check_in_expected_at,checked_in_at,created_at,booking_number,total_amount,required_amount,policy_snapshot)
      VALUES (?,?,?,'Isolated Checkout','manual',3,?,?,?,?,?,240,240,'{"mode":"full"}')`).run(id,room,cid,status,now,actual,now,'BKG-TEST-'+id);
    db.prepare('UPDATE rooms SET status=?,current_booking_id=? WHERE id=?').run(status==='checked-in'?'occupied':'check-in expected',id,room);
  }
  db.prepare("INSERT INTO payments (id,booking_id,amount,method,paid_at,created_by_user_id,status,verified_at) VALUES (15,20,240.16,'cash',?,1,'verified',?)").run(now,now);
  db.prepare("INSERT INTO receipts (receipt_number,payment_id,booking_id,created_at,created_by_user_id) VALUES ('RCP-TEST-000008',15,20,?,1)").run(now);
  const details=JSON.stringify({paid:240.16,required:240,exception:false});
  db.prepare("INSERT INTO audit_logs (actor_user_id,action,entity_type,entity_id,details,created_at) VALUES (1,'check-in','booking',20,?,?)").run(details,now);
  originalAudit=db.prepare("SELECT * FROM audit_logs WHERE action='check-in' AND entity_id=20").get();
  const shift=Number(db.prepare('INSERT INTO staff_shifts (staff_user_id,started_at,ended_at) VALUES (1,?,?)').run('2026-01-01T00:00:00Z','2026-01-02T00:00:00Z').lastInsertRowid);
  const batch=Number(db.prepare("INSERT INTO accounting_batches (shift_id,product,status,total_cents,created_by_user_id,created_at,updated_at) VALUES (?,'sage50','prepared',24016,1,?,?)").run(shift,now,now).lastInsertRowid);
  db.prepare("INSERT INTO accounting_payment_postings (payment_id,batch_id,amount_cents,method,status) VALUES (15,?,24016,'cash','reserved')").run(batch);
  originalFinancial=financial();
  let output='';
  server=spawn(process.execPath,['src/server.js'],{cwd:BACKEND_DIR,env:{...process.env,ACCOMMO_DB_PATH:iso.dbPath,PORT:'4127',JWT_SECRET:secret,
    ACCOMMO_ENABLE_ROOM_KEYS_SCHEMA:'0',ACCOMMO_ENABLE_SHIFT_POSTING_SCHEMA:'0',ACCOMMO_ENABLE_SHIFT_JOURNAL_SCHEMA:'0'},stdio:['ignore','pipe','pipe']});
  server.stdout.on('data',d=>output+=d);server.stderr.on('data',d=>output+=d);
  let ready=false;
  for(let i=0;i<300;i++){if(server.exitCode!==null)throw Error(output);try{if((await fetch(base+'/health')).ok){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,100));}
  assert.ok(ready,output);
  manager=(await api('/auth/login',{email:'manager@accommo.local',password:'ChangeMe123!'},'')).body.token;
  matron=(await api('/auth/login',{email:'matron@accommo.local',password:'ChangeMe123!'},'')).body.token;
});
after(async()=>{if(server?.exitCode===null){const exited=once(server,'exit');server.kill();await exited;}db.close();assertLiveDbUnchanged(snapshot);await cleanupIsolatedDb(iso);});
test('positively audited pre-barcode stay is eligible without any barcode schema',async()=>{
  assert.deepEqual((await api('/bookings/20/checkout-requirements')).body,{legacyCheckoutAllowed:true,preBarcodeCheckoutAllowed:true});
  assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name GLOB 'room_key_*'").get().n,0);
  assert.equal((await api('/room-key-scanning')).body.enabled,false);
  assert.equal((await api('/bookings/21/checkout-requirements')).status,503);
});
test('authentication and manager/matron roles remain mandatory',async()=>{
  assert.equal((await api('/bookings/20/check-out',{},'')).status,401);
  assert.equal((await api('/bookings/20/check-out',{},'invalid')).status,401);
  const wrongRole=createToken({id:1,role:'visitor'},secret);
  assert.equal((await api('/bookings/20/check-out',{},wrongRole)).status,403);
});
test('unverified, voided and insufficient payment reject checkout without changing occupancy',async()=>{
  for(const update of ["status='pending'","amount=239.99","voided_at='2026-01-02T00:00:00Z'"]) {
    db.exec('UPDATE payments SET '+update+' WHERE id=15');
    try {assert.equal((await api('/bookings/20/check-out',{})).status,402);}
    finally {db.prepare("UPDATE payments SET amount=240.16,status='verified',voided_at=NULL WHERE id=15").run();}
  }
  assert.equal(db.prepare('SELECT status FROM bookings WHERE id=20').get().status,'checked-in');
  // Legacy reversal-only evidence must block both requirements and actual checkout.
  const paymentBefore=db.prepare('SELECT * FROM payments WHERE id=15').get();
  const reversal=Number(db.prepare("INSERT INTO payment_voids(payment_id,reason,voided_by_user_id,created_at) VALUES(15,'Synthetic reversal-only evidence',1,?)").run(now).lastInsertRowid);
  try {
    assert.equal((await api('/bookings/20/checkout-requirements')).status,402);
    assert.equal((await api('/bookings/20/check-out',{},matron)).status,402);
    assert.deepEqual(db.prepare('SELECT * FROM payments WHERE id=15').get(),paymentBefore);
    assert.equal(db.prepare('SELECT current_booking_id FROM rooms WHERE id=2').get().current_booking_id,20);
    assert.equal(db.prepare("SELECT count(*) AS n FROM audit_logs WHERE action='check-out' AND entity_id=20").get().n,0);
  } finally {db.prepare('DELETE FROM payment_voids WHERE id=?').run(reversal);}
});
test('non-checked-in bookings and mismatching room assignments cannot check out',async()=>{
  assert.equal((await api('/bookings/22/check-out',{})).status,400);
  db.prepare('UPDATE rooms SET current_booking_id=21 WHERE id=2').run();
  try {assert.equal((await api('/bookings/20/check-out',{})).status,409);}
  finally {db.prepare('UPDATE rooms SET current_booking_id=20 WHERE id=2').run();}
});
test('an existing approved credit exception is honored, but request flags cannot create one',async()=>{
  db.prepare("UPDATE payments SET status='pending' WHERE id=15").run();
  try {
    assert.equal((await api('/bookings/20/check-out',{exception:true,paid:999999})).status,402);
    const exception=Number(db.prepare(`INSERT INTO credit_exceptions (booking_id,approved_by_user_id,reason,amount_paid,outstanding_balance,requirement_snapshot,created_at)
      VALUES (20,1,'Isolated existing approved credit',0,240,'{}',?)`).run(now).lastInsertRowid);
    try {
      assert.equal((await api('/bookings/20/checkout-requirements')).body.preBarcodeCheckoutAllowed,true);
      db.prepare('UPDATE credit_exceptions SET revoked_at=?,revoked_by_user_id=1,revocation_reason=? WHERE id=?').run(now,'Synthetic credit revocation',exception);
      assert.equal((await api('/bookings/20/checkout-requirements')).status,402);
      assert.equal((await api('/bookings/20/check-out',{},matron)).status,402);
      assert.equal(db.prepare('SELECT status FROM bookings WHERE id=20').get().status,'checked-in');
      assert.equal(db.prepare('SELECT current_booking_id FROM rooms WHERE id=2').get().current_booking_id,20);
    }
    finally {db.prepare('DELETE FROM credit_exceptions WHERE id=?').run(exception);}
  } finally {db.prepare("UPDATE payments SET status='verified' WHERE id=15").run();}
});
test('barcode-required evidence and partial barcode schema fail closed, including manager requests',async()=>{
  db.prepare('UPDATE audit_logs SET details=? WHERE id=?').run(JSON.stringify({paid:240.16,required:240,exception:false,roomKeyId:1}),originalAudit.id);
  try {assert.equal((await api('/bookings/20/check-out',{legacy:true})).status,503);}
  finally {db.prepare('UPDATE audit_logs SET details=? WHERE id=?').run(originalAudit.details,originalAudit.id);}
  db.exec('CREATE TABLE room_key_barcodes (id INTEGER PRIMARY KEY)');
  try {assert.equal((await api('/bookings/20/check-out',{})).status,503);}
  finally {db.exec('DROP TABLE room_key_barcodes');}
  const history=Number(db.prepare("INSERT INTO audit_logs (actor_user_id,action,entity_type,entity_id,details,created_at) VALUES (1,'room-key-assigned','room',2,'{}',?)").run(now).lastInsertRowid);
  try {assert.equal((await api('/bookings/20/check-out',{})).status,503);}
  finally {db.prepare('DELETE FROM audit_logs WHERE id=?').run(history);}
  assert.equal((await api('/bookings/20/check-out',{barcode:'not-verified'})).status,503);
});
test('missing/ambiguous evidence and changed original stay cannot be supplied by request flags',async()=>{
  const duplicate=Number(db.prepare("INSERT INTO audit_logs (actor_user_id,action,entity_type,entity_id,details,created_at) VALUES (1,'check-in','booking',20,?,?)").run(originalAudit.details,now).lastInsertRowid);
  try {assert.equal((await api('/bookings/20/check-out',{legacyCheckoutAllowed:true,checkedInAt:now})).status,503);}
  finally {db.prepare('DELETE FROM audit_logs WHERE id=?').run(duplicate);}
  assert.equal((await api('/bookings/21/check-out',{legacy:true,checkInAuditId:originalAudit.id})).status,503);
  db.prepare("UPDATE audit_logs SET details='malformed' WHERE id=?").run(originalAudit.id);
  try {assert.equal((await api('/bookings/20/check-out',{})).status,503);}
  finally {db.prepare('UPDATE audit_logs SET details=? WHERE id=?').run(originalAudit.details,originalAudit.id);}
});
test('a stay added after startup cannot join the compatibility snapshot',async()=>{
  db.prepare("UPDATE bookings SET status='checked-in',checked_in_at=? WHERE id=22").run(now);
  db.prepare("UPDATE rooms SET status='occupied',current_booking_id=22 WHERE id=3").run();
  db.prepare("INSERT INTO audit_logs (actor_user_id,action,entity_type,entity_id,details,created_at) VALUES (1,'check-in','booking',22,?,?)").run(originalAudit.details,now);
  assert.equal((await api('/bookings/22/check-out',{})).status,503);
});
test('audit failure rolls back booking, room and every financial record',async()=>{
  db.exec("CREATE TRIGGER isolated_pre_checkout_failure BEFORE INSERT ON audit_logs WHEN NEW.action='check-out' BEGIN SELECT RAISE(ABORT,'Isolated failure'); END;");
  try {assert.equal((await api('/bookings/20/check-out',{},matron)).status,500);}
  finally {db.exec('DROP TRIGGER isolated_pre_checkout_failure');}
  assert.equal(db.prepare('SELECT status FROM bookings WHERE id=20').get().status,'checked-in');
  assert.equal(db.prepare('SELECT current_booking_id FROM rooms WHERE id=2').get().current_booking_id,20);
  assert.deepEqual(financial(),originalFinancial);
});
test('authorized checkout succeeds exactly once, logs evidence and preserves unrelated records',async()=>{
  const unrelated=db.prepare('SELECT * FROM bookings WHERE id<>20 ORDER BY id').all(),rooms=db.prepare('SELECT * FROM rooms WHERE id<>2 ORDER BY id').all();
  const results=await Promise.all([1,2,3].map(()=>api('/bookings/20/check-out',{},matron)));
  assert.equal(results.filter(r=>r.status===200).length,1);assert.ok(results.filter(r=>r.status!==200).every(r=>[400,409].includes(r.status)));
  const room=db.prepare('SELECT * FROM rooms WHERE id=2').get();assert.equal(room.status,'cleaning');assert.equal(room.is_clean,0);assert.equal(room.current_booking_id,null);
  const audit=db.prepare("SELECT * FROM audit_logs WHERE action='check-out' AND entity_id=20").all();assert.equal(audit.length,1);assert.equal(audit[0].actor_user_id,2);
  const detail=JSON.parse(audit[0].details);assert.equal(detail.preBarcodeCheckout,true);assert.equal(detail.barcodeVerified,false);assert.equal(detail.checkInAuditId,originalAudit.id);
  assert.ok(db.prepare('SELECT checked_out_at FROM bookings WHERE id=20').get().checked_out_at);
  assert.deepEqual(financial(),originalFinancial);assert.deepEqual(db.prepare('SELECT * FROM bookings WHERE id<>20 ORDER BY id').all(),unrelated);assert.deepEqual(db.prepare('SELECT * FROM rooms WHERE id<>2 ORDER BY id').all(),rooms);
  assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name GLOB 'room_key_*'").get().n,0);
});
