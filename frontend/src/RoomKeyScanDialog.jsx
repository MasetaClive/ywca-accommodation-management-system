import { useEffect, useRef, useState } from 'react';
import { createScanSubmission, trapDialogFocus, validRoomKeyFormat } from './roomKeyScan.js';
import './RoomKeys.css';

export default function RoomKeyScanDialog({ target, onScan, onClose, loadCheckoutRequirements }) {
  const [barcode, setBarcode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const input = useRef(null);
  const confirm = useRef(null);
  const pending = useRef(false);
  const [submit] = useState(() => createScanSubmission(onScan));
  const [loadRequirements] = useState(() => loadCheckoutRequirements);
  const [checkoutRule, setCheckoutRule] = useState(null);
  useEffect(() => {
    if (target.direction !== 'out') return;
    let cancelled = false;
    Promise.resolve().then(() => loadRequirements(target.bookingId)).then(rule => {
      if (!cancelled) setCheckoutRule(rule);
    }).catch(e => { if (!cancelled) setError(e.message); });
    return () => { cancelled = true; };
  }, [target.direction, target.bookingId, loadRequirements]);
  const legacy = target.direction === 'out' && checkoutRule?.legacyCheckoutAllowed === true;
  const rulePending = target.direction === 'out' && !checkoutRule;
  useEffect(() => { if (legacy) confirm.current?.focus(); else if (!rulePending) input.current?.focus(); }, [legacy,rulePending]);
  useEffect(() => {
    const previous = document.activeElement;
    input.current?.focus();
    return () => previous?.focus();
  }, []);
  async function scan(event) {
    event.preventDefault();
    if (pending.current || rulePending) return;
    if (!legacy && !barcode.trim()) { setError('Scan the room key barcode.'); input.current?.focus(); return; }
    if (!legacy && !validRoomKeyFormat(barcode)) { setError('Room key barcode must contain exactly 40 digits.'); input.current?.focus(); return; }
    pending.current = true; setBusy(true); setError('');
    try { await submit(barcode); }
    catch (e) { setError(e.message); input.current?.focus(); input.current?.select(); }
    finally { pending.current = false; setBusy(false); }
  }
  return <div className="room-key-overlay" onKeyDown={e => { trapDialogFocus(e); if (e.key === 'Escape' && !pending.current) onClose(); }}>
    <section className="room-key-dialog card" role="dialog" aria-modal="true" aria-labelledby="room-key-heading">
      <h2 id="room-key-heading">{legacy ? 'Legacy guest checkout' : `Scan key to ${target.direction === 'in' ? 'check in' : 'check out'}`}</h2>
      <p>Room {target.roomNumber}{target.bedNumber != null && ` · Bed ${target.bedNumber}`} · Booking #{target.bookingId} · {target.guestName}</p>
      <p>{legacy ? 'The server identified this stay as checked in before barcode activation. Authorized checkout is allowed without a barcode for this stay only.' : 'Scan the room key or enter its 40 digits manually, then press Enter if your scanner does not add it.'}</p>
      <form onSubmit={scan}>
        {!legacy && <>
        <label htmlFor="room-key-scan">Room key barcode</label>
        <input id="room-key-scan" ref={input} autoComplete="off" inputMode="numeric" value={barcode}
          readOnly={busy || rulePending} aria-busy={busy || rulePending} onChange={e => setBarcode(e.target.value)} aria-describedby="room-key-feedback" />
        </>}
        <p id="room-key-feedback" role={error ? 'alert' : 'status'}>{error || (rulePending ? 'Checking checkout requirements…' : busy ? 'Completing operation…' : legacy ? 'Ready for authorized legacy checkout.' : 'Ready to scan.')}</p>
        <div className="room-key-actions"><button className="btn btn-secondary" type="button" disabled={busy} onClick={onClose}>Cancel</button>
          <button ref={confirm} className="btn btn-primary" disabled={busy || rulePending}>Confirm {target.direction === 'in' ? 'check-in' : 'check-out'}</button></div>
      </form>
    </section>
  </div>;
}
