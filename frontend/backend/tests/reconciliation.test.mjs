import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
import {mkdirSync,writeFileSync} from 'node:fs';
import {spawn} from './helpers/graceful-spawn.mjs';
import {createIsolatedDbEnv,cleanupIsolatedDb,BACKEND_DIR} from './helpers/db-isolation.mjs';
import {decimalCents,money} from '../src/money.js';
import {createCustomerReports} from '../src/customer-reports.js';
import {createReconciliation,initializeReconciliation} from '../src/reconciliation.js';
const iso=createIsolatedDbEnv('approved-reconciliation'),base='http://127.0.0.1:4211/api';
let child,db,manager,matron,booking,companyBooking,shift,reports,recon;
const user={sub:1,role:'manager'};
const tx=fn=>{db.exec('BEGIN IMMEDIATE');try{const r=fn();db.exec('COMMIT');return r;}catch(e){db.exec('ROLLBACK');throw e;}};
async function api(path,body,token=manager){const r=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});return {status:r.status,body:await r.json()};}
function pay(amount=4,extra={}) {const values={booking_id:booking,amount,method:'cash',paid_at:'2025-01-01T12:00:00.000Z',created_by_user_id:2,status:'verified',verified_at:'2025-01-02T00:00:00.000Z',...extra};const keys=Object.keys(values);return Number(db.prepare(`INSERT INTO payments(${keys.join(',')}) VALUES(${keys.map(()=>'?').join(',')})`).run(...Object.values(values)).lastInsertRowid);}
function approval(ids,kind='allocation',sid=shift,key=crypto.randomUUID()){return {shiftId:sid,paymentIds:ids,kind,reason:'Synthetic manager review',requestKey:key};}
before(async()=>{
 child=spawn(process.execPath,['src/server.js'],{cwd:BACKEND_DIR,env:{...process.env,ACCOMMO_DB_PATH:iso.dbPath,ACCOMMO_HOST:'127.0.0.1',ACCOMMO_DEPLOYMENT:'local',PORT:'4211',JWT_SECRET:'isolated-reconciliation-test-secret',ACCOMMO_ENABLE_CUSTOMER_TYPES_SCHEMA:'1',ACCOMMO_ENABLE_SHIFT_POSTING_SCHEMA:'1',ACCOMMO_ENABLE_CUSTOMER_RECONCILIATION_SCHEMA:'1',ACCOMMO_ENABLE_SHIFT_JOURNAL_SCHEMA:'0',ACCOMMO_ENABLE_ROOM_KEYS_SCHEMA:'0',ACCOMMO_ENABLE_STAFF_AUDIT_SCHEMA:'1'},stdio:['ignore','pipe','pipe']});
 let output='';child.stdout.on('data',b=>output+=b);child.stderr.on('data',b=>output+=b);
 for(let i=0;i<150;i++){if(child.exitCode!==null)throw Error(output);try{if((await fetch(base+'/health')).ok)break;}catch{}await new Promise(r=>setTimeout(r,100));}
 manager=(await api('/auth/login',{email:'manager@accommo.local',password:'ChangeMe123!'},'')).body.token;
 matron=(await api('/auth/login',{email:'matron@accommo.local',password:'ChangeMe123!'},'')).body.token;assert.ok(manager&&matron);
 db=new DatabaseSync(iso.dbPath);db.exec('PRAGMA foreign_keys=ON;PRAGMA busy_timeout=5000');
 const client=Number(db.prepare("INSERT INTO clients(name,first_name,surname,national_id,contact_number,nok_name,nok_contact,customer_type,physical_address,created_at) VALUES('Synthetic Guest','Synthetic','Guest','TEST-ID','0001','Kin','0002','individual','Test address','2025-01-01')").run().lastInsertRowid);
 const company=Number(db.prepare("INSERT INTO clients(name,company_name,contact_number,customer_type,vat_number,tin_number,physical_address,created_at) VALUES('Synthetic Company','Synthetic Company','0003','company','VAT','TIN','Company address','2025-01-01')").run().lastInsertRowid);
 const room=db.prepare('SELECT id FROM rooms LIMIT 1').get().id;
 const insert=db.prepare("INSERT INTO bookings(room_id,client_id,company_id,guest_name,source,expected_nights,status,check_in_expected_at,created_at,created_by_user_id) VALUES(?,?,?,'Synthetic Guest','manual',1,'expected','2025-01-01T12:00:00.000Z','2025-01-01T00:00:00.000Z',2)");
 booking=Number(insert.run(room,client,null).lastInsertRowid);companyBooking=Number(insert.run(room,client,company).lastInsertRowid);
 shift=Number(db.prepare("INSERT INTO staff_shifts(staff_user_id,started_at,ended_at) VALUES(2,'2025-01-01T08:00:00.000Z','2025-01-01T16:00:00.000Z')").run().lastInsertRowid);
 reports=createCustomerReports(db,tx);recon=createReconciliation(db,tx);tx(()=>reports.prepare(shift,user));
});
after(async()=>{db?.close();if(child?.exitCode===null){const done=once(child,'exit');child.kill();await done;}await cleanupIsolatedDb(iso);});

test('exact monetary contract rejects precision/invalids and preserves cents and range',()=>{
 for(const v of [0,-1,NaN,Infinity,'bad',1.005,'90071992547409.92'])assert.throws(()=>decimalCents(v));
 for(const [v,n] of [['1.2300',123n],[1e-2,1n],['100000000.01',10000000001n]])assert.equal(decimalCents(v),n);
 assert.equal(money(decimalCents(.1)+decimalCents(.2)),'0.30');assert.equal(money(-123n),'-1.23');
});
test('all payment methods reject sub-cents at HTTP boundary; exact-cent payments stay pending',async()=>{
 for(const method of ['cash','zipit','bank_transfer']){
  assert.equal((await api('/payments',{bookingId:booking,amount:1.005,method,reference:'TEST'})).status,400);
  const r=await api('/payments',{bookingId:booking,amount:1.23,method,reference:'TEST'});assert.equal(r.status,201);assert.equal(db.prepare('SELECT status FROM payments WHERE id=?').get(r.body.paymentId).status,'pending');
 }
});
test('late verification queue and supplementary allocation preserve immutable original snapshot',()=>{
 const id=pay(),before=db.prepare('SELECT snapshot_json FROM customer_shift_reports WHERE shift_id=?').get(shift).snapshot_json;
 assert.ok(recon.queue(user).unresolved.some(p=>p.paymentId===id&&p.candidateShiftIds[0]===shift));
 const body=approval([id]),r=recon.approve(body,user);assert.deepEqual(recon.approve(body,user),{reportId:r.reportId,repeated:true});
 const a=recon.download(r.reportId,user),b=recon.download(r.reportId,user);assert.equal(a.content,b.content);assert.match(a.content,/4.00/);assert.match(a.filename,/REC-.*SUPPLEMENTARY/);
 assert.equal(db.prepare('SELECT snapshot_json FROM customer_shift_reports WHERE shift_id=?').get(shift).snapshot_json,before);
 assert.throws(()=>recon.approve(approval([id]),user),/already allocated/);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM accounting_payment_postings').get().n,0);
});
test('concurrent approvals serialize and globally allocate a payment once',async()=>{
 const id=pay(3);const results=await Promise.all([api('/end-of-shift/reconciliation',approval([id])),api('/end-of-shift/reconciliation',approval([id]))]);assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM customer_reconciliation_members WHERE payment_id=? AND direction=1').get(id).n,1);
});
test('unassigned/outside-time, unrelated owner and ambiguous intervals fail closed',()=>{
 const outside=pay(7,{paid_at:'2000-01-01T00:00:00.000Z'}),other=pay(8,{created_by_user_id:1});
 assert.deepEqual(recon.queue(user).unresolved.find(p=>p.paymentId===outside).candidateShiftIds,[]);
 for(const id of [outside,other])assert.throws(()=>recon.approve(approval([id]),user),/exactly one closed shift/);
 const id=pay();const duplicate=Number(db.prepare("INSERT INTO staff_shifts(staff_user_id,started_at,ended_at) VALUES(2,'2025-01-01T09:00:00.000Z','2025-01-01T15:00:00.000Z')").run().lastInsertRowid);
 assert.throws(()=>recon.approve(approval([id]),user),/exactly one/);db.prepare('DELETE FROM staff_shifts WHERE id=?').run(duplicate);
});
test('reversal after supplementary reporting requires explicit negative correction, never reallocation',()=>{
 const id=pay(6),r=recon.approve(approval([id]),user);db.prepare("UPDATE payments SET voided_at='2025-02-01' WHERE id=?").run(id);
 assert.throws(()=>recon.download(r.reportId,user),/explicit reversal/);const negative=recon.approve(approval([id],'reversal'),user);assert.match(recon.download(negative.reportId,user).content,/-6.00/);assert.doesNotThrow(()=>recon.download(r.reportId,user));
 assert.throws(()=>recon.approve(approval([id],'reversal'),user),/UNIQUE/);assert.throws(()=>recon.approve(approval([id]),user),/already allocated/);
 db.prepare("UPDATE payments SET voided_at=NULL WHERE id=?").run(id);assert.throws(()=>recon.download(r.reportId,user),/changed after/);db.prepare("UPDATE payments SET voided_at='2025-02-01' WHERE id=?").run(id);
});
test('reversal after original reporting preserves original bytes, records negative correction and permits historical release',()=>{
 const sid=Number(db.prepare("INSERT INTO staff_shifts(staff_user_id,started_at,ended_at) VALUES(2,'2024-01-01T08:00:00.000Z','2024-01-01T16:00:00.000Z')").run().lastInsertRowid);
 const id=pay(9,{paid_at:'2024-01-01T12:00:00.000Z'});tx(()=>reports.prepare(sid,user));const old=reports.download(sid,'individual',user).content;
 db.prepare("UPDATE payments SET voided_at='2025-02-01' WHERE id=?").run(id);assert.throws(()=>reports.download(sid,'individual',user),/reversed/);
 const correction=recon.approve(approval([id],'reversal',sid),user);assert.match(recon.download(correction.reportId,user).content,/-9.00/);assert.equal(reports.download(sid,'individual',user).content,old);
});
test('company v2 snapshots freeze guest fields; single booking payment not multiplied',()=>{
 const sid=Number(db.prepare("INSERT INTO staff_shifts(staff_user_id,started_at,ended_at) VALUES(2,'2023-01-01T08:00:00.000Z','2023-01-01T16:00:00.000Z')").run().lastInsertRowid);
 pay(12.34,{booking_id:companyBooking,paid_at:'2023-01-01T12:00:00.000Z'});const s=tx(()=>reports.prepare(sid,user));assert.equal(s.version,2);assert.equal(s.totals.company,'12.34');assert.equal(s.company.length,1);
 const csv=reports.download(sid,'company',user).content;assert.match(csv,/National ID/);assert.match(csv,/TEST-ID/);assert.match(csv,/0001/);
 db.prepare("UPDATE clients SET national_id='CHANGED' WHERE id=?").run(s.company[0].guestId);assert.equal(reports.download(sid,'company',user).content,csv);
});
test('legacy v1 company snapshots retain original layout without current-profile regeneration',()=>{
 const sid=Number(db.prepare("INSERT INTO staff_shifts(staff_user_id,started_at,ended_at) VALUES(2,'2022-01-01T08:00:00.000Z','2022-01-01T16:00:00.000Z')").run().lastInsertRowid);
 db.prepare('INSERT INTO customer_shift_reports VALUES(?,?,?,1)').run(sid,JSON.stringify({shiftId:sid,payments:[],individual:[],company:[{columns:['Old Co','Old Guest','Old Phone','VAT','TIN','Old address','5.00']}],totals:{company:'5.00',individual:'0.00'}}),'2022-01-01');
 const csv=reports.download(sid,'company',user).content;assert.match(csv,/Guest Name/);assert.doesNotMatch(csv,/CHANGED/);
});
test('historical precision exceptions detected without rounding or mutating ledger',()=>{const id=pay(1.005);assert.ok(recon.queue(user).precisionExceptions.some(p=>p.paymentId===id));assert.throws(()=>recon.approve(approval([id]),user),/sub-cent/);assert.equal(db.prepare('SELECT amount FROM payments WHERE id=?').get(id).amount,1.005);});
test('audit failure atomically rolls back approval, membership and retry key',()=>{
 const id=pay(5),body=approval([id]);db.exec("CREATE TEMP TRIGGER reject_reconciliation_audit BEFORE INSERT ON audit_logs WHEN NEW.action='approve-customer-reconciliation' BEGIN SELECT RAISE(ABORT,'synthetic audit failure');END;");
 assert.throws(()=>recon.approve(body,user),/synthetic audit failure/);assert.equal(db.prepare('SELECT COUNT(*) n FROM customer_reconciliation_members WHERE payment_id=?').get(id).n,0);db.exec('DROP TRIGGER reject_reconciliation_audit');assert.ok(recon.approve(body,user).reportId);
});
test('Manager-only queue, approval, history/download endpoints reject Matron and unauthenticated callers',async()=>{
 for(const token of [matron,''])for(const path of ['/end-of-shift/reconciliation','/end-of-shift/customer-report-history','/end-of-shift/reconciliation/1/download'])assert.equal((await api(path,undefined,token)).status,token?403:401);
 assert.equal((await api('/end-of-shift/reconciliation',approval([pay()]),matron)).status,403);
 assert.ok(recon.history(user).some(r=>r.action==='download-customer-reconciliation'&&r.actor_user_id===1));
});
test('append-only evidence, migration idempotency and foreign keys remain intact',()=>{initializeReconciliation(db);assert.throws(()=>db.exec('DELETE FROM customer_reconciliation_members'),/append-only/);assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);});

test('pending/voided requests, forged request reuse and duplicate memberships are rejected',()=>{
 const pending=pay(3,{status:'pending'});assert.throws(()=>recon.approve(approval([pending]),user),/not eligible/);
 const id=pay(2),body=approval([id]);recon.approve(body,user);assert.throws(()=>recon.approve({...body,reason:'Different reason'},user),/another approval/);
 assert.throws(()=>db.prepare('INSERT INTO customer_report_payments VALUES(?,?,?)').run(id,shift,booking),/already allocated/);
 assert.throws(()=>recon.approve(approval([id,id]),user),/Select payments/);
});
test('historical precision correction links reviewed replacement and retains original and void evidence',async()=>{
 const id=pay(1.005);assert.equal((await api('/payments/'+id+'/void',{reason:'Synthetic precision correction'})).status,200);
 const replacement=pay(1.01),body={paymentId:id,replacementPaymentId:replacement,reason:'Reviewed actual amount, not automatic rounding'};
 assert.equal((await api('/end-of-shift/precision-corrections',body,matron)).status,403);
 const result=await api('/end-of-shift/precision-corrections',body);assert.equal(result.status,200,JSON.stringify(result.body));
 assert.equal((await api('/end-of-shift/precision-corrections',body)).body.repeated,true);
 assert.equal(db.prepare('SELECT amount FROM payments WHERE id=?').get(id).amount,1.005);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM payment_voids WHERE payment_id=?').get(id).n,1);
 assert.ok(!recon.queue(user).precisionExceptions.some(p=>p.paymentId===id));
 assert.equal(db.prepare("SELECT COUNT(*) n FROM audit_logs WHERE action='correct-payment-precision' AND entity_id=?").get(id).n,1);
});

test('real browser: Manager approves supplement, previews/downloads and sees release history; legacy controls absent',async()=>{
 const {chromium,expect}=await import('@playwright/test'),{createServer}=await import('vite');
 const vite=await createServer({root:fileURLToPath(new URL('../../',import.meta.url)),configFile:false,cacheDir:iso.tempDir+'/vite-cache',server:{host:'127.0.0.1',port:4212,strictPort:true,proxy:{'/api':'http://127.0.0.1:4211'}}});
 let browser;
 try {
  await vite.listen();browser=await chromium.launch({channel:'msedge',headless:true});const context=await browser.newContext({acceptDownloads:true});
  await context.route('**/*',route=>new URL(route.request().url()).origin==='http://127.0.0.1:4212'?route.continue():route.abort());
  const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto('http://127.0.0.1:4212',{waitUntil:'domcontentloaded'});await page.locator('#email-input').fill('manager@accommo.local');await page.locator('#password-input').fill('ChangeMe123!');await page.getByRole('button',{name:'Sign In',exact:true}).click();await expect(page.locator('#customer-type')).toBeVisible();
  const id=pay(15.67);await page.getByRole('button',{name:/End of Shift/}).click();await expect(page.getByRole('heading',{name:'Manager reconciliation review'})).toBeVisible();
  await expect(page.getByRole('button',{name:'Prepare Batch',exact:true})).toHaveCount(0);await expect(page.locator('#sage-product')).toHaveCount(0);
  await page.locator('#reconciliation-reason').fill('Synthetic browser manager review');
  const row=page.getByText('Payment #'+id+' | Booking #',{exact:false}).locator('..');await row.getByRole('button',{name:'Approve supplementary allocation'}).click();
  await expect(page.getByRole('status')).toContainText('approved');
  const report=db.prepare('SELECT report_id FROM customer_reconciliation_members WHERE payment_id=?').get(id).report_id;
  const reportRow=page.getByText('REC-'+report+' | Original shift #',{exact:false});await reportRow.getByRole('button',{name:'Preview supplement'}).click();await expect(page.getByRole('heading',{name:'REC-'+report+' preview'})).toBeVisible();
  const file=page.waitForEvent('download');await reportRow.getByRole('button',{name:'Download supplementary CSV'}).click();const downloaded=await file;assert.match(downloaded.suggestedFilename(),/SUPPLEMENTARY-NOT-FOR-PASTEL/);
  mkdirSync('../examples',{recursive:true});await downloaded.saveAs('../examples/supplementary.csv');await page.screenshot({path:'../examples/reconciliation-browser.png',fullPage:true});
  await expect(page.getByRole('heading',{name:'Customer-report download history'})).toBeVisible();assert.deepEqual(errors,[]);await context.close();
 } finally {await browser?.close();await vite.close();}
});
