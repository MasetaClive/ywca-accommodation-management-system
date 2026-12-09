import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import {createHash,randomUUID,X509Certificate} from 'node:crypto';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {setTimeout as delay} from 'node:timers/promises';
import {spawn,spawnSync} from 'node:child_process';

// Windows production operations. No default installation paths or secret output.
export const DEFAULT_POLICY=Object.freeze({backupRetentionDays:30,minimumBackups:7,logRetentionDays:30,maximumBackupAgeHours:26,minimumFreeGiB:10,minimumAvailableMemoryMiB:1024,certificateWarningDays:30});
function absolute(p){if(typeof p!=='string'||!path.isAbsolute(p)||/^[\\/]{2}/.test(p)||p.split(/[\\/]/).some(s=>s==='..'||s==='.'))throw Error('An explicit local absolute path is required.');return path.resolve(p);}
export function identity(filename){const s=fs.lstatSync(filename);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1)throw Error('Expected an unlinked regular file.');return {dev:s.dev,ino:s.ino,size:s.size,mtimeMs:s.mtimeMs};}
function unchanged(filename,before){if(JSON.stringify(identity(filename))!==JSON.stringify(before))throw Error('File changed during maintenance; nothing further was removed.');}
export function sha256(filename){const before=identity(filename),hash=createHash('sha256'),fd=fs.openSync(filename,'r'),chunk=Buffer.alloc(65536);try{let count;while((count=fs.readSync(fd,chunk,0,chunk.length,null))>0)hash.update(chunk.subarray(0,count));}finally{chunk.fill(0);fs.closeSync(fd);}unchanged(filename,before);return hash.digest('hex');}
export function validatePolicy(input={}){if(!input||typeof input!=='object'||Array.isArray(input))throw Error('Invalid operations policy.');for(const k of Object.keys(input))if(!(k in DEFAULT_POLICY)&&k!=='healthCaFile')throw Error('Unknown operations policy key.');const p={...DEFAULT_POLICY,...input};for(const k of Object.keys(DEFAULT_POLICY))if(!Number.isInteger(p[k])||p[k]<1||p[k]>36500)throw Error('Operations policy values must be bounded positive integers.');if(p.minimumBackups<2||p.logRetentionDays<7)throw Error('Retain at least two managed backups and seven days of application logs.');if(p.healthCaFile)absolute(p.healthCaFile);return p;}
const managedReceipt=/^ywca-ops-backup-[a-f0-9-]{36}\.json$/;
function readReceipt(directory,name){
  const receipt=path.join(directory,name);
  if(identity(receipt).size>4096)throw Error('Managed backup receipt exceeds the supported size.');
  const r=JSON.parse(fs.readFileSync(receipt,'utf8'));
  if(r.schema!==1||r.kind!=='ywca-verified-backup'||!/^backup-[a-zA-Z0-9-]+\.db$/.test(r.filename)||
     !Number.isFinite(Date.parse(r.verifiedAt))||!/^[a-f0-9]{64}$/.test(r.sha256))
    throw Error('Managed backup receipt is invalid; review without deleting.');
  return {...r,receipt,absolutePath:path.join(directory,r.filename)};
}
const newestFirst=(a,b)=>Date.parse(b.verifiedAt)-Date.parse(a.verifiedAt);
export function readReceipts(directory){
  return fs.readdirSync(directory).filter(name=>managedReceipt.test(name)).map(name=>{
    const record=readReceipt(directory,name);
    identity(record.absolutePath);
    return record;
  }).sort(newestFirst);
}
export async function verifyManagedBackups(directory){
  const verified=[],alerts=new Set(),records=[];
  const budget={bytes:8*1024**3,until:performance.now()+30000};
  let entries=0;
  for await(const entry of await fs.promises.opendir(directory)){
    if(++entries>4096||records.length>=64||performance.now()>=budget.until){
      alerts.add('BACKUP_VERIFICATION_INCOMPLETE');break;
    }
    if(!managedReceipt.test(entry.name))continue;
    try{records.push(readReceipt(directory,entry.name));}
    catch{alerts.add('BACKUP_INTEGRITY_FAILED');}
  }
  const chunk=Buffer.alloc(65536);
  try{
    for(const record of records.sort(newestFirst)){
      try{
        const before=identity(record.absolutePath);
        if(before.size>budget.bytes||performance.now()>=budget.until){
          alerts.add('BACKUP_VERIFICATION_INCOMPLETE');continue;
        }
        const hash=createHash('sha256'),file=await fs.promises.open(record.absolutePath,'r');
        let total=0;
        try{
          const opened=await file.stat();
          if(opened.dev!==before.dev||opened.ino!==before.ino)throw Error('Managed backup identity changed.');
          while(total<before.size&&performance.now()<budget.until){
            const {bytesRead}=await file.read(chunk,0,Math.min(chunk.length,before.size-total),total);
            if(!bytesRead)break;
            total+=bytesRead;
            budget.bytes-=bytesRead;
            hash.update(chunk.subarray(0,bytesRead));
          }
        }finally{await file.close();}
        unchanged(record.absolutePath,before);
        if(total!==before.size&&performance.now()>=budget.until){
          alerts.add('BACKUP_VERIFICATION_INCOMPLETE');continue;
        }
        if(!total||total!==before.size||hash.digest('hex')!==record.sha256)throw Error('Managed backup digest differs.');
        verified.push(record);
      }catch{alerts.add('BACKUP_INTEGRITY_FAILED');}
    }
  }finally{chunk.fill(0);}
  return {verified,alerts:[...alerts]};
}
export function retentionPlan(records,policy,now=Date.now()){return records.filter((r,i)=>i>=policy.minimumBackups&&Date.parse(r.verifiedAt)<now-policy.backupRetentionDays*86400000);}
export function pruneManagedBackups(directory,policy,now=Date.now()){const records=readReceipts(directory);if(!records.length||Date.parse(records[0].verifiedAt)<now-policy.maximumBackupAgeHours*3600000)throw Error('A recent managed verified backup is required before retention.');let removed=0;for(const r of retentionPlan(records,policy,now)){const before=identity(r.absolutePath),receiptBefore=identity(r.receipt);if(sha256(r.absolutePath)!==r.sha256)throw Error('Backup fingerprint changed; retention stopped.');unchanged(r.absolutePath,before);unchanged(r.receipt,receiptBefore);fs.unlinkSync(r.absolutePath);fs.unlinkSync(r.receipt);removed++;}return removed;}
export function pruneApplicationLogs(directory,policy,now=Date.now()){let removed=0;for(const name of fs.readdirSync(directory)){const match=/^(?:ywca|operations)-(\d{4}-\d{2}-\d{2})\.ndjson$/.exec(name);if(!match)continue;const day=Date.parse(match[1]+'T00:00:00Z');if(!Number.isFinite(day)||day>=now-policy.logRetentionDays*86400000)continue;const filename=path.join(directory,name),before=identity(filename);if(before.mtimeMs>=now-policy.logRetentionDays*86400000)continue;unchanged(filename,before);fs.unlinkSync(filename);removed++;}return removed;}
export async function checkHealth(config,policy,{timeoutMs=4000}={}){if(timeoutMs!==4000)throw Error('The health gate is fixed at 4000 ms.');const tls=Boolean(config.ACCOMMO_TLS_CERT),name=config.ACCOMMO_TLS_SERVER_NAME||config.ACCOMMO_HOST,port=Number(config.PORT);if(!Number.isInteger(port)||port<1||port>65535)throw Error('Invalid configured port.');const started=Date.now();return await new Promise(resolve=>{let done=false,req;const finish=(status,result)=>{if(done)return;done=true;clearTimeout(timer);req?.destroy();resolve({ok:result,status,durationMs:Date.now()-started});};const timer=setTimeout(()=>finish(null,false),4000);try{req=(tls?https:http).request({hostname:config.ACCOMMO_HOST,port,path:'/api/health',method:'GET',servername:name,headers:{Host:name},...(tls&&policy.healthCaFile?{ca:fs.readFileSync(policy.healthCaFile)}:{})},res=>{let body='';res.setEncoding('utf8');res.on('data',part=>{body+=part;if(body.length>65536)finish(res.statusCode,false);});res.on('end',()=>{let data;try{data=JSON.parse(body);}catch{}finish(res.statusCode,res.statusCode===200&&data?.status==='ok');});});req.on('error',()=>finish(null,false));req.end();}catch{finish(null,false);}});}
export function monitorMetrics(config,policy,backups,{now=Date.now(),freeBytes,backupFreeBytes=freeBytes,logFreeBytes=freeBytes,availableMemoryBytes=os.freemem()}={}){const alerts=[];if(freeBytes<policy.minimumFreeGiB*1073741824)alerts.push('DISK_SPACE_LOW');if(backupFreeBytes<policy.minimumFreeGiB*1073741824)alerts.push('BACKUP_DISK_SPACE_LOW');if(logFreeBytes<policy.minimumFreeGiB*1073741824)alerts.push('LOG_DISK_SPACE_LOW');if(availableMemoryBytes<policy.minimumAvailableMemoryMiB*1048576)alerts.push('AVAILABLE_MEMORY_LOW');const latest=backups[0];if(!latest||now-Date.parse(latest.verifiedAt)>policy.maximumBackupAgeHours*3600000)alerts.push('BACKUP_OVERDUE');let certificateDaysRemaining=null;if(config.ACCOMMO_TLS_CERT){const leaf=new X509Certificate(fs.readFileSync(config.ACCOMMO_TLS_CERT));certificateDaysRemaining=Math.floor((Date.parse(leaf.validTo)-now)/86400000);if(certificateDaysRemaining<=policy.certificateWarningDays)alerts.push('TLS_CERTIFICATE_EXPIRING');}return {alerts,freeBytes,backupFreeBytes,logFreeBytes,availableMemoryBytes,latestVerifiedBackupAt:latest?.verifiedAt||null,latestVerifiedBackupAgeHours:latest?(now-Date.parse(latest.verifiedAt))/3600000:null,certificateDaysRemaining};}
async function context(args){const configFile=absolute(args.config),backend=absolute(args.backend);const runtime=await import(pathToFileURL(path.join(backend,'src/runtime-policy.js')));runtime.assertQualifiedRuntime();const require=createRequire(path.join(backend,'package.json'));const config=require('dotenv').parse(fs.readFileSync(configFile));const {assertProtectedConfig}=await import(pathToFileURL(path.join(backend,'src/protected-config.js')));assertProtectedConfig(configFile,config.ACCOMMO_FRONTEND_DIR||'');const {validateBinding}=await import(pathToFileURL(path.join(backend,'src/network-policy.js')));const binding=validateBinding(config.ACCOMMO_DEPLOYMENT,config.ACCOMMO_HOST);const {validateTls}=await import(pathToFileURL(path.join(backend,'src/tls-policy.js')));validateTls(config,{required:binding.privateLan});if(config.ACCOMMO_DEPLOYMENT!=='lan')throw Error('Operations require the release LAN deployment mode, including loopback rehearsal.');const {resolveBackupDirectory}=await import(pathToFileURL(path.join(backend,'src/backup-destination.js')));let policy=validatePolicy();if(args.policy){assertProtectedConfig(absolute(args.policy),config.ACCOMMO_FRONTEND_DIR);policy=validatePolicy(JSON.parse(fs.readFileSync(args.policy,'utf8').replace(/^\uFEFF/,'')));}return {backend,config,configFile,policy,resolveBackupDirectory};}
export async function acquireStartLock(directory,database){
  const canonical=path.resolve(database);
  const key=createHash('sha256').update(process.platform==='win32'?canonical.toLowerCase():canonical).digest('hex');
  // Preserve the exclusion held by an older launcher during an upgrade.
  const legacy=path.join(directory,'.ywca-backend-'+key.slice(0,24)+'.lock');
  try {fs.lstatSync(legacy);throw Error('An earlier launcher lock requires verified upgrade clearance.');}
  catch(error){if(error.code!=='ENOENT')throw error;}
  if(process.platform!=='win32')throw Error('Windows instance ownership is required.');
  const pipe='\\\\.\\pipe\\YWCA-Backend-'+key;
  const server=net.createServer(socket=>socket.destroy());
  await new Promise((resolve,reject)=>{
    server.once('error',reject);
    server.listen(pipe,resolve);
  });
  server.unref();
  return ()=>new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
}
function lock(directory,job,name='.ywca-operations.lock'){const filename=path.join(directory,name);const fd=fs.openSync(filename,'wx',0o600);fs.writeFileSync(fd,JSON.stringify({pid:process.pid,startedAt:new Date().toISOString(),job}));fs.closeSync(fd);const before=identity(filename);return ()=>{unchanged(filename,before);fs.unlinkSync(filename);};}
function safeEnvironment(config){const env={...process.env};for(const k of Object.keys(env))if(k.startsWith('ACCOMMO_')||['JWT_SECRET','ADMIN_PASSWORD','MATRON_PASSWORD','DOTENV_CONFIG_PATH'].includes(k))delete env[k];return {...env,ACCOMMO_BACKUP_DIR:config.ACCOMMO_BACKUP_DIR};}
async function backup(ctx){const directory=ctx.resolveBackupDirectory(ctx.config.ACCOMMO_BACKUP_DIR),unlock=lock(directory,'backup');try{const child=spawnSync(process.execPath,[path.join(ctx.backend,'scripts/sqlite-maintenance.mjs'),'backup',absolute(ctx.config.ACCOMMO_DB_PATH),directory],{env:safeEnvironment(ctx.config),encoding:'utf8',windowsHide:true,timeout:120000});if(child.status!==0)throw Error('Verified online backup failed; no retention performed.');const rows=child.stdout.trim().split(/\r?\n/).map(s=>{try{return JSON.parse(s);}catch{return null;}});const result=rows.find(r=>r?.event==='backup-verified');if(!result||path.dirname(result.path)!==directory)throw Error('Backup result did not identify the protected destination.');const filename=path.basename(result.path),digest=sha256(result.path),receipt=path.join(directory,'ywca-ops-backup-'+randomUUID()+'.json');const value={schema:1,kind:'ywca-verified-backup',filename,sha256:digest,verifiedAt:new Date().toISOString(),integrity:'ok',foreignKeyViolations:0};fs.writeFileSync(receipt,JSON.stringify(value,null,2),{flag:'wx',mode:0o600});const removed=pruneManagedBackups(directory,ctx.policy);return {event:'scheduled-backup-complete',verifiedAt:value.verifiedAt,filename,sha256:digest,removed};}finally{unlock();}}
async function monitor(ctx){
  const directory=ctx.resolveBackupDirectory(ctx.config.ACCOMMO_BACKUP_DIR);
  const logs=ctx.resolveBackupDirectory(ctx.config.ACCOMMO_LOG_DIR);
  const freeAt=dir=>{const space=fs.statfsSync(dir);return Number(space.bavail)*Number(space.bsize);};
  const health=await checkHealth(ctx.config,ctx.policy);
  const backups=await verifyManagedBackups(directory);
  const metrics=monitorMetrics(ctx.config,ctx.policy,backups.verified,{
    freeBytes:freeAt(path.dirname(absolute(ctx.config.ACCOMMO_DB_PATH))),
    backupFreeBytes:freeAt(directory),
    logFreeBytes:freeAt(logs)
  });
  metrics.alerts.push(...backups.alerts);
  if(!health.ok)metrics.alerts.push('APPLICATION_UNHEALTHY');
  const time=new Date().toISOString();
  const result={time,event:'operations-monitor',healthy:metrics.alerts.length===0,health,...metrics};
  const filename=path.join(logs,'operations-'+time.slice(0,10)+'.ndjson');
  if(fs.existsSync(filename))identity(filename);
  fs.appendFileSync(filename,JSON.stringify(result)+'\n',{mode:0o600});
  return result;
}
function listenerStopped(host,port,timeout){
  return new Promise(resolve=>{
    const socket=net.connect({host,port});
    const timer=setTimeout(()=>finish(false),timeout);
    function finish(stopped){clearTimeout(timer);socket.destroy();resolve(stopped);}
    socket.once('connect',()=>finish(false));
    socket.once('error',error=>finish(error.code==='ECONNREFUSED'));
  });
}
function shutdownLog(directory,date){return path.join(directory,'ywca-'+new Date(date).toISOString().slice(0,10)+'.ndjson');}
function shutdownEvidence(filename,offset,requestId){
  let fd;
  try{fd=fs.openSync(filename,'r');}
  catch(error){if(error.code==='ENOENT')return false;throw error;}
  try{
    const length=fs.fstatSync(fd).size-offset;
    if(length>2097152||length<0)throw Error('Shutdown log evidence changed or exceeded the diagnostic bound.');
    const bytes=Buffer.alloc(length);
    const count=fs.readSync(fd,bytes,0,length,offset);
    return bytes.subarray(0,count).toString().split('\n').slice(0,-1).some(line=>{
      try{const record=JSON.parse(line);return record.event==='shutdown-complete'&&record.requestId===requestId;}
      catch{return false;}
    });
  }finally{fs.closeSync(fd);}
}
export async function waitForShutdown(config,request,{now=Date.now,tick=()=>performance.now(),probe=listenerStopped,pause=ms=>new Promise(resolve=>setTimeout(resolve,ms))}={}){
  const deadline=request.started+40000;
  while(tick()<deadline){
    if(await probe(config.ACCOMMO_HOST,Number(config.PORT),Math.min(1000,deadline-tick()))&&tick()<deadline){
      const currentLog=shutdownLog(config.ACCOMMO_LOG_DIR,now());
      if(shutdownEvidence(request.log,request.offset,request.id)||
         (currentLog!==request.log&&shutdownEvidence(currentLog,0,request.id)))return;
    }
    await pause(Math.min(250,Math.max(0,deadline-tick())));
  }
  throw Error('Graceful shutdown was not confirmed; no process was terminated. Marker retained.');
}
async function maintenance(ctx,args){
  if(args.confirm!=='maintenance')throw Error('Explicit --confirm maintenance is required. Disable the approved startup task first.');
  const marker=absolute(ctx.config.ACCOMMO_STOP_FILE);
  ctx.resolveBackupDirectory(path.dirname(marker));
  ctx.resolveBackupDirectory(ctx.config.ACCOMMO_LOG_DIR);
  if(fs.existsSync(marker))throw Error('Maintenance marker already exists; preserve and review it.');
  if(!(await checkHealth(ctx.config,ctx.policy)).ok)throw Error('Backend health gate failed; maintenance not requested.');
  const requestedAt=Date.now(),log=shutdownLog(ctx.config.ACCOMMO_LOG_DIR,requestedAt);
  const request={id:randomUUID(),started:performance.now(),log,offset:fs.statSync(log,{throwIfNoEntry:false})?.size??0};
  const staged=marker+'.'+request.id+'.tmp';
  fs.writeFileSync(staged,JSON.stringify({requestedAt:new Date(requestedAt).toISOString(),pid:process.pid,purpose:'authorized-maintenance',requestId:request.id})+'\n',{flag:'wx',mode:0o600});
  try{fs.linkSync(staged,marker);}
  finally{fs.unlinkSync(staged);}
  await waitForShutdown(ctx.config,request);
  return {event:'maintenance-stopped',graceful:true,markerRetained:true};
}
const spawnErrorCodes=new Set(['EACCES','EAGAIN','EINVAL','EMFILE','ENFILE','ENOENT','ENOMEM','EPERM']);
function launchFailure(error,phase){
  return {launchFailure:{phase,code:spawnErrorCodes.has(error?.code)?error.code:'UNKNOWN'}};
}
export function launchBackendChild(executable,args,options,launch=spawn){
  return new Promise((resolve,reject)=>{
    let child;
    try{child=launch(executable,args,options);}
    catch(error){resolve(launchFailure(error,'sync'));return;}
    let started=false,failed,exited;
    child.once('spawn',()=>{started=true;});
    child.on('error',error=>{
      // An error after launch is not an exit. Wait for positive termination evidence.
      if(!started&&child.pid===undefined&&!failed)failed=launchFailure(error,'async');
    });
    child.once('exit',(code,signal)=>{exited={code,signal};});
    child.once('close',()=>{
      if(exited)resolve(exited);
      else if(failed&&!started&&child.pid===undefined)resolve(failed);
      else reject(Error('Child closure lacked confirmed launch failure or exit.'));
    });
  });
}
// Retry only a failed launch or an exited child. An unhealthy listener can still own the database.
export async function superviseBackend({hasMarker,runChild,report,pause=delay}){
  for(let attempt=0;attempt<=3;attempt++){
    if(hasMarker()){
      report('supervisor-maintenance-suppressed');
      return 0;
    }
    const {code,signal,launchFailure}=await runChild();
    const failure=launchFailure??{code,signal};
    if(launchFailure)report('supervisor-launch-failed',{attempt:attempt+1,...launchFailure});
    if(code===0||hasMarker()){
      report('supervisor-stopped');
      return 0;
    }
    if(attempt===3){
      report('supervisor-retries-exhausted',failure);
      return 1;
    }
    report('supervisor-retry',{retry:attempt+1,...failure});
    await pause(5000);
  }
}
async function supervise(ctx,args){
  const marker=absolute(ctx.config.ACCOMMO_STOP_FILE);
  const hasMarker=()=>fs.existsSync(marker);
  ctx.resolveBackupDirectory(path.dirname(marker));
  if(hasMarker())return 0;
  const logs=ctx.resolveBackupDirectory(ctx.config.ACCOMMO_LOG_DIR);
  const database=fs.realpathSync.native(absolute(ctx.config.ACCOMMO_DB_PATH));
  const directory=ctx.resolveBackupDirectory(path.dirname(database));
  const release=await acquireStartLock(directory,database+'.supervisor');
  function report(event,fields={}){
    const time=new Date().toISOString();
    const filename=path.join(logs,'ywca-'+time.slice(0,10)+'.ndjson');
    if(fs.existsSync(filename))identity(filename);
    fs.appendFileSync(filename,JSON.stringify({time,event,...fields})+'\n',{mode:0o600});
  }
  try{
    return await superviseBackend({
      hasMarker,report,
      runChild:()=>{
        const childArgs=['start','--backend',ctx.backend,'--config',ctx.configFile];
        if(args.policy)childArgs.push('--policy',absolute(args.policy));
        return launchBackendChild(process.execPath,[fileURLToPath(import.meta.url),...childArgs],{
          cwd:ctx.backend,stdio:'inherit',windowsHide:true
        });
      }
    });
  }finally{await release();}
}
export async function main(argv){const command=argv[0],args={};for(let i=1;i<argv.length;i+=2){if(!argv[i]?.startsWith('--')||!argv[i+1])throw Error('Use named arguments with values.');args[argv[i].slice(2)]=argv[i+1];}if(!['supervise','start','backup','monitor','prune-logs','maintenance','verify-config'].includes(command))throw Error('Unknown operations command.');const ctx=await context(args);if(command==='supervise')return supervise(ctx,args);if(command==='start'){if(fs.existsSync(absolute(ctx.config.ACCOMMO_STOP_FILE))){console.log(JSON.stringify({event:'maintenance-start-suppressed',exitCode:0}));return 0;}ctx.resolveBackupDirectory(path.dirname(absolute(ctx.config.ACCOMMO_DB_PATH)));process.chdir(ctx.backend);await import(pathToFileURL(path.join(ctx.backend,'scripts/start-release.mjs')));return null;}if(command==='verify-config'){for(const key of ['ACCOMMO_DB_PATH','ACCOMMO_BACKUP_DIR','ACCOMMO_LOG_DIR','ACCOMMO_STOP_FILE','ACCOMMO_FRONTEND_DIR'])absolute(ctx.config[key]);for(const dir of [ctx.config.ACCOMMO_BACKUP_DIR,ctx.config.ACCOMMO_LOG_DIR,path.dirname(ctx.config.ACCOMMO_STOP_FILE),path.dirname(ctx.config.ACCOMMO_DB_PATH)])ctx.resolveBackupDirectory(dir);identity(ctx.config.ACCOMMO_DB_PATH);if(!fs.existsSync(path.join(ctx.config.ACCOMMO_FRONTEND_DIR,'index.html'))||!ctx.config.JWT_SECRET||Buffer.byteLength(ctx.config.JWT_SECRET)<32||ctx.config.ACCOMMO_ENABLE_SHIFT_POSTING_SCHEMA!=='0'||ctx.config.ACCOMMO_ENABLE_SHIFT_JOURNAL_SCHEMA!=='0')throw Error('Complete approved release configuration is required.');return {event:'operations-config-verified',runtime:process.version,mode:ctx.config.ACCOMMO_DEPLOYMENT};}if(command==='backup')return backup(ctx);if(command==='monitor')return monitor(ctx);if(command==='maintenance')return maintenance(ctx,args);const logs=ctx.resolveBackupDirectory(ctx.config.ACCOMMO_LOG_DIR);return {event:'log-retention-complete',removed:pruneApplicationLogs(logs,ctx.policy)};}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){main(process.argv.slice(2)).then(result=>{if(typeof result==='number'){process.exitCode=result;}else if(result&&typeof result==='object'){console.log(JSON.stringify(result));if(result.healthy===false)process.exitCode=2;}}).catch(()=>{console.error(JSON.stringify({event:'operations-failed',message:'Operation failed. Preserve evidence and review protected configuration, permissions and task status; no secrets were logged.'}));process.exitCode=1;});}
