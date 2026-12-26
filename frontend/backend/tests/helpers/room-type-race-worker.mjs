import {mock} from 'node:test';
import {Worker} from 'node:worker_threads';
import {assertIsolated} from './db-isolation.mjs';
assertIsolated();
const url=new URL('../../src/db.js',import.meta.url);
const real=await import(url.href);
let race;
process.on('message',message=>{
  if(message?.type!=='arm-room-type-race')return;
  if(message.url!=='http://127.0.0.1:4199/api/admin/rooms/'+message.roomId)throw Error('Race fixture endpoint is not isolated');
  race=message;process.send({type:'room-type-race-armed',id:message.id});
});
mock.module(url.href,{namedExports:{...real,runInTransaction(work){
  if(race && work.toString().includes('UPDATE room_types SET name = ?')){
    const attempt=race;race=null;
    const memory=new SharedArrayBuffer(8),state=new Int32Array(memory);
    new Worker(`const {workerData}=require('node:worker_threads');const state=new Int32Array(workerData.memory);(async()=>{let status=-1;try{const r=await fetch(workerData.url,{method:'PUT',headers:{'Content-Type':'application/json',Authorization:'Bearer '+workerData.token},body:JSON.stringify(workerData.profile),signal:AbortSignal.timeout(5000)});await r.arrayBuffer();status=r.status;}finally{Atomics.store(state,1,status);Atomics.store(state,0,1);Atomics.notify(state,0);}})().catch(()=>{});`,{eval:true,workerData:{...attempt,memory}});
    // The second server commits a real write before this server acquires its write lock.
    Atomics.wait(state,0,0,5000);
    if(Atomics.load(state,0)!==1 || Atomics.load(state,1)!==200)throw Error('Concurrent configuration did not commit');
    process.send({type:'room-type-race-completed',id:attempt.id,status:Atomics.load(state,1)});
  }
  return real.runInTransaction(work);
}}});
await import('./graceful-worker.mjs');
