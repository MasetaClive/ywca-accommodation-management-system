import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawn,execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {DatabaseSync} from 'node:sqlite';
import {initializeStaffAudit} from '../src/auth.js';
import {restrictFixtureDirectory} from './helpers/private-directory.mjs';
import {createIsolatedDbEnv,assertIsolated,fingerprintLiveDb,assertLiveDbUnchanged,cleanupIsolatedDb,BACKEND_DIR} from './helpers/db-isolation.mjs';

const iso=createIsolatedDbEnv('lan-deployment'), live=fingerprintLiveDb();
assertIsolated();
process.env.ACCOMMO_DEPLOYMENT='local';
const {db,initializeDatabase,runInTransaction}=await import('../src/db.js');
const testCert=process.env.YWCA_TEST_TLS_CERT || '';
const base=(testCert?'https':'http')+'://127.0.0.1:4131', dir=key=>path.join(iso.tempDir,key);
const backupDir=dir('backup'),frontendDir=dir('dist'),logDir=dir('logs'),stopFile=dir('stop');
let server,token;
async function get(route,options) {
  // CLI calls in this suite block the client long enough for idle sockets to expire.
  return fetch(base+route,{...options,headers:{...options?.headers,Connection:'close'}});
}
function maintenance(...args) {
  return JSON.parse(execFileSync(process.execPath,['scripts/sqlite-maintenance.mjs',...args],{cwd:BACKEND_DIR,encoding:'utf8',env:{...process.env,ACCOMMO_BACKUP_DIR:backupDir}}));
}
before(async()=>{
  restrictFixtureDirectory(iso.tempDir);
  initializeDatabase({ADMIN_EMAIL:'lan-test@example.test',ADMIN_PASSWORD:'Isolated-Lan-Manager-937',MATRON_EMAIL:'lan-staff@example.test',MATRON_PASSWORD:'Isolated-Lan-Matron-936'});
  runInTransaction(()=>initializeStaffAudit(db));
  for(const folder of [backupDir,frontendDir,logDir,path.join(frontendDir,'assets')]) fs.mkdirSync(folder);
  restrictFixtureDirectory(backupDir);
  fs.writeFileSync(path.join(frontendDir,'index.html'),'<!doctype html><title>YWCA Test Build</title><script src="/assets/test.js"></script>');
  fs.writeFileSync(path.join(frontendDir,'assets','test.js'),'console.log("fixture")');
  fs.writeFileSync(path.join(frontendDir,'private.txt'),'must not be served');
  const env={...process.env,PORT:'4131',ACCOMMO_DB_PATH:iso.dbPath,ACCOMMO_HOST:'127.0.0.1',JWT_SECRET:'isolated-lan-test-secret-32-bytes-long',
    ACCOMMO_ALLOW_HTTP:'1',ACCOMMO_ALLOW_LAN_HTTP:'0',ACCOMMO_TLS_CERT:testCert,ACCOMMO_TLS_KEY:process.env.YWCA_TEST_TLS_KEY || '',ACCOMMO_FRONTEND_DIR:frontendDir,
    ACCOMMO_BACKUP_DIR:backupDir,ACCOMMO_LOG_DIR:logDir,ACCOMMO_STOP_FILE:stopFile,
    ACCOMMO_ENABLE_ROOM_KEYS_SCHEMA:'0',ACCOMMO_ENABLE_SHIFT_POSTING_SCHEMA:'0',ACCOMMO_ENABLE_SHIFT_JOURNAL_SCHEMA:'0',ACCOMMO_ENABLE_STAFF_AUDIT_SCHEMA:'0'};
  let output='';
  assert.throws(()=>execFileSync(process.execPath,['scripts/run-lan.mjs'],{cwd:BACKEND_DIR,env:{...env,ACCOMMO_HOST:'0.0.0.0'},stdio:'pipe',timeout:5000}),error=>String(error.stderr).includes('approved private IPv4'));
  for(const [overrides,message] of [
    [{JWT_SECRET:'dev-secret-change-me'},'dedicated JWT_SECRET'],
    [{ACCOMMO_HOST:'192.168.50.20',ACCOMMO_TLS_CERT:'',ACCOMMO_TLS_KEY:''},'Cleartext LAN access']
  ]) assert.throws(()=>execFileSync(process.execPath,['scripts/run-lan.mjs'],{cwd:BACKEND_DIR,env:{...env,...overrides},stdio:'pipe',timeout:5000}),
    error=>String(error.stderr).includes(message));
  server=spawn(process.execPath,['scripts/run-lan.mjs'],{cwd:BACKEND_DIR,env,stdio:['ignore','pipe','pipe']});
  server.stdout.on('data',chunk=>output+=chunk);server.stderr.on('data',chunk=>output+=chunk);
  for(let i=0;i<250;i++){
    if(server.exitCode!==null) throw Error(output);
    try{if((await get('/api/health')).ok)return;}catch{}
    await new Promise(r=>setTimeout(r,100));
  }
  throw Error('LAN fixture startup timeout '+output);
});
after(async()=>{
  if(server?.exitCode===null){const exit=once(server,'exit');server.kill();await exit;}
  db.close();assertLiveDbUnchanged(live);await cleanupIsolatedDb(iso);
});
test('single-origin frontend and assets are public; reception API still requires staff authentication',async()=>{
  assert.match(await (await get('/')).text(),/YWCA Test Build/);
  assert.match((await get('/assets/test.js')).headers.get('cache-control'),/immutable/);
  assert.equal((await get('/private.txt')).status,404);
  assert.equal((await get('/api/dashboard')).status,401);
  const origin=await get('/api/health',{headers:{Origin:'https://untrusted.example'}});
  assert.equal(origin.headers.get('access-control-allow-origin'),null);
  assert.equal(origin.headers.get('cache-control'),'no-store');
  assert.ok(origin.headers.get('x-request-id'));
  const login=await get('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'lan-test@example.test',password:'Isolated-Lan-Manager-937'})});
  assert.equal(login.status,200);token=(await login.json()).token;
  const headers={Authorization:'Bearer '+token};
  assert.equal((await get('/api/dashboard',{headers})).status,200);
  assert.equal((await get('/api/nonexistent',{headers})).status,404);
  assert.equal((await (await get('/api/room-key-scanning',{headers})).json()).enabled,false);
  assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE name IN ('room_key_barcodes','accounting_shift_journals')").all().length,0);
});
test('online backup includes committed WAL data; staged recovery is verified, exclusive and clears sessions',async()=>{
  db.exec('PRAGMA wal_autocheckpoint=0');
  db.prepare("INSERT INTO settings (key,value) VALUES ('lan-backup-fixture','committed')").run();
  assert.ok(fs.statSync(iso.dbPath+'-wal').size>0);
  const snapshot=maintenance('backup',iso.dbPath,backupDir).path;
  const restored=dir('restore-stage.db');
  assert.equal(maintenance('stage',snapshot,restored).sessionsCleared,true);
  const copy=new DatabaseSync(restored,{readOnly:true});
  try{
    assert.equal(copy.prepare("SELECT value FROM settings WHERE key='lan-backup-fixture'").get().value,'committed');
    assert.equal(copy.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    assert.equal(copy.prepare('SELECT count(*) n FROM staff_sessions').get().n,0);
    assert.ok(db.prepare('SELECT count(*) n FROM staff_sessions').get().n>0);
  }finally{copy.close();}
  assert.throws(()=>execFileSync(process.execPath,['scripts/sqlite-maintenance.mjs','stage',snapshot,restored],{cwd:BACKEND_DIR,stdio:'pipe'}),error=>String(error.stderr).includes('nothing overwritten'));
  const result=await get('/api/backups/run',{method:'POST',headers:{Authorization:'Bearer '+token}});
  assert.equal(result.status,201);
  assert.ok(fs.existsSync(path.join(backupDir,(await result.json()).filename)));
});
test('backup readiness is manager-only, destination overrides are rejected and live restore stays offline',async()=>{
  const headers={Authorization:'Bearer '+token,'Content-Type':'application/json'};
  assert.equal((await (await get('/api/backups',{headers})).json()).protectedStorageReady,true);
  assert.equal((await get('/api/backups/run',{method:'POST'})).status,401);
  const login=await get('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'lan-staff@example.test',password:'Isolated-Lan-Matron-936'})});
  assert.equal(login.status,200);
  const staff={Authorization:'Bearer '+(await login.json()).token};
  assert.equal((await get('/api/backups',{headers:staff})).status,403);
  assert.equal((await get('/api/backups/run',{method:'POST',headers:staff})).status,403);
  assert.equal((await get('/api/backups/run?directory=elsewhere',{method:'POST',headers})).status,400);
  assert.equal((await get('/api/backups/run',{method:'POST',headers,body:JSON.stringify({directory:'../unsafe'})})).status,400);
  assert.equal((await get('/api/admin/backups/restore',{method:'POST',headers,body:'{}'})).status,409);
  const unavailable = dir('backup-offline');
  fs.renameSync(backupDir, unavailable);
  try {
    assert.equal((await (await get('/api/backups',{headers})).json()).protectedStorageReady,false);
    const rejected = await get('/api/backups/run',{method:'POST',headers});
    assert.equal(rejected.status,503);
    assert.doesNotMatch(await rejected.text(), /backup-offline|[A-Z]:\\/);
  } finally { fs.renameSync(unavailable, backupDir); }
});
test('maintenance marker drains and closes the database; structured logs contain no credentials or request URL',async()=>{
  const exited=once(server,'exit');fs.writeFileSync(stopFile,'approved isolated maintenance');
  const [code]=await exited;assert.equal(code,0);
  const events=fs.readdirSync(logDir).flatMap(f=>fs.readFileSync(path.join(logDir,f),'utf8').trim().split('\n').map(line=>JSON.parse(line)));
  assert.ok(events.some(e=>e.event==='shutdown-complete'));
  assert.ok(events.some(e=>e.event==='request' && e.status===200));
  assert.ok(!JSON.stringify(events).includes('Isolated-Lan-Manager'));
  assert.ok(!JSON.stringify(events).includes('/api/auth/login'));
});
