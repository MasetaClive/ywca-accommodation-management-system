import {spawnSync} from 'node:child_process';import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {validateAuthority,runtimePin,mandatory,safeName,forbidden,sha,zip,unzip,verifyEntries,extractVerified,collect,crc32,createPackageOutput} from './lib.mjs';
const authority=()=>({commit:'a'.repeat(40),version:'1.0.0',approval:{commit:'a'.repeat(40),version:'1.0.0',scope:'offline-release-package',approvedBy:'Synthetic fixture owner',approvedAt:'2026-12-04T10:00:00Z'},qualification:{status:'PASS',source:{commit:'a'.repeat(40),dirty:false},runtime:{node:runtimePin.node,architecture:runtimePin.architecture,sqlite:runtimePin.sqlite},startedAt:'2026-12-04T09:00:00Z',completedAt:'2026-12-04T09:30:00Z',suites:Object.fromEntries(mandatory.map(k=>[k,{status:'PASS',passed:1,failed:0,skipped:k==='browser'?1:0,...(k==='browser'?{skipReason:'physical scanner hardware acceptance'}:{}),...(k==='installer'?{assertions:23}:{}),...(k==='audits'?{frontend:0,backend:0}:{})}]))}});
function fixture(extra=[]){const content=[{path:'frontend/dist/index.html',bytes:Buffer.from('<html>SYNTHETIC ONLY</html>')},{path:'runtime/LICENSE',bytes:Buffer.from('synthetic license fixture')},...extra];const m={format:1,version:'0.0.0-synthetic',sourceCommit:'a'.repeat(40),files:content.map(r=>({path:r.path,size:r.bytes.length,sha256:sha(r.bytes)}))};return [...content,{path:'RELEASE_MANIFEST.json',bytes:Buffer.from(JSON.stringify(m))}];}
test('approved immutable clean source with complete qualification is accepted',()=>assert.doesNotThrow(()=>validateAuthority(authority())));
for(const [name,mutate] of [
 ['missing commit',x=>x.commit=null],['abbreviated commit',x=>x.commit='1234567'],['invalid version',x=>x.version='../1.0'],['unapproved source',x=>x.approval.commit='b'.repeat(40)],['unapproved version',x=>x.approval.version='1.0.1'],['missing owner',x=>x.approval.approvedBy=''],['wrong approval scope',x=>x.approval.scope='publish'],['dirty qualification',x=>x.qualification.source.dirty=true],['wrong qualification commit',x=>x.qualification.source.commit='b'.repeat(40)],['wrong runtime',x=>x.qualification.runtime.sqlite='3.51.2'],['reversed timestamps',x=>x.qualification.completedAt='2020-01-01'],['missing mandatory result',x=>delete x.qualification.suites.backend],['failed suite',x=>x.qualification.suites.frontend.failed=1],['extra skipped test',x=>x.qualification.suites.backend.skipped=1],['undocumented browser skip',x=>x.qualification.suites.browser.skipReason='not implemented'],['additional browser skip',x=>x.qualification.suites.browser.skipped=2],['audit finding',x=>x.qualification.suites.audits.backend=1],['no tests executed',x=>x.qualification.suites.business.passed=0],['no installer assertions',x=>x.qualification.suites.installer.assertions=0]])test('blocks '+name,()=>{const x=authority();mutate(x);assert.throws(()=>validateAuthority(x));});
test('ZIP is deterministic independently of input order and timestamps',()=>{const rows=fixture(),a=zip(rows),b=zip([...rows].reverse());assert.deepEqual(a,b);assert.equal(verifyEntries(unzip(a)).version,'0.0.0-synthetic');});
test('CRC32 reference vector',()=>assert.equal(crc32(Buffer.from('123456789')),0xcbf43926));
test('ZIP payload tampering rejected',()=>{const a=zip(fixture());a[80]^=4;assert.throws(()=>unzip(a));});
test('ZIP directory tampering rejected',()=>{const a=zip(fixture()),at=a.indexOf(Buffer.from([0x50,0x4b,0x01,0x02]));a[at+42]^=1;assert.throws(()=>unzip(a));});
test('ZIP trailing bytes rejected',()=>assert.throws(()=>unzip(Buffer.concat([zip(fixture()),Buffer.from('hidden')]))));
test('manifest content mismatch rejected',()=>{const rows=fixture();rows[0].bytes=Buffer.from('tampered');assert.throws(()=>verifyEntries(rows));});
test('extra archive files rejected',()=>assert.throws(()=>verifyEntries([...fixture(),{path:'unexpected.txt',bytes:Buffer.from('x')}])));
test('duplicate names refused case-insensitively',()=>assert.throws(()=>zip([{path:'A.txt',bytes:Buffer.from('a')},{path:'a.txt',bytes:Buffer.from('a')}] )));
test('duplicate manifest paths rejected',()=>{const rows=fixture(),m=JSON.parse(rows.at(-1).bytes);m.files[1]=m.files[0];rows.at(-1).bytes=Buffer.from(JSON.stringify(m));assert.throws(()=>verifyEntries(rows));});
for(const n of ['../key','/absolute','C:/secret','safe/../key','safe\\key','safe//key'])test('unsafe path rejected '+n,()=>assert.throws(()=>safeName(n)));
for(const n of ['data/live.db','data/live.db-wal','data/live.db-shm','data/live.sqlite3','config/.env','config/.env.production','tls/server.key','tls/server.pem','vault/Passwords.kdbx','exports/customers.csv','logs/startup.log'])test('sensitive file refused '+n,()=>assert.equal(forbidden(n),true));
test('template environment permitted',()=>assert.equal(forbidden('profiles/installation.env.example'),false));
test('extract verifies all entries and refuses overwrite',()=>{const temp=fs.mkdtempSync(path.join(os.tmpdir(),'ywca-release-test-'));try{const file=path.join(temp,'fixture.zip'),out=path.join(temp,'new');fs.writeFileSync(file,zip(fixture()));const m=extractVerified(file,out);assert.equal(m.files.length,2);assert.equal(fs.readFileSync(path.join(out,'frontend/dist/index.html'),'utf8'),'<html>SYNTHETIC ONLY</html>');assert.throws(()=>extractVerified(file,out));}finally{fs.rmSync(temp,{recursive:true,force:true});}});
test('collect preserves file bytes in stable path order',()=>{const temp=fs.mkdtempSync(path.join(os.tmpdir(),'ywca-release-order-'));try{fs.writeFileSync(path.join(temp,'z'),'z');fs.writeFileSync(path.join(temp,'a'),'a');assert.deepEqual(collect(temp).map(x=>x.path),['a','z']);}finally{fs.rmSync(temp,{recursive:true,force:true});}});

for(const n of ['CON','safe/nul.txt','safe/com1','safe/name.','safe/name ','safe/name?.txt'])test('Windows unsafe path refused '+n,()=>assert.throws(()=>safeName(n)));
test('ZIP opens with independent Windows .NET decoder',{skip:process.platform!=='win32'},()=>{
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'ywca-release-independent-'));
 try{
  const file=path.join(temp,'fixture.zip'),out=path.join(temp,'expanded'),rows=fixture();fs.writeFileSync(file,zip(rows));
  // Static command only: paths are data, not interpolated PowerShell. Direct framework loading avoids module auto-discovery/compiler startup.
  const command="$ErrorActionPreference='Stop';$null=[System.Reflection.Assembly]::Load('System.IO.Compression.FileSystem, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b77a5c561934e089');[System.IO.Compression.ZipFile]::ExtractToDirectory($env:YWCA_RELEASE_TEST_ZIP,$env:YWCA_RELEASE_TEST_EXTRACT);";
  const r=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(command,'utf16le').toString('base64')],{env:{...process.env,YWCA_RELEASE_TEST_ZIP:file,YWCA_RELEASE_TEST_EXTRACT:out},encoding:'utf8',windowsHide:true,timeout:30000});
  assert.equal(r.status,0,'Native independent ZIP extraction failed.');
  assert.deepEqual(collect(out).map(row=>row.path).sort(),rows.map(row=>row.path).sort(),'Independent extraction must contain exactly all fixture entries.');
  for(const row of rows)assert.deepEqual(fs.readFileSync(path.join(out,...row.path.split('/'))),row.bytes,'Independent entry bytes differ: '+row.path);
 }finally{fs.rmSync(temp,{recursive:true,force:true});}
});

for(const key of ['passed','failed','skipped'])test('missing backend counter refused '+key,()=>{const a=authority();delete a.qualification.suites.backend[key];assert.throws(()=>validateAuthority(a));});
test('package output creates missing parents and refuses an existing output directory',()=>{
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'ywca-package-output-'));
 try{
  const output=path.join(temp,'artifacts','release');
  createPackageOutput(output);
  const sentinel=path.join(output,'keep.txt');
  fs.writeFileSync(sentinel,'preserve');
  assert.throws(()=>createPackageOutput(output),{code:'EEXIST'});
  assert.equal(fs.readFileSync(sentinel,'utf8'),'preserve');
 }finally{fs.rmSync(temp,{recursive:true,force:true});}
});
