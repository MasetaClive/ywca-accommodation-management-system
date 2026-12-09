import {EventEmitter} from 'node:events';
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import http from 'node:http';import {spawn} from 'node:child_process';import {pathToFileURL} from 'node:url';import {createHash,randomUUID} from 'node:crypto';import {DatabaseSync} from 'node:sqlite';
import {DEFAULT_POLICY,validatePolicy,retentionPlan,readReceipts,sha256,pruneManagedBackups,pruneApplicationLogs,checkHealth,monitorMetrics,main,acquireStartLock,waitForShutdown,verifyManagedBackups,superviseBackend,launchBackendChild} from './operations.mjs';
import {restrictFixtureDirectory} from '../../backend/tests/helpers/private-directory.mjs';
const temp=()=>{const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ywca-ops-synthetic-'));restrictFixtureDirectory(dir);return dir;};
function receipt(dir,n,age){const name='backup-synthetic-'+n+'.db',file=path.join(dir,name);fs.writeFileSync(file,'synthetic-'+n);const r={schema:1,kind:'ywca-verified-backup',filename:name,sha256:sha256(file),verifiedAt:new Date(Date.now()-age*86400000).toISOString()};fs.writeFileSync(path.join(dir,'ywca-ops-backup-'+randomUUID()+'.json'),JSON.stringify(r));return file;}
test('bounded operations policy preserves backup floor and log window',()=>{assert.equal(validatePolicy().minimumBackups,7);for(const value of [{minimumBackups:1},{logRetentionDays:1},{backupRetentionDays:0},{maximumBackupAgeHours:'26'},{arbitrary:true}])assert.throws(()=>validatePolicy(value));});
test('retention selects old managed backups only and retains minimum/new files',()=>{const records=[{verifiedAt:new Date().toISOString()},{verifiedAt:new Date(Date.now()-50*86400000).toISOString()},{verifiedAt:new Date(Date.now()-60*86400000).toISOString()}];assert.equal(retentionPlan(records,{...DEFAULT_POLICY,minimumBackups:2}).length,1);});
test('retention never adopts historical backups or removes newest two',()=>{const dir=temp();try{const latest=receipt(dir,1,0),second=receipt(dir,2,40),old=receipt(dir,3,60),historical=path.join(dir,'backup-historical.db');fs.writeFileSync(historical,'untouched');assert.equal(pruneManagedBackups(dir,{...DEFAULT_POLICY,minimumBackups:2}),1);assert(fs.existsSync(latest)&&fs.existsSync(second)&&fs.existsSync(historical));assert(!fs.existsSync(old));}finally{fs.rmSync(dir,{recursive:true});}});
test('modified backup halts retention and preserves file',()=>{const dir=temp();try{receipt(dir,1,0);receipt(dir,2,40);const old=receipt(dir,3,60);fs.appendFileSync(old,'modified');assert.throws(()=>pruneManagedBackups(dir,{...DEFAULT_POLICY,minimumBackups:2}));assert(fs.existsSync(old));}finally{fs.rmSync(dir,{recursive:true});}});
test('malformed/path traversal receipt fails closed',()=>{const dir=temp();try{fs.writeFileSync(path.join(dir,'ywca-ops-backup-'+randomUUID()+'.json'),JSON.stringify({schema:1,kind:'ywca-verified-backup',filename:'../outside.db',sha256:'a'.repeat(64),verifiedAt:new Date().toISOString()}));assert.throws(()=>readReceipts(dir));}finally{fs.rmSync(dir,{recursive:true});}});
test('backup age required before retention',()=>{const dir=temp();try{receipt(dir,1,10);assert.throws(()=>pruneManagedBackups(dir,DEFAULT_POLICY));}finally{fs.rmSync(dir,{recursive:true});}});
test('log retention matches only dated application/monitor logs, not audit evidence',()=>{const dir=temp();try{for(const name of ['ywca-2020-01-01.ndjson','operations-2020-01-01.ndjson','audit-evidence.ndjson']){const f=path.join(dir,name);fs.writeFileSync(f,'synthetic');fs.utimesSync(f,new Date('2020-01-01'),new Date('2020-01-01'));}assert.equal(pruneApplicationLogs(dir,DEFAULT_POLICY),2);assert(fs.existsSync(path.join(dir,'audit-evidence.ndjson')));}finally{fs.rmSync(dir,{recursive:true});}});
test('monitor distinguishes low resources and overdue backup',()=>{const r=monitorMetrics({},DEFAULT_POLICY,[],{freeBytes:0,backupFreeBytes:20*1073741824,logFreeBytes:20*1073741824,availableMemoryBytes:0});assert.deepEqual(r.alerts,['DISK_SPACE_LOW','AVAILABLE_MEMORY_LOW','BACKUP_OVERDUE']);});
test('health requires 200 and status ok with unchanged 4000ms gate',async()=>{const server=http.createServer((req,res)=>{res.setHeader('Content-Type','application/json');res.end('{"status":"ok"}');});await new Promise(r=>server.listen(0,'127.0.0.1',r));try{const config={ACCOMMO_HOST:'127.0.0.1',PORT:server.address().port};assert.equal((await checkHealth(config,DEFAULT_POLICY)).ok,true);await assert.rejects(()=>checkHealth(config,DEFAULT_POLICY,{timeoutMs:5000}));}finally{await new Promise(r=>server.close(r));}});
test('online backup includes committed WAL and independent integrity/FK without business writes',async()=>{const dir=temp();let db;try{const backend=path.resolve(import.meta.dirname,'../../backend'),backups=path.join(dir,'Backups'),logs=path.join(dir,'Logs'),data=path.join(dir,'synthetic.db');for(const d of [backups,logs]){fs.mkdirSync(d);restrictFixtureDirectory(d);}db=new DatabaseSync(data);db.exec('PRAGMA journal_mode=WAL;CREATE TABLE parent(id INTEGER PRIMARY KEY);INSERT INTO parent VALUES(1),(2);');const config=path.join(dir,'synthetic.env');fs.writeFileSync(config,['ACCOMMO_DEPLOYMENT=lan','ACCOMMO_HOST=127.0.0.1','PORT=4198','ACCOMMO_DB_PATH='+data,'ACCOMMO_BACKUP_DIR='+backups,'ACCOMMO_LOG_DIR='+logs,'ACCOMMO_FRONTEND_DIR='+path.join(backend,'../dist'),'ACCOMMO_STOP_FILE='+path.join(dir,'maintenance.stop')].join('\n'));const before=db.prepare('SELECT COUNT(*) n FROM parent').get().n;const result=await main(['backup','--backend',backend,'--config',config]);assert.equal(result.event,'scheduled-backup-complete');const records=readReceipts(backups);assert.equal(records.length,1);const copy=new DatabaseSync(records[0].absolutePath,{readOnly:true});try{assert.equal(copy.prepare('SELECT COUNT(*) n FROM parent').get().n,2);assert.equal(copy.prepare('PRAGMA integrity_check').get().integrity_check,'ok');assert.equal(copy.prepare('PRAGMA foreign_key_check').all().length,0);}finally{copy.close();}assert.equal(db.prepare('SELECT COUNT(*) n FROM parent').get().n,before);}finally{db?.close();fs.rmSync(dir,{recursive:true});}});

test('maintenance marker suppresses startup successfully without opening a database',async()=>{const dir=temp();try{const backend=path.resolve(import.meta.dirname,'../../backend'),config=path.join(dir,'synthetic.env'),marker=path.join(dir,'maintenance.stop'),missing=path.join(dir,'must-not-exist.db');fs.writeFileSync(marker,'synthetic');fs.writeFileSync(config,['ACCOMMO_DEPLOYMENT=lan','ACCOMMO_HOST=127.0.0.1','PORT=4198','ACCOMMO_DB_PATH='+missing,'ACCOMMO_FRONTEND_DIR='+path.join(backend,'../dist'),'ACCOMMO_STOP_FILE='+marker].join('\n'));assert.equal(await main(['start','--backend',backend,'--config',config]),0);assert(!fs.existsSync(missing));}finally{fs.rmSync(dir,{recursive:true});}});
test('supervised operations wrapper drains a real isolated backend through protected maintenance marker',async(t)=>{
 const {spawn,spawnSync}=await import('node:child_process');
 const {randomBytes}=await import('node:crypto');
 const dir=temp(),started=Date.now(),pendingAgent=new http.Agent({keepAlive:true,maxSockets:1});let child,childOutcome,pendingRequest,stdoutBuffer='';
 const observed={phase:'setup',listenSeen:false,shutdownStartSeen:false,shutdownCompleteSeen:false,shutdownTimeoutSeen:false,childExitCode:null,pendingAccepted:false,partialBodyWritten:false,pendingBodyReleased:false,pendingDone:false,pendingErrorCode:null};
 const knownCodes=new Set(['ECONNRESET','ECONNREFUSED','ETIMEDOUT','EPIPE']);
 function serverEvent(chunk){stdoutBuffer+=chunk;let i;while((i=stdoutBuffer.indexOf('\n'))>=0){const line=stdoutBuffer.slice(0,i);stdoutBuffer=stdoutBuffer.slice(i+1);let value;try{value=JSON.parse(line);}catch{continue;}if(value.event==='listening')observed.listenSeen=true;if(value.event==='shutdown-complete')observed.shutdownCompleteSeen=true;if(value.event==='shutdown-timeout')observed.shutdownTimeoutSeen=true;if(value.event==='shutdown-start'){observed.shutdownStartSeen=true;if(observed.partialBodyWritten&&!observed.pendingBodyReleased){observed.pendingBodyReleased=true;pendingRequest.end('}');}}}}
 try{
  const backend=path.resolve(import.meta.dirname,'../../backend'),config=path.join(dir,'synthetic.env'),backups=path.join(dir,'Backups'),logs=path.join(dir,'Logs'),control=path.join(dir,'Control');
  for(const d of [backups,logs,control]){fs.mkdirSync(d);restrictFixtureDirectory(d);}
  const reserve=http.createServer();await new Promise(r=>reserve.listen(0,'127.0.0.1',r));const port=reserve.address().port;await new Promise(r=>reserve.close(r));
  const cfg={ACCOMMO_DEPLOYMENT:'lan',ACCOMMO_HOST:'127.0.0.1',PORT:String(port),ACCOMMO_ALLOW_HTTP:'1',JWT_SECRET:randomBytes(48).toString('hex'),ACCOMMO_DB_PATH:path.join(dir,'synthetic.db'),ACCOMMO_BACKUP_DIR:backups,ACCOMMO_LOG_DIR:logs,ACCOMMO_FRONTEND_DIR:path.resolve(backend,'../dist'),ACCOMMO_STOP_FILE:path.join(control,'maintenance.stop'),ACCOMMO_ENABLE_SHIFT_POSTING_SCHEMA:'0',ACCOMMO_ENABLE_SHIFT_JOURNAL_SCHEMA:'0',ACCOMMO_ENABLE_STAFF_AUDIT_SCHEMA:'1',ACCOMMO_ENABLE_ROOM_KEYS_SCHEMA:'1',ACCOMMO_ENABLE_CUSTOMER_TYPES_SCHEMA:'1',ACCOMMO_ENABLE_CUSTOMER_RECONCILIATION_SCHEMA:'1'};
  fs.writeFileSync(config,Object.entries(cfg).map(([k,v])=>k+'='+v).join('\n'));
  const env={...process.env};for(const k of Object.keys(env))if(k.startsWith('ACCOMMO_')||['JWT_SECRET','ADMIN_PASSWORD','MATRON_PASSWORD','DOTENV_CONFIG_PATH'].includes(k))delete env[k];
  observed.phase='initialize';
  const init=spawnSync(process.execPath,[path.join(backend,'maintenance/initialize-fresh-release.mjs'),'--config',config],{encoding:'utf8',env,input:JSON.stringify({managerEmail:'ops-manager@synthetic.test',managerPassword:randomBytes(24).toString('hex'),matronEmail:'ops-matron@synthetic.test',matronPassword:randomBytes(24).toString('hex')})});assert.equal(init.status,0,'Synthetic initializer succeeds');
  observed.phase='startup';
  child=spawn(process.execPath,[path.join(import.meta.dirname,'operations.mjs'),'supervise','--backend',backend,'--config',config],{env,stdio:['ignore','pipe','pipe'],windowsHide:true});
  childOutcome=new Promise(resolve=>{child.once('exit',code=>{observed.childExitCode=code;resolve(code);});child.once('error',()=>resolve(null));});
  child.stdout.on('data',serverEvent);child.stderr.resume();
  let ready=false;for(let i=0;i<80;i++){if(child.exitCode!==null)break;if((await checkHealth(cfg,DEFAULT_POLICY)).ok){ready=true;break;}await new Promise(r=>setTimeout(r,100));}assert(ready,'Synthetic wrapper backend becomes healthy');
  observed.phase='pending-handshake';
  let accept,rejectAccept,handshakeTimer;
  const accepted=new Promise((resolve,reject)=>{accept=resolve;rejectAccept=reject;});
  // 100-continue proves server acceptance before maintenance. Keep this active request
  // incomplete until the real child emits shutdown-start, rather than guessing delay.
  const pending=new Promise(resolve=>{
   pendingRequest=http.request({hostname:'127.0.0.1',port,path:'/api/nonexistent',method:'POST',agent:pendingAgent,headers:{'Content-Type':'application/json','Content-Length':2,Expect:'100-continue'}},res=>{res.resume();res.on('end',()=>{observed.pendingDone=true;resolve({status:res.statusCode});});});
   pendingRequest.once('continue',()=>{clearTimeout(handshakeTimer);observed.pendingAccepted=true;pendingRequest.write('{');observed.partialBodyWritten=true;accept();});
   pendingRequest.on('error',error=>{clearTimeout(handshakeTimer);observed.pendingErrorCode=knownCodes.has(error.code)?error.code:'OTHER';rejectAccept(Error('Synthetic pending request failed before graceful completion.'));resolve({error:true});});
   handshakeTimer=setTimeout(()=>{rejectAccept(Error('Synthetic 100-continue handshake exceeded the bounded 4000ms gate.'));pendingRequest.destroy();},4000);
   pendingRequest.flushHeaders();
  });
  await accepted;
  observed.phase='maintenance';
  const result=await main(['maintenance','--backend',backend,'--config',config,'--confirm','maintenance']);
  assert.equal(result.graceful,true);assert(observed.shutdownStartSeen&&observed.pendingAccepted&&observed.partialBodyWritten&&observed.pendingBodyReleased,'An accepted active request is released only after shutdown-start.');
  observed.phase='pending-completion';const response=await pending;assert.equal(response.error,undefined);assert.equal(response.status,401);
  observed.phase='process-exit';const exitCode=await childOutcome;assert.equal(exitCode,0);assert(fs.existsSync(cfg.ACCOMMO_STOP_FILE));assert(observed.shutdownCompleteSeen);assert.equal(observed.shutdownTimeoutSeen,false);
  observed.phase='database-verification';
  const copy=new DatabaseSync(cfg.ACCOMMO_DB_PATH,{readOnly:true});try{assert.equal(copy.prepare('PRAGMA integrity_check').get().integrity_check,'ok');assert.equal(copy.prepare('PRAGMA foreign_key_check').all().length,0);}finally{copy.close();}
  observed.phase='complete';
 }finally{
  try{
   if(child?.exitCode===null&&child.pid){const marker=path.join(dir,'Control','maintenance.stop');if(!fs.existsSync(marker))fs.writeFileSync(marker,'synthetic cleanup request');let timer;try{await Promise.race([childOutcome,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Synthetic backend did not stop gracefully; preserve temp directory for operator review.')),35000);})]);}finally{clearTimeout(timer);}}
   if(child?.exitCode!==null||!child)fs.rmSync(dir,{recursive:true});
  }finally{if(!child||child.exitCode!==null)pendingAgent.destroy();t.diagnostic(JSON.stringify({...observed,elapsedMs:Date.now()-started}));}
 }
});

test('Windows instance guard admits exactly one concurrent startup and rejects ambiguous legacy ownership',async()=>{
 const dir=temp(),database=path.join(dir,'must-not-exist.db');
 try{
  const contenders=await Promise.allSettled([acquireStartLock(dir,database),acquireStartLock(dir,database)]);
  const owners=contenders.filter(result=>result.status==='fulfilled');
  try{
   assert.equal(owners.length,1);
   assert.equal(contenders.find(result=>result.status==='rejected').reason.code,'EADDRINUSE');
   await assert.rejects(acquireStartLock(dir,database),{code:'EADDRINUSE'});
  }finally{for(const result of owners)await result.value();}
  await (await acquireStartLock(dir,database))();
  const key=createHash('sha256').update(database.toLowerCase()).digest('hex').slice(0,24);
  const previous=path.join(dir,'.ywca-backend-'+key+'.lock');
  fs.writeFileSync(previous,'unknown owner');
  await assert.rejects(acquireStartLock(dir,database),/earlier launcher lock/);
  assert.equal(fs.readFileSync(previous,'utf8'),'unknown owner');
  assert.equal(fs.existsSync(database),false);
 }finally{fs.rmSync(dir,{recursive:true});}
});

for(const exit of ['abort','forced termination']){
 test('Windows guard recovers committed data after '+exit+' regardless of WAL sidecar disposition',{timeout:20000},async t=>{
  const dir=temp(),filename=path.join(dir,'synthetic-crash.db');
  const worker=`
   import {acquireStartLock} from ${JSON.stringify(pathToFileURL(path.join(import.meta.dirname,'operations.mjs')).href)};
   import {DatabaseSync} from 'node:sqlite';
   const release=await acquireStartLock(process.argv[1],process.argv[2]);
   const db=new DatabaseSync(process.argv[2]);
   db.exec("PRAGMA journal_mode=WAL;PRAGMA wal_autocheckpoint=0;CREATE TABLE preserved(n);BEGIN;INSERT INTO preserved VALUES (42);COMMIT;");
   console.log('committed');
   process.stdin.once('data',()=>process.abort());
  `;
  const child=spawn(process.execPath,['--input-type=module','-e',worker,dir,filename],{windowsHide:true,stdio:['pipe','pipe','ignore']});
  const exited=new Promise(resolve=>child.once('exit',(code,signal)=>resolve({code,signal})));
  child.stdin.on('error',()=>{});
  try{
   await new Promise((resolve,reject)=>{
    child.stdout.once('data',resolve);
    child.once('error',reject);
    child.once('exit',()=>reject(Error('Child stopped before commit.')));
   });
   assert(fs.existsSync(filename+'-wal'));
   await assert.rejects(acquireStartLock(dir,filename),{code:'EADDRINUSE'});
   const started=performance.now();
   if(exit==='abort')child.stdin.write('abort');else assert.equal(child.kill('SIGKILL'),true);
   const result=await exited;
   if(exit==='abort')assert.equal(result.code,134);
   else assert.equal(result.signal,'SIGKILL');
   const walRetainedAfterCrash=fs.existsSync(filename+'-wal');
   assert(fs.existsSync(filename));
   const release=await acquireStartLock(dir,filename);
   try{
    const db=new DatabaseSync(filename);
    try{
     assert.equal(db.prepare('SELECT n FROM preserved').get().n,42);
     assert.deepEqual(db.prepare('SELECT n FROM preserved ORDER BY n').all().map(row=>row.n),[42]);
     assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
     assert.equal(db.prepare('PRAGMA foreign_key_check').all().length,0);
     const checkpoint=db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
     assert.equal(checkpoint.busy,0);
     assert.equal(db.prepare('SELECT n FROM preserved').get().n,42);
     assert.deepEqual(db.prepare('SELECT n FROM preserved ORDER BY n').all().map(row=>row.n),[42]);
     assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
     assert.equal(db.prepare('PRAGMA foreign_key_check').all().length,0);
     assert.equal(db.prepare('PRAGMA journal_mode=DELETE').get().journal_mode,'delete');
     t.diagnostic(JSON.stringify({exit,walRetainedAfterCrash,recoveredInMs:Math.round(performance.now()-started),syntheticOnly:true}));
    }finally{db.close();}
    assert.equal(fs.existsSync(filename+'-wal'),false);
    assert.equal(fs.existsSync(filename+'-shm'),false);
   }finally{await release();}
  }finally{
   if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');
   await exited;
   fs.rmSync(dir,{recursive:true});
  }
 });
}

test('Windows abort retains a pinned committed WAL and checkpoint removes its sidecars',{timeout:20000},async t=>{
 const dir=temp(),filename=path.join(dir,'synthetic-pinned-crash.db');
 const reader=new DatabaseSync(filename);let child,exited;
 try{
  reader.exec('PRAGMA journal_mode=WAL;PRAGMA wal_autocheckpoint=0;CREATE TABLE preserved(n);BEGIN;SELECT n FROM preserved;');
  const worker=`
   import {acquireStartLock} from ${JSON.stringify(pathToFileURL(path.join(import.meta.dirname,'operations.mjs')).href)};
   import {DatabaseSync} from 'node:sqlite';
   await acquireStartLock(process.argv[1],process.argv[2]);
   const db=new DatabaseSync(process.argv[2]);
   db.exec('PRAGMA journal_mode=WAL;PRAGMA wal_autocheckpoint=0;BEGIN;INSERT INTO preserved VALUES(42);COMMIT;');
   console.log('committed');
   process.stdin.once('data',()=>process.abort());
  `;
  child=spawn(process.execPath,['--input-type=module','-e',worker,dir,filename],{windowsHide:true,stdio:['pipe','pipe','ignore']});
  exited=new Promise(resolve=>child.once('exit',(code,signal)=>resolve({code,signal})));
  child.stdin.on('error',()=>{});
  await new Promise((resolve,reject)=>{
   child.stdout.once('data',resolve);
   child.once('error',reject);
   child.once('exit',()=>reject(Error('Child stopped before commit.')));
  });
  assert.equal(fs.existsSync(filename+'-wal'),true);
  assert.equal(reader.prepare('SELECT COUNT(*) n FROM preserved').get().n,0);
  await assert.rejects(acquireStartLock(dir,filename),{code:'EADDRINUSE'});
  child.stdin.write('abort');
  const result=await exited;assert.equal(result.code,134);
  assert.equal(fs.existsSync(filename+'-wal'),true,'active reader pins the committed WAL across process abort');
  reader.exec('ROLLBACK');reader.close();
  const release=await acquireStartLock(dir,filename);
  try{
   const db=new DatabaseSync(filename);
   try{
    assert.equal(db.prepare('SELECT n FROM preserved').get().n,42);
    assert.deepEqual(db.prepare('SELECT n FROM preserved ORDER BY n').all().map(row=>row.n),[42]);
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    assert.equal(db.prepare('PRAGMA foreign_key_check').all().length,0);
    const checkpoint=db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
    assert.equal(checkpoint.busy,0);
    assert.equal(db.prepare('SELECT n FROM preserved').get().n,42);
    assert.deepEqual(db.prepare('SELECT n FROM preserved ORDER BY n').all().map(row=>row.n),[42]);
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    assert.equal(db.prepare('PRAGMA foreign_key_check').all().length,0);
    assert.equal(db.prepare('PRAGMA journal_mode=DELETE').get().journal_mode,'delete');
   }finally{db.close();}
  }finally{await release();}
  assert.equal(fs.existsSync(filename+'-wal'),false);
  assert.equal(fs.existsSync(filename+'-shm'),false);
  t.diagnostic(JSON.stringify({walRetainedDuringAbort:true,removedByCheckpoint:true,syntheticOnly:true}));
 }finally{
  if(child&&child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');
  if(exited)await exited;
  if(reader.isOpen){try{reader.exec('ROLLBACK');}catch{}reader.close();}
  fs.rmSync(dir,{recursive:true});
 }
});

test('maintenance crosses UTC midnight, waits for its own completion and requires listener release',async()=>{
 const dir=temp(),wall=Date.parse('2026-12-05T23:59:59.900Z'),id=randomUUID();
 const former=path.join(dir,'ywca-2026-12-05.ndjson'),next=path.join(dir,'ywca-2026-12-06.ndjson');
 const row=(event,requestId)=>JSON.stringify({event,requestId})+'\n';
 fs.writeFileSync(former,row('shutdown-complete',id));
 let elapsed=0;
 try{
  await waitForShutdown({ACCOMMO_LOG_DIR:dir},{id,started:0,log:former,offset:fs.statSync(former).size},{
   tick:()=>elapsed,now:()=>wall+elapsed,probe:async()=>elapsed<750||elapsed>=1250,
   pause:async ms=>{
    elapsed+=ms;
    if(elapsed===500)fs.writeFileSync(next,row('shutdown-complete',randomUUID()));
    if(elapsed===750)fs.appendFileSync(next,row('shutdown-complete',id));
   }
  });
  assert.equal(elapsed,1250);
 }finally{fs.rmSync(dir,{recursive:true});}
});
test('maintenance times out on missing logs, stale completion and explicit failure',async()=>{
 const dir=temp(),log=path.join(dir,'ywca-2026-12-05.ndjson'),id=randomUUID();
 let elapsed=0;
 try{
  await assert.rejects(waitForShutdown({ACCOMMO_LOG_DIR:dir},{id,started:0,log,offset:0},{
   tick:()=>elapsed,now:()=>Date.parse('2026-12-05T23:59:59.900Z')+elapsed,probe:async()=>true,
   pause:async ms=>{
    elapsed+=ms;
    if(elapsed===500)fs.writeFileSync(log,JSON.stringify({event:'shutdown-complete',requestId:randomUUID()})+'\n');
    if(elapsed===750)fs.writeFileSync(path.join(dir,'ywca-2026-12-06.ndjson'),JSON.stringify({event:'shutdown-failed',requestId:id})+'\n');
   }
  }),/Graceful shutdown was not confirmed/);
  assert.equal(elapsed,40000);
 }finally{fs.rmSync(dir,{recursive:true});}
});

for(const state of ['valid','changed','truncated','missing','unreadable','invalid receipt']){
 test('backup verification reports '+state+' and keeps the older recovery point',async t=>{
  const dir=temp(),older=receipt(dir,1,0.5),latest=receipt(dir,2,0);
  try{
   if(state==='changed')fs.writeFileSync(latest,'different!!');
   if(state==='truncated')fs.truncateSync(latest,2);
   if(state==='missing')fs.unlinkSync(latest);
   if(state==='invalid receipt')fs.writeFileSync(readReceipts(dir)[0].receipt,'{}');
   if(state==='unreadable'){
    const open=fs.promises.open;
    t.mock.method(fs.promises,'open',async(filename,...args)=>{
     if(filename===latest)throw Object.assign(Error('Synthetic access denied'),{code:'EACCES'});
     return open(filename,...args);
    });
   }
   const result=await verifyManagedBackups(dir);
   assert.deepEqual(result.alerts,state==='valid'?[]:['BACKUP_INTEGRITY_FAILED']);
   assert.equal(result.verified[0].absolutePath,state==='valid'?latest:older);
   const metrics=monitorMetrics({},DEFAULT_POLICY,result.verified,{freeBytes:100*2**30,availableMemoryBytes:100*2**30});
   assert.equal(Math.round(metrics.latestVerifiedBackupAgeHours),state==='valid'?0:12);
  }finally{fs.rmSync(dir,{recursive:true});}
 });
}

test('separate backup and log volume pressure is reported even when database volume is healthy',()=>{const GiB=1073741824;const result=monitorMetrics({},DEFAULT_POLICY,[{verifiedAt:new Date().toISOString()}],{freeBytes:100*GiB,backupFreeBytes:1*GiB,logFreeBytes:2*GiB,availableMemoryBytes:4*GiB});assert.deepEqual(result.alerts,['BACKUP_DISK_SPACE_LOW','LOG_DISK_SPACE_LOW']);assert.equal(result.freeBytes,100*GiB);assert.equal(result.backupFreeBytes,GiB);assert.equal(result.logFreeBytes,2*GiB);});
test('supervisor retries an exited backend at most three times and reports exhaustion',async()=>{
 const events=[],waits=[];
 let launches=0;
 const status=await superviseBackend({
  hasMarker:()=>false,runChild:async()=>{launches++;return {code:1,signal:null};},
  pause:async ms=>waits.push(ms),report:event=>events.push(event)
 });
 assert.equal(status,1);
 assert.equal(launches,4);
 assert.deepEqual(waits,[5000,5000,5000]);
 assert.deepEqual(events,['supervisor-retry','supervisor-retry','supervisor-retry','supervisor-retries-exhausted']);
});
test('supervisor stops on a clean exit or maintenance marker, including during retry delay',async()=>{
 for(const mode of ['clean','before launch','child exit','retry delay']){
  let marker=mode==='before launch',launches=0,waits=0;
  const result=await superviseBackend({
   hasMarker:()=>marker,
   runChild:async()=>{launches++;if(mode==='child exit')marker=true;return {code:mode==='clean'?0:null,signal:mode==='clean'?null:'SIGKILL'};},
   pause:async()=>{waits++;marker=true;},report:()=>{}
  });
  assert.equal(result,0);
  assert.equal(launches,mode==='before launch'?0:1);
  assert.equal(waits,mode==='retry delay'?1:0);
 }
});
const refused=()=>Object.assign(Error('synthetic private credential and full config path'),{code:'ENOENT'});
function failedChild(error=refused()){
 const child=new EventEmitter();
 queueMicrotask(()=>{child.emit('error',error);child.emit('close',-4058,null);});
 return child;
}
function exitedChild(code){
 const child=Object.assign(new EventEmitter(),{pid:123});
 queueMicrotask(()=>{child.emit('spawn');child.emit('exit',code,null);child.emit('close',code,null);});
 return child;
}
test('real spawn adapter sanitizes synchronous exceptions and asynchronous launch failures',async()=>{
 const nativeSync=await launchBackendChild('',[],{});
 assert.deepEqual(nativeSync,{launchFailure:{phase:'sync',code:'UNKNOWN'}});
 const missing=path.join(os.tmpdir(),'ywca-missing-'+randomUUID()+'.exe');
 const nativeAsync=await launchBackendChild(missing,[],{windowsHide:true,stdio:'ignore'});
 assert.deepEqual(nativeAsync,{launchFailure:{phase:'async',code:'ENOENT'}});
});
for(const [label,sequence] of [
 ['initial synchronous launch failure',[()=>{throw refused();},()=>exitedChild(0)]],
 ['replacement asynchronous launch failure',[()=>exitedChild(1),failedChild,()=>exitedChild(0)]],
 ['repeated launch failures',[failedChild,()=>{throw refused();},failedChild,failedChild]]
]){
 test('supervisor handles '+label,async()=>{
  const events=[],waits=[];
  let attempts=0;
  const status=await superviseBackend({
   hasMarker:()=>false,
   runChild:()=>launchBackendChild('synthetic',[],{},()=>sequence[attempts++]()),
   report:(event,fields)=>events.push({event,fields}),pause:async ms=>waits.push(ms)
  });
  assert.equal(attempts,sequence.length);
  assert.deepEqual(waits,Array(sequence.length-1).fill(5000));
  assert.equal(status,sequence.length===4?1:0);
  assert.equal(events.at(-1).event,sequence.length===4?'supervisor-retries-exhausted':'supervisor-stopped');
  assert.ok(events.some(({event})=>event==='supervisor-launch-failed'));
  assert.doesNotMatch(JSON.stringify(events),/credential|config path/);
 });
}
test('maintenance after a launch failure suppresses retry before and during the delay',async()=>{
 for(const duringDelay of [false,true]){
  let marker=false,attempts=0,waits=0;
  const result=await superviseBackend({
   hasMarker:()=>marker,
   runChild:()=>launchBackendChild('synthetic',[],{},()=>{
    attempts++;
    if(!duringDelay)marker=true;
    return failedChild();
   }),
   report:()=>{},pause:async()=>{waits++;marker=true;}
  });
  assert.equal(result,0);
  assert.equal(attempts,1);
  assert.equal(waits,Number(duringDelay));
 }
});
test('post-launch errors cannot trigger replacement while a child can still be running',async()=>{
 const child=Object.assign(new EventEmitter(),{pid:123});
 let attempts=0;
 const task=superviseBackend({
  hasMarker:()=>false,
  runChild:()=>launchBackendChild('synthetic',[],{},()=>++attempts===1?child:exitedChild(0)),
  report:()=>{},pause:async()=>{}
 });
 child.emit('spawn');
 child.emit('error',refused());
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(attempts,1);
 child.emit('exit',1,null);
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(attempts,1);
 child.emit('close',1,null);
 assert.equal(await task,0);
 assert.equal(attempts,2);
});
test('unproven child closure fails closed without a replacement',async()=>{
 const child=Object.assign(new EventEmitter(),{pid:123});
 let attempts=0;
 const task=superviseBackend({
  hasMarker:()=>false,
  runChild:()=>launchBackendChild('synthetic',[],{},()=>{attempts++;return child;}),
  report:()=>{},pause:async()=>{}
 });
 child.emit('spawn');
 child.emit('close',1,null);
 await assert.rejects(task,/lacked confirmed/);
 assert.equal(attempts,1);
});

test('asynchronous launch failure waits for child handles to close before replacing it',async()=>{
 const child=new EventEmitter();
 let attempts=0;
 const task=superviseBackend({
  hasMarker:()=>false,
  runChild:()=>launchBackendChild('synthetic',[],{},()=>++attempts===1?child:exitedChild(0)),
  report:()=>{},pause:async()=>{}
 });
 child.emit('error',refused());
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(attempts,1);
 child.emit('close',-4058,null);
 assert.equal(await task,0);
 assert.equal(attempts,2);
});
