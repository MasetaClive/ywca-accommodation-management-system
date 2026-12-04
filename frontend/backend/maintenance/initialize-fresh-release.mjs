import {assertQualifiedRuntime} from '../src/runtime-policy.js';
assertQualifiedRuntime();
import {validStaffPassword} from '../src/staff-password.js';
// Offline fresh-install initialization only. Refuses an existing database.
import fs from 'node:fs';import path from 'node:path';import dotenv from 'dotenv';
const at=process.argv.indexOf('--config'),file=process.argv[at+1];if(at<0||!file||!path.isAbsolute(file))throw Error('Explicit --config required');const cfg=dotenv.parse(fs.readFileSync(file));
if(!cfg.ACCOMMO_DB_PATH||!path.isAbsolute(cfg.ACCOMMO_DB_PATH)||fs.existsSync(cfg.ACCOMMO_DB_PATH))throw Error('Fresh installation requires a new explicit database path; existing files are never replaced.');
let input='';for await(const part of process.stdin)input+=part;const secret=JSON.parse(input);input='';
const validEmail=v=>typeof v==='string'&&/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v);
if(!validEmail(secret.managerEmail)||!validEmail(secret.matronEmail)||secret.managerEmail.toLowerCase()===secret.matronEmail.toLowerCase()||[secret.managerPassword,secret.matronPassword].some(v=>!validStaffPassword(v,14))||secret.managerPassword===secret.matronPassword)throw Error('Use distinct passwords of at least 14 characters and at most 72 UTF-8 bytes, with valid unique staff emails. No values are logged.');
if(!cfg.JWT_SECRET||Buffer.byteLength(cfg.JWT_SECRET)<32||cfg.JWT_SECRET==='dev-secret-change-me'||cfg.ACCOMMO_HOST!=='127.0.0.1'||cfg.ACCOMMO_ENABLE_SHIFT_POSTING_SCHEMA!=='0'||cfg.ACCOMMO_ENABLE_SHIFT_JOURNAL_SCHEMA!=='0')throw Error('Secure loopback/export-only installation configuration required.');
fs.mkdirSync(path.dirname(cfg.ACCOMMO_DB_PATH),{recursive:true});const fd=fs.openSync(cfg.ACCOMMO_DB_PATH,'wx');fs.closeSync(fd);Object.assign(process.env,cfg,{DOTENV_CONFIG_PATH:file,ACCOMMO_DEPLOYMENT:'local'});
const {db,initializeDatabase,runInTransaction,closeDatabase}=await import('../src/db.js');
try{initializeDatabase({ADMIN_EMAIL:secret.managerEmail,ADMIN_PASSWORD:secret.managerPassword,MATRON_EMAIL:secret.matronEmail,MATRON_PASSWORD:secret.matronPassword});for(const key of Object.keys(secret))secret[key]='';
 const {initializeStaffAudit}=await import('../src/auth.js'),{initializeAccountingSchema}=await import('../src/accounting/schema.js'),{initializeRoomKeySchema}=await import('../src/room-keys.js'),{initializeCustomerTypes}=await import('../src/customer-types.js'),{initializeReconciliation}=await import('../src/reconciliation.js');
 runInTransaction(()=>{initializeStaffAudit(db);initializeAccountingSchema(db);initializeCustomerTypes(db);initializeRoomKeySchema(db);initializeReconciliation(db);});
 if(db.prepare('PRAGMA integrity_check').get().integrity_check!=='ok'||db.prepare('PRAGMA foreign_key_check').all().length)throw Error('Fresh-install integrity verification failed');
 console.log(JSON.stringify({initialized:true,newDatabaseOnly:true,roles:['manager','matron'],businessRows:0,journalIntegration:false}));
}finally{closeDatabase();}
