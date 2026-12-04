import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {prepareEvidence} from './evidence.js';
let stage='input';
try {
  const input=JSON.parse(fs.readFileSync(0,'utf8'));
  stage='manifest';
  const inventory=JSON.parse(fs.readFileSync(input.inventoryFile,'utf8'));
  stage='source-hashes';
  const files=inventory.credentialBearingLogs.map(entry=>{
    if(createHash('sha256').update(fs.readFileSync(entry.file)).digest('hex')!==entry.sha256) throw new Error('Evidence changed.');
    return entry.file;
  });
  stage='encryption-write';
  const metadata=prepareEvidence(files,input.output,Buffer.from(input.archiveKeyBase64,'base64'));
  stage='verified-hashes';
  if(metadata.some((value,i)=>value.sha256!==inventory.credentialBearingLogs[i].sha256)) throw new Error('Evidence changed.');
  console.log(JSON.stringify({status:'encrypted-and-verified',files:metadata.length}));
} catch {
  console.error(JSON.stringify({status:'failed',stage,message:'Evidence packaging failed. Preserve originals and any encrypted output; review approved inputs without displaying secret data.'}));
  process.exitCode=1;
}
