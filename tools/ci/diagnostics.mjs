import {stripVTControlCharacters} from 'node:util';
// Public CI diagnostics deliberately use a closed vocabulary, never raw log snippets.
import {createHash}from 'node:crypto';
const codes=new Set(['ERR_ASSERTION','ERR_MODULE_NOT_FOUND','MODULE_NOT_FOUND','ERR_TEST_FAILURE','ERR_TEST_TIMEOUT','ERR_HTTP_HEADERS_SENT','SQLITE_BUSY','SQLITE_LOCKED','SQLITE_CONSTRAINT','EADDRINUSE','EACCES','EPERM','ENOENT','ECONNREFUSED','ECONNRESET','ETIMEDOUT','ENOBUFS','ENOSPC','ERR_INVALID_ARG_TYPE','ERR_INVALID_ARG_VALUE','ERR_UNKNOWN_FILE_EXTENSION']);
const domains=[[/admission|arrival|early|interval|clock|scheduled/i,'scheduled admission'],[/barcode|room.?key|scan/i,'room key validation'],[/check.?out|cleaning|occupancy/i,'checkout and occupancy'],[/book|reserv|cancel|amend|overlap/i,'booking'],[/payment|cash|zipit|bank|verified|verification/i,'payment'],[/receipt/i,'receipt'],[/customer|client|guest|company/i,'customer'],[/staff|session|login|logout|password|credential|auth/i,'staff authentication'],[/audit/i,'audit'],[/backup|recover|restore|wal/i,'backup and recovery'],[/runtime|node|sqlite/i,'runtime and database'],[/https|tls|certificat/i,'HTTPS'],[/binding|host|lan|config/i,'deployment configuration'],[/refresh|synchron|offline/i,'synchronization'],[/shift|journal|reconcil|export|csv/i,'shift and reporting'],[/installer|package|release/i,'release tooling']];
function label(title){const domain=domains.find(([r])=>r.test(title))?.[1]||'automated test';const role=/\bmanager\b/i.test(title)?'Manager':/\bmatron\b/i.test(title)?'Matron':null;return role?role+' / '+domain:domain;}
function reasons(block){const out=[];for(const [r,name]of [[/hookFailed/,'Fixture setup or teardown hook failed'],[/timed? ?out|ETIMEDOUT|ERR_TEST_TIMEOUT/,'Operation exceeded its bounded timeout'],[/EADDRINUSE/,'Isolated listener address already in use'],[/EACCES|EPERM/,'Filesystem or process permission denied'],[/MODULE_NOT_FOUND|ERR_MODULE_NOT_FOUND|Cannot find (?:module|package)/,'Required module or package unavailable'],[/SQLITE_BUSY|SQLITE_LOCKED/,'Synthetic database contention'],[/SQLITE_CONSTRAINT/,'Synthetic database constraint rejected the operation'],[/ECONNREFUSED/,'Isolated service refused connection'],[/ENOSPC/,'Insufficient disk space'],[/ENOBUFS/,'Captured output exceeded the configured buffer'],[/ERR_ASSERTION|AssertionError|assertionError/,'Assertion failed']])if(r.test(block))out.push(name);return out.length?out:['Process or test failed; inspect restricted local evidence'];}
export function failureDiagnostics(text,{exitCode=null,errorCode=null}={}){text=String(text);const matches=[...text.matchAll(/^not ok (\d+)\s*-?\s*(.*)$/gm)],tests=[];for(let i=0;i<Math.min(matches.length,24);i++){const m=matches[i],end=matches[i+1]?.index??Math.min(text.length,m.index+6000),block=text.slice(m.index,end),found=[...block.matchAll(/\b(?:code|errno)\s*:\s*['"]?([A-Z][A-Z0-9_]+)/g)].map(x=>x[1]).filter(c=>codes.has(c));tests.push({number:Number(m[1]),testName:label(m[2]),titleFingerprint:createHash('sha256').update(m[2]).digest('hex').slice(0,16),errorCodes:[...new Set(found)],messages:reasons(block)});}const totals={};for(const n of ['tests','pass','fail','cancelled','skipped','todo']){const m=[...text.matchAll(new RegExp('^# '+n+' (\\d+)','gm'))];if(m.length===1)totals[n]=Number(m[0][1]);}return {status:'FAIL',exitCode:Number.isInteger(exitCode)?exitCode:null,errorCode:codes.has(errorCode)?errorCode:null,totals,failedTests:tests,additionalFailedTests:Math.max(0,matches.length-tests.length),messages:reasons(text),privacy:'Closed-vocabulary diagnostics; raw titles, payloads, values, paths and logs are never emitted'};}

// Only reviewed static identities and public repository references leave the runner.
import fs from 'node:fs';
const catalog=JSON.parse(fs.readFileSync(new URL('./browser-test-catalog.json',import.meta.url),'utf8'));
const approvedFiles=new Set(['frontend/e2e/workflows.spec.mjs','frontend/e2e/barcodes.spec.mjs','manual-acceptance-repairs/manual.spec.mjs','business-audit/browser-notes.spec.mjs','ui-redesign/ui.spec.mjs','final-functional-repairs/repairs.spec.mjs','final-functional-repairs/qualification.spec.mjs','final-functional-repairs/async-state.spec.mjs','final-functional-repairs/thermal.spec.mjs','final-functional-repairs/pastel.spec.mjs','lan-readiness-repairs/lan.spec.mjs']);
const identities=new Map(),ids=new Set();
for(const item of catalog.tests){if(!/^YWCA-[A-Z]+-\d{3}$/.test(item.id)||ids.has(item.id)||!approvedFiles.has(item.source?.file)||!Number.isInteger(item.source.line)||item.source.line<1||!/^[a-f0-9]{64}$/.test(item.titleSha256))throw Error('Synthetic diagnostic catalog is invalid');ids.add(item.id);const key=item.source.file.split('/').at(-1)+'\0'+item.titleSha256;if(identities.has(key))throw Error('Synthetic diagnostic identity is ambiguous');identities.set(key,item);}
export function playwrightCategory(error,status){
 const message=typeof error?.message==='string'?error.message:'',name=typeof error?.name==='string'?error.name:'',code=codes.has(error?.code)?error.code:null;
 const text=name+' '+message,expectation=/expect\s*\(|AssertionError/i.test(text),timeout=/TimeoutError|timed out|timeout\s*(?::|of|\d)|timeout.*exceeded/i.test(text)||code==='ERR_TEST_TIMEOUT'||code==='ETIMEDOUT';
 if(['EADDRINUSE','EACCES','EPERM','ENOENT','ENOSPC'].includes(code)||/browserType\.launch|executable.*(?:missing|not found)|permission denied/i.test(message))return 'browser infrastructure';
 if(['ECONNREFUSED','ECONNRESET'].includes(code)||/ECONN(?:REFUSED|RESET)/.test(message))return 'network';
 const primary=stripVTControlCharacters(message).split(/\r?\n/,1)[0].trim();
 if(timeout&&/^(?:[A-Za-z]*Error:\s*)?(?:locator|page|keyboard)\.\w+:/.test(primary))return 'action timeout';
 if(expectation&&timeout)return 'expectation timeout';
 if(timeout&&/(?:locator\.|page\.|keyboard\.)/.test(message))return 'action timeout';
 if(timeout||status==='timedOut')return 'test timeout';
 if(expectation||code==='ERR_ASSERTION')return 'assertion mismatch';
 if(/hook|fixture/i.test(text))return 'fixture';return 'unknown';
}
function approvedFailureSource(error,file){
 if(!file)return null;
 const line=error?.location?.line,location=String(error?.location?.file||'').replaceAll('\\','/');
 if((location===file||location.endsWith('/'+file))&&Number.isInteger(line)&&line>0&&line<=100000)return {file,line};
 const escaped=file.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),match=String(error?.stack||'').replaceAll('\\','/').match(new RegExp('(?:^|/)'+escaped+':(\\d+):\\d+'));
 const sourceLine=Number(match?.[1]);return Number.isInteger(sourceLine)&&sourceLine>0&&sourceLine<=100000?{file,line:sourceLine}:null;
}
export function playwrightDiagnostics(report,{exitCode=null,errorCode=null,status='FAIL'}={}){
 const totals={total:0,passed:0,failed:0,flaky:0,skipped:0},categories=new Map(),safeCodes=new Set(),tests=[];let unregisteredTests=0;
 function visit(suite){
  for(const spec of suite?.specs||[])for(const item of spec.tests||[]){
   const title=typeof spec.title==='string'?spec.title:'',file=typeof spec.file==='string'?spec.file:typeof suite.file==='string'?suite.file:'';
   const key=file.replaceAll('\\','/').split('/').at(-1)+'\0'+createHash('sha256').update(title).digest('hex'),known=identities.get(key);
   if(!known)unregisteredTests++;
   const results=item.results||[],failures=results.filter(r=>['failed','timedOut','interrupted'].includes(r.status)),skipped=item.status==='skipped'||item.expectedStatus==='skipped',flaky=item.status==='flaky';
   const failed=!skipped&&(item.status==='unexpected'||(!item.status&&failures.length>0));
   totals.total++;if(skipped)totals.skipped++;else if(failed)totals.failed++;else{totals.passed++;if(flaky)totals.flaky++;}
   const errors=failures.flatMap(r=>r.errors||[]),category=failed?playwrightCategory(errors[0],failures[0]?.status):null;
   if(failed)categories.set(category,(categories.get(category)||0)+1);for(const error of errors)if(codes.has(error.code))safeCodes.add(error.code);
   const duration=results.reduce((n,r)=>n+(Number.isFinite(r.duration)&&r.duration>=0&&r.duration<=1200000?r.duration:0),0);
   if(tests.length<256)tests.push({id:known?.id||'UNREGISTERED',source:known?{...known.source}:null,status:skipped?'skipped':failed?'failed':flaky?'flaky':'passed',category,failureSource:failed&&known?approvedFailureSource(errors[0],known.source.file):null,durationMs:Math.round(duration)});
  }
  for(const child of suite?.suites||[])visit(child);
 }
 for(const suite of report?.suites||[])visit(suite);
 const stats=report?.stats||{};if(totals.total===0&&['expected','unexpected','skipped'].every(k=>Number.isInteger(stats[k])&&stats[k]>=0&&stats[k]<=100000)){totals.passed=stats.expected;totals.failed=stats.unexpected;totals.flaky=Number.isInteger(stats.flaky)&&stats.flaky>=0&&stats.flaky<=100000?stats.flaky:0;totals.skipped=stats.skipped;totals.total=totals.passed+totals.failed+totals.skipped;unregisteredTests=totals.total;}
 return {status:status==='PASS'?'PASS':'FAIL',exitCode:Number.isInteger(exitCode)&&exitCode>=0&&exitCode<=255?exitCode:null,errorCode:codes.has(errorCode)?errorCode:null,totals,unregisteredTests,tests,failureCategories:Object.fromEntries([...categories].sort(([a],[b])=>a.localeCompare(b))),errorCodes:[...safeCodes].sort(),privacy:'Allowlisted synthetic IDs and approved repository references only; raw titles, messages, values, paths, payloads, screenshots and traces are excluded'};
}
export function playwrightFailureDiagnostics(report,options={}){return playwrightDiagnostics(report,{...options,status:'FAIL'});}
