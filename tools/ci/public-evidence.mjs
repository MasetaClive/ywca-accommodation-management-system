import {qualified}from './policy.mjs';
export const browserSuites=['base','barcodes','manual','business-browser','redesign','final-repairs','lan'];
export const publicEvidenceFiles=['qualification.json',...browserSuites.map(n=>'browser-'+n+'.json')];
const counters=['passed','failed','skipped','cancelled','todo','assertions','frontend','backend'];
const number=v=>Number.isSafeInteger(v)&&v>=0&&v<=100000?v:null;
const date=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v)?v:null;
const hash=(v,n)=>typeof v==='string'&&new RegExp('^[a-f0-9]{'+n+'}$').test(v)?v:null;
function suite(value){const out={status:['PASS','FAIL','RUNNING'].includes(value?.status)?value.status:'FAIL'};for(const key of counters)if(value?.[key]!==undefined)out[key]=number(value[key]);if(typeof value?.tracked==='boolean')out.tracked=value.tracked;if(value?.skipped===1)out.skipReason='physical scanner hardware acceptance';if(Array.isArray(value?.details))out.details=value.details.filter(x=>browserSuites.includes(x.name)).map(x=>({name:x.name,...suite(x)}));if(value?.windowsPowerShell)out.windowsPowerShell=suite(value.windowsPowerShell);return out;}
export function publicQualification(result){
 const source=result.source||{},suites={};for(const key of ['security','backend','frontend','build','business','maintenance','installer','wal','browser','audits','ci'])if(result.suites?.[key])suites[key]=suite(result.suites[key]);
 const version=result.browserEnvironment?.version,runtimeVerified=Object.entries(qualified).every(([key,value])=>result.runtime?.[key]===value);
 return {schemaVersion:1,status:runtimeVerified&&result.syntheticOnly===true&&['PASS','FAIL','RUNNING'].includes(result.status)?result.status:'FAIL',startedAt:date(result.startedAt),completedAt:date(result.completedAt),runtime:runtimeVerified?{...qualified}:{node:null,architecture:null,sqlite:null},runtimeVerified,browserEnvironment:{channel:'msedge',version:typeof version==='string'&&/^\d{1,4}\.\d{1,4}\.\d{1,6}\.\d{1,6}$/.test(version)?version:null},source:{commit:hash(source.commit,40),dirty:typeof source.dirty==='boolean'?source.dirty:true,allowlistSha256:hash(source.allowlistSha256,64),fingerprint:hash(source.fingerprint,64),completedFingerprint:hash(source.completedFingerprint,64),sourceUnchanged:source.sourceUnchanged===true},suites,syntheticOnly:result.syntheticOnly===true,failure:result.status==='FAIL'?'Mandatory qualification failed; inspect allowlisted diagnostic summaries':null};
}
