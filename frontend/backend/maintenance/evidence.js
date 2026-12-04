import path from 'node:path';
import fs from 'node:fs';
import {createCipheriv,createDecipheriv,randomBytes,createHash} from 'node:crypto';
export function prepareEvidence(files,output,key) {
  if(!Buffer.isBuffer(key)||key.length!==32) throw new Error('Use an approved 256-bit archive key.');
  if(!path.isAbsolute(output) || /(^|[\\/])OneDrive([^\\/]*)?([\\/]|$)/i.test(fs.realpathSync(path.dirname(output)))) throw new Error('Use an approved absolute evidence path outside OneDrive.');
  const entries=files.map(file=>{
    const stat=fs.statSync(file),data=fs.readFileSync(file);
    return {file,size:data.length,mtimeUtc:stat.mtime.toISOString(),sha256:createHash('sha256').update(data).digest('hex'),data:data.toString('base64')};
  });
  const nonce=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,nonce);
  const payload=Buffer.concat([cipher.update(JSON.stringify({version:1,capturedUtc:new Date().toISOString(),entries}),'utf8'),cipher.final()]);
  fs.writeFileSync(output,JSON.stringify({version:1,nonce:nonce.toString('base64'),tag:cipher.getAuthTag().toString('base64'),ciphertext:payload.toString('base64')}),{flag:'wx',mode:0o600});
  return verifyEvidence(output,key).map(({data,...metadata})=>metadata);
}
export function verifyEvidence(file,key) {
  const envelope=JSON.parse(fs.readFileSync(file,'utf8'));
  const decipher=createDecipheriv('aes-256-gcm',key,Buffer.from(envelope.nonce,'base64'));
  decipher.setAuthTag(Buffer.from(envelope.tag,'base64'));
  const payload=JSON.parse(Buffer.concat([decipher.update(Buffer.from(envelope.ciphertext,'base64')),decipher.final()]).toString('utf8'));
  for(const entry of payload.entries) if(createHash('sha256').update(Buffer.from(entry.data,'base64')).digest('hex')!==entry.sha256) throw new Error('Evidence digest mismatch.');
  return payload.entries;
}
