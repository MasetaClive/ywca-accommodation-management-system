import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from './helpers/graceful-spawn.mjs';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { createIsolatedDbEnv, fingerprintLiveDb, assertLiveDbUnchanged, cleanupIsolatedDb, BACKEND_DIR } from './helpers/db-isolation.mjs';
import { createAccountingService } from '../src/accounting/service.js';
import { sage50 } from '../src/accounting/adapters/sage50.js';
import { sage200 } from '../src/accounting/adapters/sage200.js';
import { accountingSchemaReady } from '../src/accounting/schema.js';

const iso=createIsolatedDbEnv('end-of-shift'), snapshot=fingerprintLiveDb();
let server, db, manager, matron, shiftId, batchId, bookingId, service, managerUser, verifiedIds=[];
const base='http://127.0.0.1:4118/api';
async function api(path,body,token=matron) {
  const response=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
  return {status:response.status,body:await response.json()};
}
before(async () => {
  let output='';
  server=spawn(process.execPath,['src/server.js'],{cwd:BACKEND_DIR,env:{...process.env,ACCOMMO_DB_PATH:iso.dbPath,ACCOMMO_ENABLE_SHIFT_POSTING_SCHEMA:'1',PORT:'4118',JWT_SECRET:'isolated-shift-secret-123456'},stdio:['ignore','pipe','pipe']});
  server.stdout.on('data',d=>output+=d); server.stderr.on('data',d=>output+=d);
  server.on('error',error=>{output+=error.message;});
  let ready=false;
  for(let n=0;n<300;n++) { if(server.exitCode!==null) throw Error(output); try {if((await fetch(base+'/health')).ok){ready=true;break;}}catch{} await new Promise(r=>setTimeout(r,100)); }
  assert.ok(ready,output);
  manager=(await api('/auth/login',{email:'manager@accommo.local',password:'ChangeMe123!'},'')).body.token;
  matron=(await api('/auth/login',{email:'matron@accommo.local',password:'ChangeMe123!'},'')).body.token;
  db=new DatabaseSync(iso.dbPath); db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000');
  service=createAccountingService(db,fn=>{db.exec('BEGIN IMMEDIATE');try{const result=fn();db.exec('COMMIT');return result;}catch(e){db.exec('ROLLBACK');throw e;}});
  managerUser={sub:db.prepare("SELECT id FROM users WHERE role='manager'").get().id,role:'manager'};
  const rooms=(await api('/dashboard')).body.rooms;
  bookingId=(await api('/bookings',{roomId:rooms[0].id,guestName:'Isolated Shift Customer',source:'manual',expectedNights:1})).body.bookingId;
});
after(async()=>{
  db?.close();
  if(server?.exitCode===null){const exited=once(server,'exit');server.kill();await exited;}
  assertLiveDbUnchanged(snapshot);await cleanupIsolatedDb(iso);
});
async function payment(amount,method='cash',verified=true,token=matron) {
  const result=await api('/payments',{bookingId,amount,method,...(method==='cash'?{}:{reference:'ISOLATED-POP'})},token);
  assert.equal(result.status,201);
  if(verified)assert.equal((await api('/payments/'+result.body.paymentId+'/verify',{status:'verified'},manager)).status,200);
  return result.body.paymentId;
}
test('explicit shift actions save actual boundaries and enforce staff ownership',async()=>{
  const result=await api('/end-of-shift/shifts/start',{started_at:'2000-01-01T00:00:00Z',staff_user_id:managerUser.sub});
  assert.equal(result.status,200);shiftId=result.body.shift.id;
  assert.notEqual(result.body.shift.started_at,'2000-01-01T00:00:00Z');assert.equal(result.body.shift.ended_at,null);
  assert.equal((await api('/end-of-shift/shifts/start',{})).status,409);
  assert.equal((await api('/end-of-shift/shifts/'+shiftId,undefined,manager)).status,403);
  assert.equal((await api('/end-of-shift/shifts/'+shiftId+'/end',{},manager)).status,403);
  assert.equal((await api('/end-of-shift',undefined,'')).status,401);
  assert.equal((await api('/end-of-shift/batches',{shiftId,product:'sage50'})).status,409);
  assert.equal((await api('/end-of-shift/batches',{shiftId,product:'__proto__'})).status,400);
});
test('backend selects staff-specific payments and excludes pending, voided and outside-shift payments',async()=>{
  verifiedIds=[await payment(10.10),await payment(20.20,'zipit'),await payment(30.30,'bank_transfer')];
  await payment(5.50,'cash',false);
  const voided=await payment(40);assert.equal((await api('/payments/'+voided+'/void',{reason:'Isolated test void'},manager)).status,200);
  await payment(99,'cash',true,manager);
  const outside=await payment(77);db.prepare("UPDATE payments SET paid_at='2000-01-01T00:00:00.000Z' WHERE id=?").run(outside);
  const result=await api('/end-of-shift/shifts/'+shiftId);
  assert.deepEqual(result.body.totals,{cash:10.1,zipit:20.2,bank_transfer:30.3,other:0,grand:60.6});
  assert.equal(result.body.pending.length,1);assert.equal(result.body.pending[0].amount,5.5);
  assert.equal(result.body.payments.length,5);
  assert.equal((await api('/end-of-shift/shifts/'+shiftId+'/end',{})).status,200);
  assert.equal((await api('/end-of-shift/shifts/'+shiftId+'/end',{})).status,409);
});
test('durable reservations prevent duplicate and cross-adapter batches and ignore frontend totals',async()=>{
  const results=await Promise.all([
    api('/end-of-shift/batches',{shiftId,product:'sage50',total:999999,paymentIds:[999]}),
    api('/end-of-shift/batches',{shiftId,product:'sage200',total:1}),
  ]);
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
  batchId=results.find(r=>r.status===200).body.batch.id;
  assert.equal(db.prepare('SELECT total_cents FROM accounting_batches WHERE id=?').get(batchId).total_cents,6060);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM accounting_payment_postings').get().n,3);
  assert.equal((await api('/end-of-shift/batches',{shiftId,product:'sage50'})).status,409);
  assert.equal((await api('/end-of-shift/batches',{shiftId,product:'sage200'})).status,409);
  assert.equal((await api('/end-of-shift/shifts/'+shiftId)).body.totals.grand,0);
  assert.equal((await api('/end-of-shift/batches/'+batchId)).body.payments.length,3);
  const secondConnection=new DatabaseSync(iso.dbPath);
  try {
    assert.throws(()=>secondConnection.prepare("INSERT INTO accounting_payment_postings (payment_id,batch_id,amount_cents,method,status) VALUES (?,?,100,'cash','reserved')").run(verifiedIds[0],batchId),/UNIQUE/);
  } finally { secondConnection.close(); }
});
test('authorization is manager-only and real Sage submission remains disabled',async()=>{
  assert.equal((await api('/end-of-shift/batches/'+batchId+'/authorize',{})).status,403);
  assert.equal((await api('/end-of-shift/batches/'+batchId+'/submit',{})).status,403);
  assert.equal((await api('/end-of-shift/batches/'+batchId+'/authorize',{},manager)).status,200);
  assert.equal((await api('/end-of-shift/batches/'+batchId+'/submit',{},manager)).status,503);
  assert.equal(db.prepare('SELECT status FROM accounting_batches WHERE id=?').get(batchId).status,'authorized');
  assert.equal(sage50.enabled,false);assert.equal(sage200.enabled,false);
  assert.equal(sage50.prepare({id:1,total_cents:100}).format,null);
  assert.equal(sage200.prepare({id:1,total_cents:100}).exportEnabled,false);
});
test('simulated uncertain result retains claims, audit history and prevents resend',async()=>{
  const outcome=await service.submit(batchId,managerUser,{enabled:true,post:async()=>{throw Error('simulated transport interruption');}});
  assert.equal(outcome.status,'uncertain');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM accounting_payment_postings WHERE status=?').get('uncertain').n,3);
  let attempts=0;
  await assert.rejects(service.submit(batchId,managerUser,{enabled:true,post:async()=>{attempts++;}}),/cannot be resent/);
  assert.equal(attempts,0);
  assert.equal((await api('/end-of-shift/batches',{shiftId,product:'sage200'})).status,409);
  assert.ok(db.prepare("SELECT id FROM audit_logs WHERE action='accounting-uncertain' AND entity_id=?").get(batchId));
});
test('simulated failed posting retains claims; successful simulated posting stores accounting reference',async()=>{
  async function newBatch() {
    const start=await api('/end-of-shift/shifts/start',{});const sid=start.body.shift.id;
    await payment(1);await api('/end-of-shift/shifts/'+sid+'/end',{});
    const prepared=await api('/end-of-shift/batches',{shiftId:sid,product:'sage200'});
    assert.equal(prepared.status,200);const bid=prepared.body.batch.id;
    await api('/end-of-shift/batches/'+bid+'/authorize',{},manager);return {bid,sid};
  }
  const failed=await newBatch();
  assert.equal((await service.submit(failed.bid,managerUser,{enabled:true,post:async()=>({status:'failed',error:'Simulated documented rejection'})})).status,'failed');
  assert.equal((await api('/end-of-shift/batches',{shiftId:failed.sid,product:'sage50'})).status,409);
  const success=await newBatch();
  assert.equal((await service.submit(success.bid,managerUser,{enabled:true,post:async()=>({status:'posted',reference:'SIMULATED-ONLY-001'})})).status,'posted');
  assert.equal(db.prepare('SELECT accounting_reference FROM accounting_payment_postings WHERE batch_id=?').get(success.bid).accounting_reference,'SIMULATED-ONLY-001');
  await assert.rejects(service.submit(success.bid,managerUser,{enabled:true,post:async()=>({status:'posted'})}),/cannot be resent/);
});
test('void after batch preparation prevents authorization and submission without changing payment rules',async()=>{
  const start=await api('/end-of-shift/shifts/start',{}), sid=start.body.shift.id;
  const pid=await payment(2);await api('/end-of-shift/shifts/'+sid+'/end',{});
  const prepared=await api('/end-of-shift/batches',{shiftId:sid,product:'sage50'});const bid=prepared.body.batch.id;
  await api('/payments/'+pid+'/void',{reason:'Isolated posting validation'},manager);
  assert.equal((await api('/end-of-shift/batches/'+bid+'/authorize',{},manager)).status,409);
  assert.equal(db.prepare('SELECT status FROM accounting_batches WHERE id=?').get(bid).status,'prepared');
  assert.ok(db.prepare('SELECT payment_id FROM accounting_payment_postings WHERE payment_id=?').get(pid));
});

test('interrupted submitting batches cannot be resent and keep cross-adapter reservations',async()=>{
  const start=await api('/end-of-shift/shifts/start',{}),sid=start.body.shift.id;
  await payment(3);await api('/end-of-shift/shifts/'+sid+'/end',{});
  const prepared=await api('/end-of-shift/batches',{shiftId:sid,product:'sage50'}),bid=prepared.body.batch.id;
  await api('/end-of-shift/batches/'+bid+'/authorize',{},manager);
  // Simulate durable state left by a process interruption after transmission began.
  db.prepare("UPDATE accounting_batches SET status='submitting' WHERE id=?").run(bid);
  db.prepare("UPDATE accounting_payment_postings SET status='submitting' WHERE batch_id=?").run(bid);
  let attempts=0;
  await assert.rejects(service.submit(bid,managerUser,{enabled:true,post:async()=>{attempts++;}}),/cannot be resent/);
  assert.equal(attempts,0);
  assert.equal((await api('/end-of-shift/batches',{shiftId:sid,product:'sage200'})).status,409);
});

test('missing accounting schema is detected without automatically creating tables',()=>{
  const empty=new DatabaseSync(':memory:');
  try { assert.equal(accountingSchemaReady(empty),false);assert.equal(empty.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table'").get().n,0); }
  finally { empty.close(); }
});
