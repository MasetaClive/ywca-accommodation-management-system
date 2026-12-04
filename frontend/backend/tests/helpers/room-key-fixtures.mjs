import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { resolveIsolatedDbPath } from './db-isolation.mjs';

// Existing regression scenarios now issue a physical key as part of their fixture.
// Explicit barcode values are never replaced, including deliberately invalid ones.
export function withRoomKey(dbPath, path, options) {
  const match = /^\/bookings\/(\d+)\/check-(in|out)$/.exec(path);
  if (!match || options.method !== 'POST') return options;
  const body = JSON.parse(options.body || '{}');
  if (Object.hasOwn(body, 'barcode')) return options;
  const db = new DatabaseSync(resolveIsolatedDbPath({ ACCOMMO_DB_PATH: dbPath }));
  try {
    db.exec('PRAGMA busy_timeout=5000');
    const booking = db.prepare('SELECT room_id FROM bookings WHERE id=?').get(Number(match[1]));
    if (!booking) return options;
    let key = db.prepare('SELECT barcode FROM room_key_barcodes WHERE room_id=? AND active=1').get(booking.room_id);
    if (!key) {
      const barcode = BigInt('0x' + randomBytes(16).toString('hex')).toString().padStart(40, '0');
      const manager = db.prepare("SELECT id FROM users WHERE role='manager' LIMIT 1").get();
      db.prepare('INSERT INTO room_key_barcodes (room_id,barcode,created_at,created_by_user_id) VALUES (?,?,?,?)').run(booking.room_id, barcode, new Date().toISOString(), manager.id);
      key = { barcode };
    }
    return { ...options, body: JSON.stringify({ ...body, barcode: key.barcode }) };
  } finally { db.close(); }
}
