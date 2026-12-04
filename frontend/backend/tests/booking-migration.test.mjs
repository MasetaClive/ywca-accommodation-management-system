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
