import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {createIsolatedDbEnv,cleanupIsolatedDb,assertIsolated} from './helpers/db-isolation.mjs';
import {initializeRoomKeySchema,generateRoomKeyBarcode} from '../src/room-keys.js';
const credentials=()=>{const password=randomBytes(24).toString('hex');return {ADMIN_EMAIL:'manager@students-upgrade.synthetic.test',ADMIN_PASSWORD:password,MATRON_EMAIL:'matron@students-upgrade.synthetic.test',MATRON_PASSWORD:password};};

test('1.0.4 upgrade adds Students and nullable credit metadata without rewriting existing business rows',async()=>{
 const iso=createIsolatedDbEnv('students-upgrade');assertIsolated();const {db,initializeDatabase}=await import('../src/db.js?students-upgrade');
 try{
  initializeDatabase(credentials());initializeRoomKeySchema(db);
  db.exec("DELETE FROM room_types WHERE name='Students'; ALTER TABLE credit_exceptions DROP COLUMN revoked_at; ALTER TABLE credit_exceptions DROP COLUMN revoked_by_user_id; ALTER TABLE credit_exceptions DROP COLUMN revocation_reason; DROP TABLE receipt_booking_snapshots;");
  db.prepare("UPDATE room_types SET price=37.25 WHERE name='dorm'").run();
  db.exec(`INSERT INTO clients(id,name,first_name,surname,created_at) VALUES(700,'Synthetic Existing Student','Synthetic','Existing Student','2026-01-01');
   INSERT INTO bookings(id,room_id,client_id,guest_name,source,expected_nights,status,check_in_expected_at,check_out_expected_at,created_at,booking_number,total_amount,required_amount,policy_snapshot) VALUES(700,1,700,'Synthetic Existing Student','manual',1,'expected','2026-01-02T10:00:00Z','2026-01-03T10:00:00Z','2026-01-01','SYNTHETIC-UPGRADE',50,50,'{"mode":"full"}');
   INSERT INTO payments(id,booking_id,amount,method,status,paid_at,created_by_user_id,verified_by_user_id,verified_at) VALUES(700,700,50,'cash','verified','2026-01-01',2,1,'2026-01-01');
   INSERT INTO receipts(id,receipt_number,payment_id,booking_id,created_at,created_by_user_id) VALUES(700,'SYNTHETIC-RECEIPT',700,700,'2026-01-01',1);
   INSERT INTO credit_exceptions(booking_id,client_id,approved_by_user_id,reason,amount_paid,outstanding_balance,requirement_snapshot,created_at) VALUES(700,700,1,'Synthetic existing exception',50,0,'{}','2026-01-01');
   INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,details,created_at) VALUES(1,'synthetic-existing-audit','booking',700,'{}','2026-01-01');`);
  db.prepare('INSERT INTO room_key_barcodes(room_id,barcode,created_at,created_by_user_id) VALUES(1,?,?,1)').run(generateRoomKeyBarcode(),'2026-01-01');
  const tables=['rooms','room_types','clients','bookings','payments','receipts','credit_exceptions','users','settings','room_key_barcodes','audit_logs'];
  const columns=tables.map(table=>db.prepare('PRAGMA table_info('+table+')').all().map(c=>c.name));
  const snapshot=()=>tables.map((table,index)=>db.prepare('SELECT '+columns[index].join(',')+' FROM '+table+(table==='room_types'?" WHERE lower(trim(name))<>'students'":'')+' ORDER BY rowid').all());
  const before=snapshot();initializeDatabase({});initializeDatabase({});assert.deepEqual(snapshot(),before);
  assert.equal(db.prepare("SELECT count(*) AS n FROM room_types WHERE lower(trim(name))='students'").get().n,1);assert.equal(db.prepare("SELECT price FROM room_types WHERE name='Students'").get().price,37.25);
  assert.equal(db.prepare('SELECT count(*) AS n FROM receipt_booking_snapshots').get().n,0,'Startup must not backfill historical receipt snapshots');
  const exception=db.prepare('SELECT revoked_at,revoked_by_user_id,revocation_reason FROM credit_exceptions WHERE booking_id=700').get();assert.deepEqual({...exception},{revoked_at:null,revoked_by_user_id:null,revocation_reason:null});
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
 }finally{db.close();await cleanupIsolatedDb(iso);}
});

test('Students catalog preserves custom case-insensitive rates and never fabricates a missing dorm rate',async()=>{
 const iso=createIsolatedDbEnv('students-catalog');assertIsolated();const {db,initializeDatabase}=await import('../src/db.js?students-catalog');
 try{
  initializeDatabase(credentials());db.prepare("UPDATE room_types SET name='students',price=73.21 WHERE name='Students'").run();initializeDatabase({});assert.equal(db.prepare("SELECT price FROM room_types WHERE name='students'").get().price,73.21);assert.equal(db.prepare("SELECT count(*) AS n FROM room_types WHERE lower(trim(name))='students'").get().n,1);
  db.prepare("DELETE FROM room_types WHERE lower(trim(name)) IN ('students','dorm','dormitory')").run();const before=db.prepare('SELECT * FROM room_types ORDER BY id').all();initializeDatabase({});assert.deepEqual(db.prepare('SELECT * FROM room_types ORDER BY id').all(),before);assert.equal(db.prepare("SELECT count(*) AS n FROM room_types WHERE lower(trim(name))='students'").get().n,0);
 }finally{db.close();await cleanupIsolatedDb(iso);}
});
