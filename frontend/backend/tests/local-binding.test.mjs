import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import {
  BACKEND_DIR, assertIsolated, assertLiveDbUnchanged, cleanupIsolatedDb,
  createIsolatedDbEnv, fingerprintLiveDb,
} from './helpers/db-isolation.mjs';

const iso=createIsolatedDbEnv('local-binding');
const live=fingerprintLiveDb();
const port=4133;
const secrets=['isolated-jwt-marker-not-a-live-secret','isolated-manager-password-marker','isolated-matron-password-marker'];
const env={
  ...process.env, ACCOMMO_DB_PATH:iso.dbPath, ACCOMMO_DEPLOYMENT:'local', PORT:String(port),
  DOTENV_CONFIG_PATH:path.join(iso.tempDir,'no-project-env'),
  JWT_SECRET:secrets[0], ADMIN_PASSWORD:secrets[1], MATRON_PASSWORD:secrets[2],
  ACCOMMO_ENABLE_ROOM_KEYS_SCHEMA:'0', ACCOMMO_ENABLE_SHIFT_POSTING_SCHEMA:'0',
  ACCOMMO_ENABLE_SHIFT_JOURNAL_SCHEMA:'0', ACCOMMO_ENABLE_STAFF_AUDIT_SCHEMA:'0',
};
delete env.ACCOMMO_HOST;
assertIsolated(env);
after(async()=>{assertLiveDbUnchanged(live);await cleanupIsolatedDb(iso);});

function probe(source, overrides) {
  return spawnSync(process.execPath,['--input-type=module','-e',source],{
    cwd:BACKEND_DIR,env:{...env,...overrides},encoding:'utf8',timeout:15000,
  });
}
test('local configuration accepts both literal loopbacks and defaults to IPv4 loopback',()=>{
  for(const [override,expected] of [[{},'127.0.0.1'],[{ACCOMMO_HOST:'127.0.0.1'},'127.0.0.1'],[{ACCOMMO_HOST:'::1'},'::1']]){
    const result=probe("import {host} from './src/deployment.js'; console.log(host);",override);
    assert.equal(result.status,0);
    assert.equal(result.stdout.trim(),expected);
  }
});

test('unsafe local bindings fail through the startup entry point before opening SQLite or listening',()=>{
  // Guard the test itself: a regression must never open a wildcard socket.
  const entry="import net from 'node:net'; net.Server.prototype.listen=()=>{throw Error('LISTEN_ATTEMPTED');}; await import('./src/server.js');";
  for(const host of ['0.0.0.0','::','192.168.50.20','10.0.0.5','8.8.8.8','2001:4860::8888','localhost','workstation.example','::ffff:127.0.0.1','127.0.0.2','',' 127.0.0.1 ',secrets[0]]){
    const result=probe(entry,{ACCOMMO_HOST:host});
    assert.equal(result.status,1);
    assert.equal(result.stderr.includes('Local mode requires ACCOMMO_HOST to be 127.0.0.1 or ::1.'),true);
    assert.equal(result.stderr.includes('LISTEN_ATTEMPTED'),false);
    assert.equal(fs.existsSync(iso.dbPath),false);
    for(const secret of secrets) assert.equal((result.stdout+result.stderr).includes(secret),false);
  }
});

test('normal local development starts on loopback and does not log credentials',async()=>{
  const child=spawn(process.execPath,['src/server.js'],{cwd:BACKEND_DIR,env,stdio:['ignore','pipe','pipe']});
  let output='';
  child.stdout.on('data',d=>output+=d);child.stderr.on('data',d=>output+=d);
  try {
    let ready=false;
    for(let i=0;i<150;i++){
      if(child.exitCode!==null)break;
      try {const r=await fetch('http://127.0.0.1:'+port+'/api/health'); if(r.ok && (await r.json()).status==='ok'){ready=true;break;}}catch{}
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    assert.equal(ready,true);
    assert.equal(output.includes('"host":"127.0.0.1"'),true);
    for(const secret of secrets) assert.equal(output.includes(secret),false);
    assert.equal(output.includes('Seed manager login'),false);
    assert.equal(output.includes('Seed matron login'),false);
  } finally {
    if(child.exitCode===null && child.signalCode===null){const done=once(child,'exit');child.kill();await done;}
  }
});
