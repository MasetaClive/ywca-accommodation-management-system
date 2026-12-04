import {stripVTControlCharacters} from 'node:util';
import fs from 'node:fs';import path from 'node:path';import {DatabaseSync} from 'node:sqlite';import {spawn} from 'node:child_process';import {once} from 'node:events';import {createHash} from 'node:crypto';import {fileURLToPath} from 'node:url';
import {createIsolatedDbEnv,assertIsolated,cleanupIsolatedDb,BACKEND_DIR} from '../backend/tests/helpers/db-isolation.mjs';
const frontend=fileURLToPath(new URL('../',import.meta.url));
const barcodeMode=process.argv.includes('--barcodes');
const roomKeysEnabled=barcodeMode||process.argv.includes('--room-keys');
if(process.env.YWCA_OPERATIONAL_DB_PATH||process.env.YWCA_VERIFIED_SCHEMA_DB)throw Error('Operational database/schema access is forbidden in release browser tests');
const iso=createIsolatedDbEnv('browser-e2e');const children=[];
const fixtureEnv={...process.env,ACCOMMO_DB_PATH:iso.dbPath,ACCOMMO_DEPLOYMENT:'local',ACCOMMO_HOST:'127.0.0.1',PORT:'4297',JWT_SECRET:'synthetic-e2e-signing-secret-only-4297',ADMIN_EMAIL:'manager@e2e.test',ADMIN_PASSWORD:'Synthetic-Manager-4297!',MATRON_EMAIL:'matron@e2e.test',MATRON_PASSWORD:'Synthetic-Matron-4297!',ACCOMMO_ENABLE_STAFF_AUDIT_SCHEMA:'1',ACCOMMO_ENABLE_ROOM_KEYS_SCHEMA:roomKeysEnabled?'1':'0',ACCOMMO_ENABLE_SHIFT_POSTING_SCHEMA:'1',ACCOMMO_ENABLE_SHIFT_JOURNAL_SCHEMA:'0',ACCOMMO_ENABLE_CUSTOMER_TYPES_SCHEMA:'1',ACCOMMO_ENABLE_CUSTOMER_RECONCILIATION_SCHEMA:'1',DOTENV_CONFIG_PATH:path.join(iso.tempDir,'unused.env')};
function launch(args,cwd,env){const p=spawn(process.execPath,args,{cwd,env,stdio:['ignore','pipe','pipe',...(args[0]==='../e2e/backend-worker.mjs'?['ipc']:[])]});children.push(p);let logs='';p.stdout.on('data',d=>logs+=d);p.stderr.on('data',d=>logs+=d);return {p,logs:()=>logs};}
async function ready(url,child){
 for(let i=0;i<150;i++){
  if(child.p.exitCode!==null)throw Error('Isolated server failed: '+child.logs());
  const output=stripVTControlCharacters(child.logs());
  const bound=url.includes(':4297/')?output.split('\n').some(line=>{try{const event=JSON.parse(line);return event.event==='listening'&&event.pid===child.p.pid&&event.host==='127.0.0.1'&&Number(event.port)===4297;}catch{return false;}}):output.includes('http://127.0.0.1:5297');
  if(bound){try{if((await fetch(url)).ok)return;}catch{}}
  await new Promise(r=>setTimeout(r,100));
 }
 throw Error('Isolated server readiness or ownership check timed out');
}
let exit=1;let closeFixture;
try{
 assertIsolated(fixtureEnv);
 Object.assign(process.env,fixtureEnv);
 const {db,initializeDatabase,closeDatabase}=await import('../backend/src/db.js');
 closeFixture=closeDatabase;initializeDatabase(fixtureEnv);const {initializeStaffAudit}=await import('../backend/src/auth.js'),{initializeAccountingSchema}=await import('../backend/src/accounting/schema.js'),{initializeCustomerTypes}=await import('../backend/src/customer-types.js'),{initializeReconciliation}=await import('../backend/src/reconciliation.js');initializeStaffAudit(db);initializeAccountingSchema(db);initializeCustomerTypes(db);initializeReconciliation(db);
 const now=new Date(Date.now()-86400000).toISOString();
 const c=Number(db.prepare("INSERT INTO clients(name,first_name,surname,created_at) VALUES('Synthetic Legacy','Synthetic','Legacy',?)").run(now).lastInsertRowid);
 db.prepare(`INSERT INTO bookings(id,room_id,client_id,guest_name,source,expected_nights,status,check_in_expected_at,checked_in_at,created_at,booking_number,total_amount,required_amount,policy_snapshot) VALUES(20,4,?,'Synthetic Legacy','manual',1,'checked-in',?,?,?,'BKG-E2E-LEGACY',25,25,'{"mode":"full"}')`).run(c,now,now,now);
 db.prepare("UPDATE rooms SET status='occupied',current_booking_id=20 WHERE id=4").run();
 db.prepare("INSERT INTO payments(booking_id,amount,method,paid_at,created_by_user_id,status,verified_at) VALUES(20,25,'cash',?,1,'verified',?)").run(now,now);
 db.prepare("INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,details,created_at) VALUES(1,'check-in','booking',20,?,?)").run(JSON.stringify({paid:25,required:25,exception:false}),now);
 closeDatabase();closeFixture=null;
 const server=launch(['../e2e/backend-worker.mjs'],BACKEND_DIR,fixtureEnv);await ready('http://127.0.0.1:4297/api/health',server);
 const vite=launch(['node_modules/vite/bin/vite.js','--config','vite.e2e.config.mjs'],frontend,fixtureEnv);await ready('http://127.0.0.1:5297',vite);
 fs.mkdirSync(path.join(frontend,'test-results'),{recursive:true});
 fs.writeFileSync(path.join(frontend,'test-results/isolation.json'),JSON.stringify({testDatabase:iso.dbPath,schemaOnly:true,backend:'127.0.0.1:4297',frontend:'127.0.0.1:5297',isolatedSchemaInitializedFromSource:true},null,2));
 const tests=spawn(process.execPath,['node_modules/@playwright/test/cli.js','test',...(barcodeMode?['--config=playwright.barcode.config.mjs']:[]),...process.argv.slice(2).filter(x=>x!=='--barcodes'&&x!=='--room-keys')],{cwd:frontend,env:{...fixtureEnv,YWCA_E2E_DB:iso.dbPath},stdio:'inherit'});exit=await new Promise((resolve,reject)=>{tests.once('error',reject);tests.once('exit',resolve);});
}finally{
 if(closeFixture)closeFixture();
 for(const p of children.reverse())if(p.exitCode===null){const done=once(p,'exit');if(p.connected){p.send({type:'close-browser-fixture'});}else{p.kill();}await done;}
 await cleanupIsolatedDb(iso);
}

process.exitCode=exit;


