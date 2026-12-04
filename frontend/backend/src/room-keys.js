import { randomBytes } from 'node:crypto';
import express from 'express';
import { requireRole } from './auth.js';

export function initializeRoomKeySchema(db) {
  // Called inside the startup write transaction, before the server accepts requests.
  const keysAlreadyExisted = !!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='room_key_barcodes'").get();
  db.exec(`CREATE TABLE IF NOT EXISTS room_key_barcodes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    room_id INTEGER NOT NULL REFERENCES rooms(id),
    barcode TEXT NOT NULL UNIQUE,
    active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
    created_at TEXT NOT NULL,
    created_by_user_id INTEGER NOT NULL REFERENCES users(id),
    revoked_at TEXT,
    revoked_by_user_id INTEGER REFERENCES users(id),
    revocation_reason TEXT
  );
  CREATE UNIQUE INDEX IF NOT EXISTS one_active_room_key ON room_key_barcodes(room_id) WHERE active=1;
  CREATE TABLE IF NOT EXISTS room_key_activation (
    id INTEGER PRIMARY KEY CHECK(id=1),
    activated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS room_key_legacy_checkouts (
    booking_id INTEGER PRIMARY KEY REFERENCES bookings(id),
    room_id INTEGER NOT NULL REFERENCES rooms(id),
    checked_in_at TEXT NOT NULL,
    captured_at TEXT NOT NULL,
    consumed_at TEXT,
    consumed_by_user_id INTEGER REFERENCES users(id)
  );`);
  // Additive guards preserve registry identity and retain revoked values forever.
  db.exec(`CREATE TRIGGER IF NOT EXISTS room_key_format BEFORE INSERT ON room_key_barcodes
    WHEN length(NEW.barcode)!=40 OR NEW.barcode GLOB '*[^0-9]*'
    BEGIN SELECT RAISE(ABORT,'Room key must contain 40 numeric digits'); END;
    CREATE TRIGGER IF NOT EXISTS room_key_identity_immutable BEFORE UPDATE OF barcode,room_id ON room_key_barcodes
    WHEN NEW.barcode!=OLD.barcode OR NEW.room_id!=OLD.room_id
    BEGIN SELECT RAISE(ABORT,'Room key identity cannot be changed'); END;
    CREATE TRIGGER IF NOT EXISTS room_key_no_reactivate BEFORE UPDATE ON room_key_barcodes
    WHEN OLD.active=0 AND (NEW.active!=0 OR (OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS NULL))
    BEGIN SELECT RAISE(ABORT,'Revoked room keys cannot be reactivated'); END;
    CREATE TRIGGER IF NOT EXISTS room_key_history_no_delete BEFORE DELETE ON room_key_barcodes
    BEGIN SELECT RAISE(ABORT,'Room key history must be retained'); END;`);
  const now = new Date().toISOString();
  const firstActivation = db.prepare('INSERT OR IGNORE INTO room_key_activation (id,activated_at) VALUES (1,?)').run(now).changes === 1;
  // Upgrades of an already-active barcode registry never retroactively exempt stays.
  if (firstActivation && !keysAlreadyExisted) {
    // Never enable mandatory scans while silently leaving an occupied stay outside
    // the snapshot. Fail the startup transaction instead of inventing eligibility.
    const inconsistentBookings = db.prepare(`SELECT b.id FROM bookings b LEFT JOIN rooms r ON r.id=b.room_id
      WHERE b.status='checked-in' AND (b.checked_in_at IS NULL OR trim(b.checked_in_at)=''
        OR r.status IS NOT 'occupied' OR r.current_booking_id IS NOT b.id)`).all();
    const inconsistentRooms = db.prepare(`SELECT r.id FROM rooms r WHERE r.status='occupied' AND NOT EXISTS (
      SELECT 1 FROM bookings b WHERE b.id=r.current_booking_id AND b.room_id=r.id
        AND b.status='checked-in' AND b.checked_in_at IS NOT NULL AND trim(b.checked_in_at)<>'')`).all();
    if (inconsistentBookings.length || inconsistentRooms.length) {
      throw new Error(`Barcode activation blocked: inconsistent occupied stays (booking IDs: ${inconsistentBookings.map(b=>b.id).join(', ') || 'none'}; room IDs: ${inconsistentRooms.map(r=>r.id).join(', ') || 'none'}). Review occupancy and actual check-in timestamps before retrying.`);
    }
    db.prepare(`INSERT INTO room_key_legacy_checkouts (booking_id,room_id,checked_in_at,captured_at)
      SELECT b.id,b.room_id,b.checked_in_at,? FROM bookings b JOIN rooms r ON r.id=b.room_id
      WHERE b.status='checked-in' AND b.checked_in_at IS NOT NULL AND b.checked_in_at<>''
        AND r.status='occupied' AND r.current_booking_id=b.id`).run(now);
  }
}
export function roomKeySchemaReady(db) {
  return db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name IN ('room_key_barcodes','room_key_activation','room_key_legacy_checkouts')").get().n === 3
    && !!db.prepare('SELECT id FROM room_key_activation WHERE id=1').get();
}
export function legacyCheckoutEligibility(db, bookingId) {
  if (!roomKeySchemaReady(db)) return null;
  return db.prepare(`SELECT l.booking_id FROM room_key_legacy_checkouts l
    JOIN bookings b ON b.id=l.booking_id AND b.room_id=l.room_id AND b.checked_in_at=l.checked_in_at
    JOIN rooms r ON r.id=l.room_id AND r.current_booking_id=b.id
    WHERE l.booking_id=? AND l.consumed_at IS NULL AND b.status='checked-in' AND r.status='occupied'
      AND NOT EXISTS (SELECT 1 FROM audit_logs a WHERE a.entity_type='booking' AND a.entity_id=b.id
        AND a.action='check-in' AND json_extract(CASE WHEN json_valid(a.details) THEN a.details ELSE '{}' END,'$.roomKeyId') IS NOT NULL)`).get(bookingId);
}
export function generateRoomKeyBarcode() {
  return BigInt('0x' + randomBytes(16).toString('hex')).toString().padStart(40,'0');
}
export function validateRoomKey(db, roomId, value) {
  if (!roomKeySchemaReady(db)) throw Object.assign(new Error('Room key scanning requires approved schema activation and room key assignment.'),{status:503,rejectionReason:'key-schema-unavailable'});
  const barcode=typeof value==='string' ? value.trim() : '';
  if (!barcode) throw Object.assign(new Error('Scan the room key barcode before completing this operation.'),{status:400,rejectionReason:'key-missing'});
  const key=/^\d{40}$/.test(barcode) ? db.prepare('SELECT id,room_id,active,revoked_at FROM room_key_barcodes WHERE barcode=?').get(barcode) : null;
  if (!key || key.room_id!==roomId || key.active!==1 || key.revoked_at) throw Object.assign(new Error('Wrong, unknown or inactive room key. Scan the current key for the selected booking’s room.'),{status:409,rejectionReason:'key-invalid-or-inactive'});
  return key.id;
}
export function roomKeyRouter(db,transaction) {
  const router=express.Router();
  router.use(requireRole(['manager']));
  router.use((_req,res,next)=>roomKeySchemaReady(db)?next():res.status(503).json({message:'Room key management requires an approved additive schema activation.'}));
  const handle=action=>(req,res)=>{try{res.json(action(req));}catch(e){res.status(e.status||500).json({message:e.status?e.message:'Room key operation failed. No key changes were committed.'});}};
  const room=id=>{const value=Number(id);if(!Number.isSafeInteger(value)||value<=0)throw Object.assign(new Error('Invalid room ID.'),{status:400});const row=db.prepare('SELECT id,number FROM rooms WHERE id=?').get(value);if(!row)throw Object.assign(new Error('Room not found.'),{status:404});return row;};
  const reason=value=>{if(typeof value!=='string'||value.trim().length<5||value.trim().length>300)throw Object.assign(new Error('Enter a replacement or revocation reason of 5–300 characters.'),{status:400});return value.trim();};
  function audit(user,action,roomId,details){db.prepare('INSERT INTO audit_logs (actor_user_id,action,entity_type,entity_id,details,created_at) VALUES (?,?,?,?,?,?)').run(user.sub,action,'room',roomId,JSON.stringify(details),new Date().toISOString());}
  router.get('/',handle(()=>({rooms:db.prepare(`SELECT r.id,r.number,k.id AS keyId,k.barcode,k.created_at AS assignedAt FROM rooms r
    LEFT JOIN room_key_barcodes k ON k.room_id=r.id AND k.active=1 AND k.revoked_at IS NULL ORDER BY r.number`).all()})));
  router.get('/:id/history',handle(req=>{const r=room(req.params.id);return {room:r,history:db.prepare('SELECT id,active,created_at,created_by_user_id,revoked_at,revoked_by_user_id,revocation_reason FROM room_key_barcodes WHERE room_id=? ORDER BY id DESC').all(r.id),events:db.prepare("SELECT id,actor_user_id,action,created_at FROM audit_logs WHERE entity_type='room' AND entity_id=? AND action LIKE 'room-key-%' ORDER BY id DESC").all(r.id)};}));
  router.post('/:id/print',handle(req=>transaction(()=>{
    const r=room(req.params.id), keyId=req.body?.keyId;
    if(!Number.isSafeInteger(keyId)||keyId<=0)throw Object.assign(new Error('Select the current room key label before printing.'),{status:400});
    const key=db.prepare('SELECT id AS keyId,barcode,created_at AS assignedAt FROM room_key_barcodes WHERE id=? AND room_id=? AND active=1 AND revoked_at IS NULL').get(keyId,r.id);
    if(!key)throw Object.assign(new Error('This label is no longer current. Refresh the room and print its active key.'),{status:409});
    audit(req.user,'room-key-print-requested',r.id,{keyId:key.keyId});
    return {...key,roomId:r.id,roomNumber:r.number};
  })));
  router.post('/:id',handle(req=>transaction(()=>{
    const r=room(req.params.id),old=db.prepare('SELECT id FROM room_key_barcodes WHERE room_id=? AND active=1').get(r.id);
    const explanation=old?reason(req.body?.reason):null,now=new Date().toISOString();
    if(old)db.prepare('UPDATE room_key_barcodes SET active=0,revoked_at=?,revoked_by_user_id=?,revocation_reason=? WHERE id=?').run(now,req.user.sub,explanation,old.id);
    const barcode=generateRoomKeyBarcode();
    const keyId=Number(db.prepare('INSERT INTO room_key_barcodes (room_id,barcode,created_at,created_by_user_id) VALUES (?,?,?,?)').run(r.id,barcode,now,req.user.sub).lastInsertRowid);
    if(old)audit(req.user,'room-key-revoked',r.id,{keyId:old.id,replacement:true});
    audit(req.user,'room-key-generated',r.id,{keyId});
    audit(req.user,old?'room-key-replaced':'room-key-assigned',r.id,{keyId,revokedKeyId:old?.id||null});
    return {keyId,roomId:r.id,roomNumber:r.number,barcode,assignedAt:now};
  })));
  router.post('/:id/revoke',handle(req=>transaction(()=>{
    const r=room(req.params.id),explanation=reason(req.body?.reason),key=db.prepare('SELECT id FROM room_key_barcodes WHERE room_id=? AND active=1').get(r.id);
    if(!key)throw Object.assign(new Error('This room has no active key barcode.'),{status:409});
    db.prepare('UPDATE room_key_barcodes SET active=0,revoked_at=?,revoked_by_user_id=?,revocation_reason=? WHERE id=?').run(new Date().toISOString(),req.user.sub,explanation,key.id);
    audit(req.user,'room-key-revoked',r.id,{keyId:key.id});return {message:'Key revoked. It can no longer complete check-in or check-out.'};
  })));
  return router;
}
