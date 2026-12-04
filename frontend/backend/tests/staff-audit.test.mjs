import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from './helpers/graceful-spawn.mjs';
import {once} from 'node:events';
import {DatabaseSync} from 'node:sqlite';
import {createIsolatedDbEnv,assertIsolated,fingerprintLiveDb,assertLiveDbUnchanged,cleanupIsolatedDb,BACKEND_DIR} from './helpers/db-isolation.mjs';
const iso=createIsolatedDbEnv('staff-audit'), snapshot=fingerprintLiveDb();
let child,db,manager,staff,id;
const base='http://127.0.0.1:4129/api';
async function api(path,method='GET',body,token=manager) {
  const r=await fetch(base+path,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:body===undefined?undefined:JSON.stringify(body)});
  return {status:r.status,data:await r.json().catch(()=>({}))};
}
const login=(email,password)=>api('/auth/login','POST',{email,password},'');
before(async()=>{
  assertIsolated();
  child=spawn(process.execPath,['src/server.js'],{cwd:BACKEND_DIR,env:{...process.env,ACCOMMO_DB_PATH:iso.dbPath,PORT:'4129',JWT_SECRET:'staff-isolated-test-secret',ACCOMMO_ENABLE_STAFF_AUDIT_SCHEMA:'1'},stdio:'ignore'});
  for(let i=0;i<300;i++){try{if((await api('/health')).status===200)break;}catch{} await new Promise(r=>setTimeout(r,100));}
  manager=(await login('manager@accommo.local','ChangeMe123!')).data.token;assert.ok(manager);
  db=new DatabaseSync(iso.dbPath);
});
after(async()=>{db?.close();if(child?.exitCode===null){const done=once(child,'exit');child.kill();await done;}assertLiveDbUnchanged(snapshot);await cleanupIsolatedDb(iso);});
test('manager creates unique staff, records last login, and blocks matron administration/export',async()=>{
  const body={name:'=Isolated Staff',email:'staff@example.test',role:'matron',password:'Test-staff-only-99'};
  const created=await api('/admin/users','POST',body);assert.equal(created.status,201);id=created.data.id;
  assert.equal((await api('/admin/users','POST',{...body,email:'STAFF@example.test'})).status,400);
  staff=(await login(body.email,body.password)).data.token;assert.ok(staff);
  assert.equal((await api('/admin/users','POST',body,staff)).status,403);
  assert.equal((await api('/admin/audit-logs/export','GET',undefined,staff)).status,403);
  assert.equal((await api('/admin/audit-logs','GET',undefined,'')).status,401);
  assert.ok((await api('/admin/users')).data.users.find(u=>u.id===id).lastLogin);
  assert.equal((await login('untrusted@example.test','not-a-password')).status,401);
  assert.equal(db.prepare('SELECT email FROM login_events ORDER BY id DESC LIMIT 1').get().email,'[unknown]');
});
test('reset, role change, disable and reactivate do not revive stale sessions',async()=>{
  assert.equal((await api('/admin/users/'+id+'/reset-password','PUT',{password:'Test-staff-reset-99'})).status,200);
  assert.equal((await api('/dashboard','GET',undefined,staff)).status,401);
  staff=(await login('staff@example.test','Test-staff-reset-99')).data.token;
  assert.equal((await api('/admin/users/'+id,'PUT',{name:'=Isolated Staff',email:'staff@example.test',role:'manager'})).status,200);
  assert.equal((await api('/admin/users','GET',undefined,staff)).status,403);
  staff=(await login('staff@example.test','Test-staff-reset-99')).data.token;
  assert.equal((await api('/admin/users/'+id+'/disable','PUT',{})).status,200);
  assert.equal((await login('staff@example.test','Test-staff-reset-99')).status,403);
  assert.equal((await api('/admin/users/'+id+'/enable','PUT',{})).status,200);
  assert.equal((await api('/admin/users','GET',undefined,staff)).status,401);
});
test('logout, expiry and password change are audited and invalidate access',async()=>{
  staff=(await login('staff@example.test','Test-staff-reset-99')).data.token;
  assert.equal((await api('/auth/logout','POST',undefined,staff)).status,200);
  assert.equal((await api('/dashboard','GET',undefined,staff)).status,401);
  staff=(await login('staff@example.test','Test-staff-reset-99')).data.token;
  db.prepare("UPDATE staff_sessions SET expires_at='2000-01-01T00:00:00.000Z' WHERE user_id=?").run(id);
  assert.equal((await api('/dashboard','GET',undefined,staff)).status,401);
  staff=(await login('staff@example.test','Test-staff-reset-99')).data.token;
  assert.equal((await api('/auth/password','PUT',{currentPassword:'Test-staff-reset-99',password:'Test-staff-changed-99'},staff)).status,200);
  assert.equal((await api('/dashboard','GET',undefined,staff)).status,401);
  for(const action of ['logout','session-expired','change-password']) assert.equal(db.prepare('SELECT count(*) n FROM audit_logs WHERE action=? AND actor_user_id=?').get(action,id).n,1);
});
test('audit filters and safe CSV; last manager and audit rollback protected',async()=>{
  const page=(await api('/admin/audit-logs?employee='+id+'&action=logout&entityType=user&entityId='+id)).data.logs;
  assert.equal(page.length,1);assert.equal(page[0].outcome,'success');assert.equal(page[0].details,undefined);
  const csv=(await api('/admin/audit-logs/export?employee='+id)).data.content;
  assert.match(csv,/Africa\/Harare/);assert.ok(csv.includes("'=Isolated Staff"));assert.ok(!csv.includes('Test-staff'));
  assert.throws(()=>db.exec('DELETE FROM audit_logs'),/append-only/);
  assert.equal((await api('/admin/users/'+id+'/disable','PUT',{})).status,200);
  assert.equal((await api('/admin/users/1','PUT',{name:'Manager',email:'manager@accommo.local',role:'matron'})).status,409);
  db.exec("CREATE TRIGGER isolated_audit_fail BEFORE INSERT ON audit_logs WHEN NEW.action='create-user' BEGIN SELECT RAISE(ABORT,'test failure'); END");
  try {assert.equal((await api('/admin/users','POST',{name:'Rollback',email:'rollback@example.test',role:'matron',password:'Test-staff-only-99'})).status,500);}
  finally {db.exec('DROP TRIGGER isolated_audit_fail');}
  assert.equal(db.prepare("SELECT id FROM users WHERE email='rollback@example.test'").get(),undefined);
});
test('receipt and verification are rolled back together when the audit insert fails',async()=>{
  const booking=await api('/bookings','POST',{roomId:1,guestName:'Synthetic Audit Fixture',source:'manual',expectedNights:1});
  assert.equal(booking.status,201);
  const payment=await api('/payments','POST',{bookingId:booking.data.bookingId,amount:50,method:'cash'});
  assert.equal(payment.status,201);
  const pid=payment.data.paymentId;
  db.exec("CREATE TRIGGER isolated_receipt_audit_fail BEFORE INSERT ON audit_logs WHEN NEW.action='issue-receipt' BEGIN SELECT RAISE(ABORT,'test failure'); END");
  try {assert.equal((await api('/payments/'+pid+'/verify','POST',{status:'verified'})).status,500);}
  finally {db.exec('DROP TRIGGER isolated_receipt_audit_fail');}
  assert.equal(db.prepare('SELECT status FROM payments WHERE id=?').get(pid).status,'pending');
  assert.equal(db.prepare('SELECT id FROM receipts WHERE payment_id=?').get(pid),undefined);
  assert.equal((await api('/payments/'+pid+'/verify','POST',{status:'verified'})).status,200);
  const row=db.prepare("SELECT details FROM audit_logs WHERE action='issue-receipt' ORDER BY id DESC LIMIT 1").get();
  assert.equal(JSON.parse(row.details).paymentId,pid);
  assert.equal(db.prepare("SELECT 1 FROM audit_logs WHERE details LIKE '%Synthetic Audit Fixture%'").get(),undefined);
});
