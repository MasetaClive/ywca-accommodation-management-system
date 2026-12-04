// Read-only compatibility policy. No barcode schema is created and no request can
// add eligibility. Original server audit evidence is durable; this process captures
// a fixed set of already-occupied stays before it accepts any requests.
export function createPreBarcodeCheckoutPolicy(db, activationRequested = false) {
  const fail = (message,status=503) => { throw Object.assign(new Error(message),{status}); };
  function hasBarcodeEvidence() {
    return activationRequested || !!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name GLOB 'room_key_*' LIMIT 1").get()
      || !!db.prepare(`SELECT id FROM audit_logs WHERE action GLOB 'room-key-*'
        OR (action='check-in' AND entity_type='booking' AND json_type(CASE WHEN json_valid(details) THEN details ELSE '{}' END,'$.roomKeyId') IS NOT NULL) LIMIT 1`).get();
  }
  function proof(booking) {
    if (booking.status!=='checked-in' || booking.checked_out_at || !booking.checked_in_at) return null;
    const logs=db.prepare("SELECT id,actor_user_id,details,created_at FROM audit_logs WHERE entity_type='booking' AND entity_id=? AND action='check-in'").all(booking.id);
    if (logs.length!==1 || db.prepare("SELECT id FROM audit_logs WHERE entity_type='booking' AND entity_id=? AND action='check-out' LIMIT 1").get(booking.id)) return null;
    const log=logs[0]; let detail;
    try { detail=JSON.parse(log.details); } catch { return null; }
    const actual=Date.parse(booking.checked_in_at),logged=Date.parse(log.created_at);
    // Old handlers wrote the audit immediately after setting the server timestamp.
    if (!detail || typeof detail!=='object' || Object.hasOwn(detail,'roomKeyId') ||
      typeof detail.paid!=='number' || !Number.isFinite(detail.paid) || detail.paid<0 ||
      typeof detail.required!=='number' || !Number.isFinite(detail.required) || detail.required<0 ||
      typeof detail.exception!=='boolean' || (!detail.exception && detail.paid<detail.required-0.009) ||
      !Number.isFinite(actual) || !Number.isFinite(logged) || logged<actual || logged-actual>60000) return null;
    const actor=db.prepare('SELECT role FROM users WHERE id=?').get(log.actor_user_id);
    if (!actor || !['manager','matron'].includes(actor.role)) return null;
    const room=db.prepare('SELECT status,current_booking_id FROM rooms WHERE id=?').get(booking.room_id);
    if (!room || room.status!=='occupied' || room.current_booking_id!==booking.id) return null;
    return {bookingId:booking.id,roomId:booking.room_id,checkedInAt:booking.checked_in_at,checkInAuditId:log.id,details:log.details,loggedAt:log.created_at};
  }
  const eligible=new Map();
  if (!hasBarcodeEvidence()) {
    for (const booking of db.prepare("SELECT * FROM bookings WHERE status='checked-in'").all()) {
      const value=proof(booking); if (value) eligible.set(booking.id,value);
    }
  }
  function requireEligible(bookingId) {
    if (hasBarcodeEvidence() || !eligible.has(bookingId)) fail('Pre-barcode checkout eligibility is unavailable or ambiguous. Manager review is required; barcode verification has not succeeded.');
    const booking=db.prepare('SELECT * FROM bookings WHERE id=?').get(bookingId);
    const current=booking && proof(booking), saved=eligible.get(bookingId);
    if (!current || JSON.stringify(current)!==JSON.stringify(saved)) fail('Pre-barcode stay evidence changed. Manager review is required.');
    const total=Number(booking.total_amount), required=Number(booking.required_amount);
    if (booking.total_amount===null || booking.required_amount===null || !Number.isFinite(total) || !Number.isFinite(required) || total<0 || required<0) fail('Saved payment and balance requirements are unavailable.');
    const paid=Number(db.prepare("SELECT COALESCE(SUM(amount),0) AS paid FROM payments WHERE booking_id=? AND status='verified' AND voided_at IS NULL").get(bookingId).paid);
    const exception=db.prepare('SELECT id FROM credit_exceptions WHERE booking_id=?').get(bookingId);
    const needed=Math.max(total,required);
    if (!Number.isFinite(paid) || (!exception && paid<needed-0.009)) fail('Verified payment and balance requirements are not met for pre-barcode checkout.',402);
    return {...saved,paid,required:needed,exception:Boolean(exception)};
  }
  return {requireEligible};
}
