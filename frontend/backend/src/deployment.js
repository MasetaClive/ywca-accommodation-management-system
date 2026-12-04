import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isIPv4 } from 'node:net';
import {validateBinding,isPrivateIPv4} from './network-policy.js';
import {validateTls} from './tls-policy.js';

const env=process.env;
const backend=fileURLToPath(new URL('../',import.meta.url));
export const lan=env.ACCOMMO_DEPLOYMENT==='lan';
if(env.ACCOMMO_DEPLOYMENT && !['local','lan'].includes(env.ACCOMMO_DEPLOYMENT)) throw new Error('Invalid ACCOMMO_DEPLOYMENT.');
export const host=env.ACCOMMO_HOST ?? '127.0.0.1';
validateBinding(env.ACCOMMO_DEPLOYMENT||'local',host);
export const port=Number(env.PORT || 4000);
if(!Number.isInteger(port)||port<1||port>65535) throw new Error('Invalid PORT.');
export const frontendDir=env.ACCOMMO_FRONTEND_DIR ? localPath('ACCOMMO_FRONTEND_DIR') : path.resolve(backend,'../dist');
function localPath(key) {
  const value=env[key];
  // Require a local absolute path. Do not accept UNC, mapped-network assumptions
  // or relative paths whose meaning depends on the Scheduled Task working directory.
  if(!value || !path.isAbsolute(value) || /^[\\/]{2}/.test(value)) throw new Error(key+' must be an absolute local path.');
  return path.resolve(value);
}
export let stopFile,logDir,tls;
// Backup availability is checked separately so a missing backup configuration
// disables backup creation without taking reception offline.
export const backupDir=env.ACCOMMO_BACKUP_DIR;
if(lan) {
  if(!env.ACCOMMO_HOST || !isIPv4(host) || !/^(127\.|10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(host)) throw new Error('Set ACCOMMO_HOST to the approved private IPv4 address or loopback.');
  if(!env.JWT_SECRET || Buffer.byteLength(env.JWT_SECRET)<32 || env.JWT_SECRET==='dev-secret-change-me') throw new Error('Configure a dedicated JWT_SECRET of at least 32 bytes.');
  const database=localPath('ACCOMMO_DB_PATH');
  if(!fs.existsSync(database) || !fs.statSync(database).isFile()) throw new Error('Stage a verified SQLite database before LAN startup.');
  if(!fs.existsSync(path.join(frontendDir,'index.html'))) throw new Error('Build and stage the production frontend before LAN startup.');
  logDir=localPath('ACCOMMO_LOG_DIR');stopFile=localPath('ACCOMMO_STOP_FILE');
  for(const dir of [logDir,path.dirname(stopFile)]) if(!fs.statSync(dir).isDirectory()) throw new Error('Log and control paths must be directories.');
  fs.accessSync(logDir,fs.constants.W_OK);
  fs.accessSync(path.dirname(stopFile),fs.constants.R_OK);
  if(fs.existsSync(stopFile)) throw new Error('Maintenance stop marker exists; clear it only after approved maintenance.');
  tls=validateTls(env,{required:isPrivateIPv4(host)});
  if(!tls && env.ACCOMMO_ALLOW_HTTP!=='1')throw Error('Configure trusted HTTPS, or explicitly allow HTTP for isolated loopback rehearsal.');
}
export function log(event,fields={}) {
  const line=JSON.stringify({time:new Date().toISOString(),event,...fields});
  console.log(line);
  if(logDir) {
    try {fs.appendFileSync(path.join(logDir,'ywca-'+new Date().toISOString().slice(0,10)+'.ndjson'),line+'\n');}
    catch {console.error(JSON.stringify({event:'log-write-failed'}));}
  }
}
