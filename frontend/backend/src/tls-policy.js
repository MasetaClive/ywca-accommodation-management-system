import fs from 'node:fs';import path from 'node:path';import {isIP} from 'node:net';import {X509Certificate,createPrivateKey} from 'node:crypto';import {createSecureContext} from 'node:tls';
export function validateTls(config,{required=false,now=Date.now()}={}){
 const certPath=config.ACCOMMO_TLS_CERT,keyPath=config.ACCOMMO_TLS_KEY;
 if(!certPath&&!keyPath){if(required)throw Error('Trusted HTTPS certificate and private key are required for production LAN hosting. Cleartext LAN access is disabled.');return undefined;}
 if(!certPath||!keyPath)throw Error('Configure both TLS certificate and private key.');
 for(const p of [certPath,keyPath])if(!path.isAbsolute(p)||/^[\\/]{2}/.test(p))throw Error('TLS paths must be explicit local absolute paths.');
 try{
  const cert=fs.readFileSync(certPath),key=fs.readFileSync(keyPath),leaf=new X509Certificate(cert);
  if(Date.parse(leaf.validFrom)>now||Date.parse(leaf.validTo)<=now||!leaf.checkPrivateKey(createPrivateKey(key)))throw Error('Invalid certificate/key');
  const name=config.ACCOMMO_TLS_SERVER_NAME;
  if(required&&!name)throw Error('Missing certificate hostname');
  if(name&&!(isIP(name)?leaf.checkIP(name):leaf.checkHost(name,{subject:'never'})))throw Error('Certificate hostname mismatch');
  const options={cert,key,minVersion:'TLSv1.2'};createSecureContext(options);return options;
 }catch{throw Error('TLS certificate/key validation failed: check file access, validity dates, matching key and ACCOMMO_TLS_SERVER_NAME.');}
}
