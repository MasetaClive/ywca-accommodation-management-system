// Public CI diagnostics deliberately use a closed vocabulary, never raw log snippets.
import {createHash}from 'node:crypto';
const codes=new Set(['ERR_ASSERTION','ERR_MODULE_NOT_FOUND','MODULE_NOT_FOUND','ERR_TEST_FAILURE','ERR_TEST_TIMEOUT','ERR_HTTP_HEADERS_SENT','SQLITE_BUSY','SQLITE_LOCKED','SQLITE_CONSTRAINT','EADDRINUSE','EACCES','EPERM','ENOENT','ECONNREFUSED','ECONNRESET','ETIMEDOUT','ENOBUFS','ENOSPC','ERR_INVALID_ARG_TYPE','ERR_INVALID_ARG_VALUE','ERR_UNKNOWN_FILE_EXTENSION']);
const domains=[[/admission|arrival|early|interval|clock|scheduled/i,'scheduled admission'],[/barcode|room.?key|scan/i,'room key validation'],[/check.?out|cleaning|occupancy/i,'checkout and occupancy'],[/book|reserv|cancel|amend|overlap/i,'booking'],[/payment|cash|zipit|bank|verified|verification/i,'payment'],[/receipt/i,'receipt'],[/customer|client|guest|company/i,'customer'],[/staff|session|login|logout|password|credential|auth/i,'staff authentication'],[/audit/i,'audit'],[/backup|recover|restore|wal/i,'backup and recovery'],[/runtime|node|sqlite/i,'runtime and database'],[/https|tls|certificat/i,'HTTPS'],[/binding|host|lan|config/i,'deployment configuration'],[/refresh|synchron|offline/i,'synchronization'],[/shift|journal|reconcil|export|csv/i,'shift and reporting'],[/installer|package|release/i,'release tooling']];
function label(title){const domain=domains.find(([r])=>r.test(title))?.[1]||'automated test';const role=/\bmanager\b/i.test(title)?'Manager':/\bmatron\b/i.test(title)?'Matron':null;return role?role+' / '+domain:domain;}
function reasons(block){const out=[];for(const [r,name]of [[/hookFailed/,'Fixture setup or teardown hook failed'],[/timed? ?out|ETIMEDOUT|ERR_TEST_TIMEOUT/,'Operation exceeded its bounded timeout'],[/EADDRINUSE/,'Isolated listener address already in use'],[/EACCES|EPERM/,'Filesystem or process permission denied'],[/MODULE_NOT_FOUND|ERR_MODULE_NOT_FOUND|Cannot find (?:module|package)/,'Required module or package unavailable'],[/SQLITE_BUSY|SQLITE_LOCKED/,'Synthetic database contention'],[/SQLITE_CONSTRAINT/,'Synthetic database constraint rejected the operation'],[/ECONNREFUSED/,'Isolated service refused connection'],[/ENOSPC/,'Insufficient disk space'],[/ENOBUFS/,'Captured output exceeded the configured buffer'],[/ERR_ASSERTION|AssertionError|assertionError/,'Assertion failed']])if(r.test(block))out.push(name);return out.length?out:['Process or test failed; inspect restricted local evidence'];}
export function failureDiagnostics(text,{exitCode=null,errorCode=null}={}){text=String(text);const matches=[...text.matchAll(/^not ok (\d+)\s*-?\s*(.*)$/gm)],tests=[];for(let i=0;i<Math.min(matches.length,24);i++){const m=matches[i],end=matches[i+1]?.index??Math.min(text.length,m.index+6000),block=text.slice(m.index,end),found=[...block.matchAll(/\b(?:code|errno)\s*:\s*['"]?([A-Z][A-Z0-9_]+)/g)].map(x=>x[1]).filter(c=>codes.has(c));tests.push({number:Number(m[1]),testName:label(m[2]),titleFingerprint:createHash('sha256').update(m[2]).digest('hex').slice(0,16),errorCodes:[...new Set(found)],messages:reasons(block)});}const totals={};for(const n of ['tests','pass','fail','cancelled','skipped','todo']){const m=[...text.matchAll(new RegExp('^# '+n+' (\\d+)','gm'))];if(m.length===1)totals[n]=Number(m[0][1]);}return {status:'FAIL',exitCode:Number.isInteger(exitCode)?exitCode:null,errorCode:codes.has(errorCode)?errorCode:null,totals,failedTests:tests,additionalFailedTests:Math.max(0,matches.length-tests.length),messages:reasons(text),privacy:'Closed-vocabulary diagnostics; raw titles, payloads, values, paths and logs are never emitted'};}

const playwrightCodes=codes;
function playwrightCategory(error){
 const message=typeof error?.message==='string'?error.message:'';
 const name=typeof error?.name==='string'?error.name:'';
 const code=typeof error?.code==='string'&&playwrightCodes.has(error.code)?error.code:null;
 if(code==='ERR_ASSERTION'||/AssertionError|expect\(/i.test(name+' '+message))return 'assertion';
 if(code==='ERR_TEST_TIMEOUT'||code==='ETIMEDOUT'||/TimeoutError|timed out|timeout/i.test(name+' '+message))return 'timeout';
 if(code==='EADDRINUSE'||code==='EACCES'||code==='EPERM'||code==='ENOENT'||code==='ENOSPC'||/browserType\.launch|executable.*(?:missing|not found)|permission denied/i.test(message))return 'browser infrastructure';
 if(code==='ECONNREFUSED'||code==='ECONNRESET'||code==='ETIMEDOUT'||/ECONN(?:REFUSED|RESET)/i.test(message))return 'network';
 if(/hook|fixture/i.test(name+' '+message))return 'fixture';
 return 'unknown';
}
export function playwrightFailureDiagnostics(report,{exitCode=null,errorCode=null}={}){
 const totals={total:0,passed:0,failed:0,flaky:0,skipped:0};
 const categories=new Map(),safeCodes=new Set();
 function visit(suite){
  for(const spec of suite?.specs||[])for(const item of spec.tests||[]){
   const results=item.results||[];const failed=results.filter(r=>r.status==='failed'||r.status==='timedOut'||r.status==='interrupted');
   const flaky=item.status==='flaky';
   const skipped=item.status==='skipped'||item.expectedStatus==='skipped';
   totals.total++;if(skipped){totals.skipped++;continue;}if(item.status==='unexpected'||(!item.status&&failed.length)){totals.failed++;const errors=failed.flatMap(r=>r.errors||[]);const category=errors.length?playwrightCategory(errors[0]):'unknown';categories.set(category,(categories.get(category)||0)+1);for(const e of errors){if(playwrightCodes.has(e.code))safeCodes.add(e.code);}}
   else {totals.passed++;if(flaky||item.status==='flaky')totals.flaky++;}
  }
  for(const child of suite?.suites||[])visit(child);
 }
 for(const suite of report?.suites||[])visit(suite);
 // Prefer Playwright's aggregate values if a reporter omits individual test nodes.
 const stats=report?.stats||{};
 if(totals.total===0&&Number.isFinite(stats.expected+stats.unexpected+stats.skipped)){
  totals.passed=stats.expected||0;totals.failed=stats.unexpected||0;totals.flaky=stats.flaky||0;totals.skipped=stats.skipped||0;totals.total=totals.passed+totals.failed+totals.skipped;
 }
 return {status:'FAIL',exitCode:Number.isInteger(exitCode)?exitCode:null,errorCode:playwrightCodes.has(errorCode)?errorCode:null,totals,failureCategories:Object.fromEntries([...categories].sort(([a],[b])=>a.localeCompare(b))),errorCodes:[...safeCodes].sort(),privacy:'Sanitized Playwright counts and closed-vocabulary categories only; titles, messages, paths, payloads, screenshots and traces are never emitted'};
}
