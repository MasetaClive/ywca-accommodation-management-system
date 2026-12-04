import {mock} from 'node:test';import path from 'node:path';import os from 'node:os';import {fileURLToPath} from 'node:url';
if(!process.env.ACCOMMO_DB_PATH||!path.resolve(process.env.ACCOMMO_DB_PATH).toLowerCase().startsWith(path.resolve(os.tmpdir()).toLowerCase()+path.sep)||Number(process.env.PORT)===4000)throw Error('Fixture isolation failed');
let fixed=null;
if(process.env.YWCA_TEST_DEPLOYED_SOURCE)throw Error('Operational source overrides are forbidden in release tests');
const source=new URL('../../src/server.js',import.meta.url).href;
const policy=new URL('./admission-policy.js',source);
const real=await import(policy.href+'?unmocked');
mock.module(policy.href,{namedExports:{createAdmissionPolicy:()=>real.createAdmissionPolicy(()=>Array.isArray(fixed)?(fixed.length>1?fixed.shift():fixed[0]):fixed??Date.now())}});
process.on('message',m=>{
 if(m?.type==='close-isolated-fixture'){process.emit('SIGINT');process.disconnect();}
 if(m?.type==='set-clock'){fixed=m.time;process.send({type:'clock-set',id:m.id});}
});
await import(source);
