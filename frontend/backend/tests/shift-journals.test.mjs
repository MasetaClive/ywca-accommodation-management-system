import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from './helpers/graceful-spawn.mjs';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { createIsolatedDbEnv,assertIsolated,fingerprintLiveDb,assertLiveDbUnchanged,cleanupIsolatedDb,BACKEND_DIR } from './helpers/db-isolation.mjs';
import { formatSage50Csv, csv } from '../src/accounting/adapters/sage50-csv.js';
import { sage200 } from '../src/accounting/adapters/sage200.js';
const iso=createIsolatedDbEnv('shift-journals'),snapshot=fingerprintLiveDb();
const configPath=path.join(iso.tempDir,'isolated-test-layout.json'),base='http://127.0.0.1:4125/api';
let server,db,manager,matron,shiftId,batchId,bookingId,pendingId;
async function api(p,body,token=matron) {
  const r=await fetch(base+p,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
  return {status:r.status,body:await r.json()};
}
before(async()=>{
  assertIsolated();let output='';
  server=spawn(process.execPath,['src/server.js'],{cwd:BACKEND_DIR,env:{...process.env,ACCOMMO_DB_PATH:iso.dbPath,ACCOMMO_ENABLE_SHIFT_POSTING_SCHEMA:'1',ACCOMMO_ENABLE_SHIFT_JOURNAL_SCHEMA:'1',ACCOMMO_SAGE50_CONFIG_PATH:configPath,PORT:'4125',JWT_SECRET:'isolated-journal-secret-123456'},stdio:['ignore','pipe','pipe']});
  server.stdout.on('data',d=>output+=d);server.stderr.on('data',d=>output+=d);
  let ready=false;
  for(let i=0;i<300;i++){if(server.exitCode!==null)throw Error(output);try{if((await fetch(base+'/health')).ok){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,100));}
  assert.ok(ready,output);
  manager=(await api('/auth/login',{email:'manager@accommo.local',password:'ChangeMe123!'},'')).body.token;
  matron=(await api('/auth/login',{email:'matron@accommo.local',password:'ChangeMe123!'},'')).body.token;
  db=new DatabaseSync(iso.dbPath);db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000');
  bookingId=(await api('/bookings',{roomId:1,guestName:'Isolated Journal Guest',source:'manual',expectedNights:1})).body.bookingId;
});
after(async()=>{db?.close();if(server?.exitCode===null){const exited=once(server,'exit');server.kill();await exited;}assertLiveDbUnchanged(snapshot);await cleanupIsolatedDb(iso);});
async function payment(amount,method='cash',verified=true,reference='TEST-REFERENCE') {
  const p=await api('/payments',{bookingId,amount,method,reference});assert.equal(p.status,201);
  if(verified)assert.equal((await api('/payments/'+p.body.paymentId+'/verify',{status:'verified'},manager)).status,200);
  return p.body.paymentId;
}
const journal=(id=shiftId,token=manager)=>api('/end-of-shift/journals/'+id,undefined,token);
test('closing own shift automatically prepares balanced entries and durable exclusions, not user totals',async()=>{
  shiftId=(await api('/end-of-shift/shifts/start',{})).body.shift.id;
  await payment(10.10);await payment(20.20,'zipit');await payment(30.30,'bank_transfer');
  pendingId=await payment(4,'cash',false);
  const voided=await payment(5);await api('/payments/'+voided+'/void',{reason:'Isolated journal void'},manager);
  for(const state of ['reserved','posted']) {
    const pid=await payment(3),now=new Date().toISOString();
    const bid=Number(db.prepare("INSERT INTO accounting_batches (shift_id,product,status,total_cents,created_by_user_id,created_at,updated_at) VALUES (?,'sage200',?,300,2,?,?)").run(shiftId,state==='posted'?'posted':'prepared',now,now).lastInsertRowid);
    db.prepare('INSERT INTO accounting_payment_postings (payment_id,batch_id,amount_cents,method,status) VALUES (?,?,300,?,?)').run(pid,bid,'cash',state);
  }
  assert.equal((await api('/end-of-shift/shifts/'+shiftId+'/end',{},manager)).status,403);
  const ended=await api('/end-of-shift/shifts/'+shiftId+'/end',{ended_at:'2000-01-01',total:1,paymentIds:[999]});
  assert.equal(ended.status,200);assert.notEqual(ended.body.shift.ended_at,'2000-01-01');assert.equal(ended.body.journal.status,'prepared');batchId=ended.body.journal.batch_id;
  const {report}= (await journal()).body;
  assert.equal(report.payments.length,3);assert.equal(report.entries.length,6);assert.equal(report.excluded.length,4);
  assert.equal(report.debitCents,6060);assert.equal(report.creditCents,6060);assert.equal(report.totalCents,6060);assert.equal(report.currency,'USD');
  assert.ok(report.excluded.some(p=>p.reason==='Pending verification'));assert.ok(report.excluded.some(p=>p.reason==='Voided payment'));
  assert.ok(report.excluded.some(p=>p.reason==='Previously posted'));assert.ok(report.excluded.some(p=>p.reason.startsWith('Reserved')));
  assert.ok(report.entries.every(e=>e.account===null));assert.ok(report.errors.length>0);
  assert.equal((await api('/end-of-shift',undefined,manager)).body.journals[0].shift_id,shiftId);
});
test('repeated concurrent End Shift calls retain one journal, original end time and the same batch/reservations',async()=>{
  const end=db.prepare('SELECT ended_at FROM staff_shifts WHERE id=?').get(shiftId).ended_at;
  const before=db.prepare('SELECT count(*) AS n FROM accounting_batches').get().n;
  const results=await Promise.all([1,2,3].map(()=>api('/end-of-shift/shifts/'+shiftId+'/end',{})));
  assert.ok(results.every(r=>r.status===200 && r.body.journal.batch_id===batchId));
  assert.equal(db.prepare('SELECT count(*) AS n FROM accounting_shift_journals').get().n,1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM accounting_batches').get().n,before);
  assert.equal(db.prepare('SELECT ended_at FROM staff_shifts WHERE id=?').get(shiftId).ended_at,end);
  assert.equal(db.prepare('SELECT count(*) AS n FROM accounting_payment_postings WHERE batch_id=?').get(batchId).n,3);
  assert.equal((await api('/end-of-shift/batches',{shiftId,product:'sage200'})).status,409);
});
test('manager authorization is required for approval, refresh and downloads, including direct requests',async()=>{
  for(const token of ['',matron]) {
    const expected=token?403:401;
    assert.equal((await api('/end-of-shift/journals/'+shiftId+'/approve',{},token)).status,expected);
    assert.equal((await api('/end-of-shift/journals/'+shiftId+'/refresh',{},token)).status,expected);
    assert.equal((await api('/end-of-shift/journals/'+shiftId+'/download',undefined,token)).status,expected);
  }
  assert.equal((await api('/end-of-shift/journals/'+shiftId+'/download',undefined,manager)).status,409);
  assert.equal((await api('/end-of-shift/journals/'+shiftId+'/approve',{},manager)).status,200);
  assert.equal((await api('/end-of-shift/journals/'+shiftId+'/download?format=pastel',undefined,manager)).status,409);
});
test('repeat internal downloads are labelled, formula-safe, audited and never post or reserve again',async()=>{
  const counts=()=>['accounting_batches','accounting_payment_postings'].map(t=>db.prepare(`SELECT count(*) AS n FROM ${t}`).get().n);
  const before=counts();
  const a=await api('/end-of-shift/journals/'+shiftId+'/download',undefined,manager),b=await api('/end-of-shift/journals/'+shiftId+'/download',undefined,manager);
  assert.equal(a.status,200);assert.equal(a.body.content,b.body.content);assert.match(a.body.content,/NOT FOR PASTEL IMPORT/);assert.match(a.body.filename,new RegExp('shift-'+shiftId+'-YWCA-SHIFT-'+shiftId));
  assert.match(csv([['=1+1']]),/'=1\+1/);
  assert.deepEqual(counts(),before);assert.equal(db.prepare('SELECT status FROM accounting_batches WHERE id=?').get(batchId).status,'authorized');
  const audits=db.prepare("SELECT actor_user_id,created_at,details FROM audit_logs WHERE action='journal-downloaded' AND entity_id=?").all(shiftId);
  assert.equal(audits.length,2);assert.ok(audits.every(a=>a.actor_user_id===1 && a.created_at && JSON.parse(a.details).batchId===batchId));
});
test('late verification cannot be silently omitted: manager refresh updates the same batch and requires new approval',async()=>{
  await api('/payments/'+pendingId+'/verify',{status:'verified'},manager);
  assert.ok((await journal()).body.warnings.some(w=>w.includes('Additional verified')));
  const refreshed=await api('/end-of-shift/journals/'+shiftId+'/refresh',{},manager);assert.equal(refreshed.status,200);assert.equal(refreshed.body.journal.batch_id,batchId);
  assert.equal((await journal()).body.report.totalCents,6460);assert.equal((await journal()).body.journal.approved_at,null);
  assert.equal((await api('/end-of-shift/journals/'+shiftId+'/download',undefined,manager)).status,409);
});
test('synthetic confirmed layout and mappings enable CSV only after refresh and manager approval',async()=>{
  const mapping={debitAccount:'TEST-DEBIT',creditAccount:'TEST-CREDIT',taxCode:'TEST-TAX'};
  const config={enabled:true,layoutConfirmed:true,layoutReference:'ISOLATED TEST LAYOUT — not a Pastel specification',mappingsConfirmed:true,taxTreatmentConfirmed:true,currency:'USD',
    mappings:{cash:mapping,zipit:mapping,bank_transfer:mapping},delimiter:'comma',includeHeader:true,dateFormat:'YYYY-MM-DD',encoding:'utf8',columns:[{name:'Date',source:'date'},{name:'Account',source:'account'},{name:'Debit',source:'debit'},{name:'Credit',source:'credit'},{name:'Reference',source:'reference'},{name:'Journal',source:'journalReference'}]};
  writeFileSync(configPath,JSON.stringify(config));
  assert.equal((await api('/end-of-shift/journals/'+shiftId+'/download?format=pastel',undefined,manager)).status,409);
  await api('/end-of-shift/journals/'+shiftId+'/refresh',{},manager);
  const prepared=(await journal()).body;assert.deepEqual(prepared.report.errors,[]);
  assert.equal((await api('/end-of-shift/journals/'+shiftId+'/approve',{},manager)).status,200);
  const file=await api('/end-of-shift/journals/'+shiftId+'/download?format=pastel',undefined,manager);assert.equal(file.status,200);assert.match(file.body.content,/TEST-DEBIT/);
  assert.equal(db.prepare('SELECT status FROM accounting_batches WHERE id=?').get(batchId).status,'authorized');
  assert.throws(()=>formatSage50Csv({...prepared.report,debitCents:1},config),/blocked/);
  assert.equal(sage200.enabled,false);
});
test('mapping refresh preserves captured currency and currency changes block export',async()=>{
  db.prepare("UPDATE settings SET value='ZAR' WHERE key='currency'").run();
  try {
    await api('/end-of-shift/journals/'+shiftId+'/refresh',{},manager);
    const value=(await journal()).body;assert.equal(value.report.currency,'USD');assert.ok(value.warnings.some(w=>w.includes('currency changed')));
    assert.equal((await api('/end-of-shift/journals/'+shiftId+'/download?format=pastel',undefined,manager)).status,409);
  } finally {db.prepare("UPDATE settings SET value='USD' WHERE key='currency'").run();}
  assert.equal((await api('/end-of-shift/journals/'+shiftId+'/approve',{},manager)).status,200);
});
test('failed or uncertain batches cannot be refreshed or exported and keep payment claims',async()=>{
  db.prepare("UPDATE accounting_batches SET status='uncertain' WHERE id=?").run(batchId);
  db.prepare("UPDATE accounting_payment_postings SET status='uncertain' WHERE batch_id=?").run(batchId);
  const count=db.prepare('SELECT count(*) AS n FROM accounting_payment_postings WHERE batch_id=?').get(batchId).n;
  const refreshed=await api('/end-of-shift/journals/'+shiftId+'/refresh',{},manager);assert.ok(refreshed.body.journal.error);
  assert.equal((await api('/end-of-shift/journals/'+shiftId+'/download?format=pastel',undefined,manager)).status,409);
  assert.equal(db.prepare('SELECT count(*) AS n FROM accounting_payment_postings WHERE batch_id=?').get(batchId).n,count);
});
test('preparation failure preserves ended shift, rolls back reservations and supports retry without duplicates',async()=>{
  const sid=(await api('/end-of-shift/shifts/start',{})).body.shift.id;await payment(2);
  db.exec("CREATE TRIGGER isolated_journal_failure BEFORE INSERT ON accounting_payment_postings BEGIN SELECT RAISE(ABORT,'Isolated failure'); END;");
  try {
    const ended=await api('/end-of-shift/shifts/'+sid+'/end',{});assert.equal(ended.status,200);assert.ok(ended.body.shift.ended_at);assert.equal(ended.body.journal.status,'error');
    assert.equal(db.prepare('SELECT count(*) AS n FROM accounting_batches WHERE shift_id=?').get(sid).n,0);
  } finally {db.exec('DROP TRIGGER isolated_journal_failure');}
  const retry=await api('/end-of-shift/journals/'+sid+'/refresh',{},manager);assert.equal(retry.body.journal.status,'prepared');
  assert.equal(db.prepare('SELECT count(*) AS n FROM accounting_batches WHERE shift_id=?').get(sid).n,1);
  assert.equal((await api('/end-of-shift/shifts/'+sid+'/end',{})).body.journal.batch_id,retry.body.journal.batch_id);
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
});
test('empty shifts have durable journals with no financial batch; pending-only shifts can be reconciled later',async()=>{
  const sid=(await api('/end-of-shift/shifts/start',{})).body.shift.id;
  const pid=await payment(1,'cash',false);
  const closed=await api('/end-of-shift/shifts/'+sid+'/end',{});assert.equal(closed.status,200);assert.equal(closed.body.journal.batch_id,null);
  const review=(await journal(sid)).body;assert.equal(review.report.totalCents,0);assert.equal(review.report.entries.length,0);assert.equal(review.report.excluded.length,1);
  await api('/payments/'+pid+'/verify',{status:'verified'},manager);
  const refreshed=await api('/end-of-shift/journals/'+sid+'/refresh',{},manager);assert.ok(refreshed.body.journal.batch_id);
  assert.equal(db.prepare('SELECT count(*) AS n FROM accounting_batches WHERE shift_id=?').get(sid).n,1);
});
test('void after journal approval blocks actual export and retains the payment reservation',async()=>{
  const sid=(await api('/end-of-shift/shifts/start',{})).body.shift.id;
  const pid=await payment(6);await api('/end-of-shift/shifts/'+sid+'/end',{});
  await api('/end-of-shift/journals/'+sid+'/approve',{},manager);
  await api('/payments/'+pid+'/void',{reason:'Isolated post-approval void'},manager);
  assert.equal((await api('/end-of-shift/journals/'+sid+'/download?format=pastel',undefined,manager)).status,409);
  assert.ok(db.prepare('SELECT payment_id FROM accounting_payment_postings WHERE payment_id=?').get(pid));
});
