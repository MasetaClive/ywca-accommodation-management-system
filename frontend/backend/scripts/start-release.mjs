import {assertProtectedConfig} from '../src/protected-config.js';
import {validateBinding} from '../src/network-policy.js';
import {validateTls} from '../src/tls-policy.js';
import {acquireStartLock} from '../../deploy/windows/operations.mjs';
import {assertQualifiedRuntime} from '../src/runtime-policy.js';
// Supported portable release launcher. No fallback operational paths or secret output.
import fs from 'node:fs';import path from 'node:path';import {pathToFileURL} from 'node:url';import dotenv from 'dotenv';import {DatabaseSync} from 'node:sqlite';import bcrypt from 'bcryptjs';
const config=process.argv[process.argv.indexOf('--config')+1];
if(!process.argv.includes('--config')||!config||!path.isAbsolute(config)||!fs.existsSync(config))throw Error('Supply --config with an explicit existing absolute environment file.');
const cfg=dotenv.parse(fs.readFileSync(config));
for(const name of ['ACCOMMO_DB_PATH','ACCOMMO_FRONTEND_DIR','ACCOMMO_BACKUP_DIR','ACCOMMO_LOG_DIR','ACCOMMO_STOP_FILE'])if(!cfg[name]||!path.isAbsolute(cfg[name])||/^[\\/]{2}/.test(cfg[name]))throw Error('Explicit local absolute installation paths are required.');
if(!cfg.JWT_SECRET||Buffer.byteLength(cfg.JWT_SECRET)<32||cfg.JWT_SECRET==='dev-secret-change-me')throw Error('A strong installation-specific JWT secret is required.');
if(!cfg.ACCOMMO_HOST||!cfg.ACCOMMO_DEPLOYMENT)throw Error('Explicit deployment mode and binding are required.');
const binding=validateBinding(cfg.ACCOMMO_DEPLOYMENT,cfg.ACCOMMO_HOST);
validateTls(cfg,{required:binding.privateLan});
assertQualifiedRuntime();
if(cfg.ACCOMMO_DEPLOYMENT==='lan')assertProtectedConfig(config,cfg.ACCOMMO_FRONTEND_DIR);
if(cfg.ACCOMMO_ENABLE_SHIFT_POSTING_SCHEMA!=='0'||cfg.ACCOMMO_ENABLE_SHIFT_JOURNAL_SCHEMA!=='0')throw Error('External accounting/journal initialization is excluded from this release workflow.');
if(!fs.existsSync(cfg.ACCOMMO_DB_PATH))throw Error('Initialize the fresh database explicitly before startup.');
if(fs.existsSync(cfg.ACCOMMO_STOP_FILE))throw Error('Maintenance stop marker exists.');
if(process.platform==='win32'){
  const database=fs.realpathSync.native(cfg.ACCOMMO_DB_PATH);
  const stat=fs.lstatSync(cfg.ACCOMMO_DB_PATH);
  if(!stat.isFile()||stat.nlink!==1)throw Error('The installation database must be an unlinked regular file.');
  await acquireStartLock(path.dirname(database),database);
  if(fs.existsSync(cfg.ACCOMMO_STOP_FILE))throw Error('Maintenance stop marker exists.');
}
const check=new DatabaseSync(cfg.ACCOMMO_DB_PATH,{readOnly:true});try{const users=check.prepare('SELECT role,is_disabled,password_hash FROM users').all();if(!users.some(u=>u.role==='manager'&&!u.is_disabled)||users.some(u=>!u.is_disabled&&bcrypt.compareSync('ChangeMe123!',u.password_hash)))throw Error('Active manager and securely initialized staff credentials required.');}finally{check.close();}
for(const [name,value] of Object.entries(cfg)){if(process.env[name]!==undefined&&process.env[name]!==value)throw Error('Conflicting inherited installation settings.');}
Object.assign(process.env,cfg,{DOTENV_CONFIG_PATH:config});
await import(new URL('../src/server.js',import.meta.url));
