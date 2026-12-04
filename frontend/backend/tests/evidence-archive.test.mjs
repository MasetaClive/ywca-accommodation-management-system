import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomBytes,createHash} from 'node:crypto';
import {prepareEvidence,verifyEvidence} from '../maintenance/evidence.js';
test('authenticated evidence round trip, rejection paths and cleanup',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'ywca-evidence-auth-'));
 const key=randomBytes(32),wrong=randomBytes(32);
 try {
  const files=[1,2,3].map(n=>{const file=path.join(root,n+'.log');fs.writeFileSync(file,'Synthetic evidence '+n);return file;});
  const hashes=files.map(f=>createHash('sha256').update(fs.readFileSync(f)).digest('hex'));
  const archive=path.join(root,'archive.json');
  prepareEvidence(files,archive,key);
  assert.deepEqual(verifyEvidence(archive,key).map(e=>e.sha256),hashes);
  assert.deepEqual(files.map(f=>createHash('sha256').update(fs.readFileSync(f)).digest('hex')),hashes);
  assert.throws(()=>verifyEvidence(archive,wrong));
  assert.throws(()=>prepareEvidence(files,archive,key),/EEXIST/);
  const envelope=JSON.parse(fs.readFileSync(archive));
  const tag=Buffer.from(envelope.tag,'base64');tag[0]^=1;envelope.tag=tag.toString('base64');fs.writeFileSync(archive,JSON.stringify(envelope));
  assert.throws(()=>verifyEvidence(archive,key));
  assert.throws(()=>prepareEvidence(files,path.join(root,'invalid.json'),Buffer.alloc(31)));
 } finally {key.fill(0);wrong.fill(0);fs.rmSync(root,{recursive:true});assert.equal(fs.existsSync(root),false);}
});
