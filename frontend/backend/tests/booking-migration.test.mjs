import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createIsolatedDbEnv, assertIsolated, fingerprintLiveDb, assertLiveDbUnchanged, cleanupIsolatedDb } from './helpers/db-isolation.mjs';

test('adding checkout and booking-management fields preserves historical rows and timestamps', async () => {
  const iso = createIsolatedDbEnv('booking-migration');
  const snapshot = fingerprintLiveDb();
  assertIsolated();
  const { db, initializeDatabase } = await import('../src/db.js');
  try {
    initializeDatabase({ ADMIN_EMAIL: 'isolated-manager@example.test', ADMIN_PASSWORD: 'TestPassword123!', MATRON_EMAIL: 'isolated-matron@example.test', MATRON_PASSWORD: 'TestPassword123!' });
    db.exec('ALTER TABLE bookings DROP COLUMN check_out_expected_at');
    db.exec('ALTER TABLE bookings DROP COLUMN cancelled_at; ALTER TABLE bookings DROP COLUMN booking_revision;');
    db.prepare(`INSERT INTO bookings (room_id, guest_name, source, expected_nights, status,
      check_in_expected_at, checked_in_at, checked_out_at, created_at, booking_number, total_amount,
      required_amount, policy_snapshot) VALUES (1, 'Historical Fixture', 'manual', 2, 'checked-out',
      '2020-01-01T10:00:00Z', '2020-01-01T11:00:00Z', '2020-01-03T09:00:00Z', '2020-01-01T09:00:00Z',
      'BKG-2020-000001', 100, 50, '{"mode":"deposit","total":100,"required":50}')`).run();
    // Link the fixture as an already-migrated customer to isolate the new column migration.
    const customer = db.prepare("INSERT INTO clients (name, created_at) VALUES ('Historical Fixture', '2020-01-01T09:00:00Z')").run();
    db.prepare('UPDATE bookings SET client_id = ? WHERE id = 1').run(Number(customer.lastInsertRowid));
    const before = db.prepare('SELECT * FROM bookings WHERE id = 1').get();
    initializeDatabase({});
    const after = db.prepare('SELECT * FROM bookings WHERE id = 1').get();
    assert.equal(after.check_out_expected_at, null);
    assert.equal(after.cancelled_at, null);
    assert.equal(after.booking_revision, 0);
    delete after.check_out_expected_at;
    delete after.cancelled_at;
    delete after.booking_revision;
    assert.deepEqual(after, before);
    assert.ok(db.prepare('PRAGMA table_info(bookings)').all().some(c => c.name === 'check_out_expected_at' && c.notnull === 0));
    initializeDatabase({});
    const again = db.prepare('SELECT * FROM bookings WHERE id = 1').get();
    delete again.check_out_expected_at;
    delete again.cancelled_at;
    delete again.booking_revision;
    assert.deepEqual(again, before);
  } finally {
    db.close();
    assertLiveDbUnchanged(snapshot);
    await cleanupIsolatedDb(iso);
  }
});

test('dormitory migration preserves occupied and reserved rooms, bookings, staff and settings', async () => {
  const iso = createIsolatedDbEnv('dormitory-migration');
  const { db, initializeDatabase } = await import('../src/db.js?dormitory-migration');
  try {
    const randomFixture = (await import('node:crypto')).randomBytes(24).toString('hex');
    initializeDatabase({ADMIN_EMAIL:'manager@migration.synthetic.test',ADMIN_PASSWORD:randomFixture,
      MATRON_EMAIL:'matron@migration.synthetic.test',MATRON_PASSWORD:randomFixture});
    db.exec(`
      DROP INDEX idx_occupied_dormitory_bed;
      DROP TABLE dormitory_bed_cleaning;
      ALTER TABLE bookings DROP COLUMN bed_number;
      ALTER TABLE rooms DROP COLUMN dormitory_bed_price;
      ALTER TABLE rooms DROP COLUMN dormitory_bed_count;
      UPDATE rooms SET bed_type='Dormitory', status='occupied' WHERE id=1;
      UPDATE rooms SET bed_type='Dormitory', status='check-in expected' WHERE id=2;
      INSERT INTO clients (id,name,created_at) VALUES (101,'Synthetic migration guest','2026-01-01'),(102,'Synthetic migration reservation','2026-01-01');
      INSERT INTO bookings (id,room_id,client_id,guest_name,source,expected_nights,status,check_in_expected_at,check_out_expected_at,created_at,total_amount,required_amount,booking_number)
        VALUES (101,1,101,'Synthetic migration guest','manual',1,'checked-in','2026-01-02','2026-01-03','2026-01-01',100,100,'SYNTHETIC-101'),
               (102,2,102,'Synthetic migration reservation','manual',1,'expected','2026-01-02','2026-01-03','2026-01-01',100,100,'SYNTHETIC-102');
      UPDATE clients SET first_name='Synthetic',surname=substr(name,11);
      UPDATE bookings SET policy_snapshot='{"mode":"full"}';
      UPDATE rooms SET current_booking_id=101 WHERE id=1;
      UPDATE rooms SET current_booking_id=102 WHERE id=2;
    `);
    const tables = ['rooms','bookings','clients','users','settings','payments','receipts'];
    const columns = tables.map(table => db.prepare('PRAGMA table_info(' + table + ')').all().map(column => column.name));
    const snapshot = () => {
      const rows = tables.map((table,index) => db.prepare('SELECT ' + columns[index].join(',') + ' FROM ' + table + ' ORDER BY rowid').all());
      return JSON.stringify(rows);
    };
    const before = snapshot();
    initializeDatabase({});
    initializeDatabase({});
    assert.ok(snapshot() === before,"Existing records and account hashes must remain identical.");
    assert.deepEqual(db.prepare('SELECT bed_number FROM bookings ORDER BY id').all().map(b => b.bed_number),[null,null]);
    assert.equal(db.prepare('SELECT count(*) AS n FROM rooms WHERE dormitory_bed_count IS NOT NULL').get().n,0);
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
  } finally {
    db.close();
    await cleanupIsolatedDb(iso);
  }
});
