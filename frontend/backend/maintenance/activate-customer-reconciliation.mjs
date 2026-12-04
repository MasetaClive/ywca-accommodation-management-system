// Explicit, offline additive migration. Does not initialize/reseed the application.
import fs from 'node:fs';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {initializeReconciliation} from '../src/reconciliation.js';
const file=process.env.ACCOMMO_DB_PATH;
if(!process.argv.includes('--apply')||process.env.ACCOMMO_ENABLE_CUSTOMER_RECONCILIATION_SCHEMA!=='1'||!file||!path.isAbsolute(file)||!fs.existsSync(file)) throw Error('Explicit --apply, approved migration flag and existing absolute ACCOMMO_DB_PATH are required. Stop the backend and verify an online backup first.');
const db=new DatabaseSync(file);
try {
 db.exec('PRAGMA foreign_keys=ON;PRAGMA busy_timeout=5000;BEGIN IMMEDIATE');
 if(db.prepare('PRAGMA integrity_check').get().integrity_check!=='ok'||db.prepare('PRAGMA foreign_key_check').all().length)throw Error('Pre-migration database checks failed.');
 for(const table of ['staff_shifts','customer_shift_reports','customer_report_payments','payments','audit_logs'])if(!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(table))throw Error('Required customer-report/accounting schema is missing.');
 initializeReconciliation(db);
 if(db.prepare('PRAGMA foreign_key_check').all().length)throw Error('Migration foreign-key check failed.');
 db.exec('COMMIT');console.log('Additive customer reconciliation schema applied. No historical records rewritten.');
} catch(e) {if(db.isTransaction)db.exec('ROLLBACK');throw e;} finally {db.close();}
