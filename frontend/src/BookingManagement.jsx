import { useState } from 'react';

export default function BookingManagement({bookings, rooms, apiRequest, onChanged, captureErrorGeneration=()=>undefined, money, dateLabel, localDateTime}) {
  const [id,setId] = useState('');
  const [panel,setPanel] = useState(null);
  const [draft,setDraft] = useState(null);
  const [quote,setQuote] = useState(null);
  const [reason,setReason] = useState('');
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const [info,setInfo] = useState('');
  const current = bookings.find(b => b.id === Number(id));
  const booking = panel?.details.booking;
  const payment = panel?.details.payment;
  const restriction = panel?.details.restriction;

  async function action(work) {
    setBusy(true);
    setError('');
    setInfo('');
    try { await work(); }
    catch (err) { setError(err.message || 'Booking request failed.'); }
    finally { setBusy(false); }
  }

  function open(mode) {
    setPanel(null);
    setQuote(null);
    setReason('');
    return action(async () => {
      const details = await apiRequest('/bookings/' + id + '/manage');
      const b = details.booking;
      const start = b.checkInExpectedAt ? new Date(b.checkInExpectedAt) : null;
      const end = b.checkOutExpectedAt ? new Date(b.checkOutExpectedAt) : start && new Date(start.getTime() + b.nights * 86400000);
      const field = date => date && Number.isFinite(date.getTime()) ? localDateTime(date) : '';
      setDraft({roomId:String(b.roomId),start:field(start),end:field(end)});
      setPanel({mode,details});
    });
  }

  function updateDraft(key,value) {
    setDraft(previous => ({...previous,[key]:value}));
    setQuote(null);
    setError('');
  }

  function requestBody() {
    const start = new Date(draft.start), end = new Date(draft.end);
    if (!draft.roomId || !Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end <= start) {
      throw Error('Choose a room and a checkout date and time after check-in.');
    }
    return {revision:booking.revision,roomId:Number(draft.roomId),checkInExpectedAt:start.toISOString(),checkOutExpectedAt:end.toISOString()};
  }

  function preview(event) {
    event.preventDefault();
    setQuote(null);
    return action(async () => setQuote(await apiRequest('/bookings/' + id + '/amendment-quote', {
      method:'POST',body:JSON.stringify(requestBody()),
    })));
  }

  function commit(mode) {
    const cancel = mode === 'cancel';
    if (cancel && reason.trim().length < 5) { setError('Enter a cancellation reason of at least 5 characters.'); return; }
    if (restriction || (!cancel && (!quote || quote.restriction))) return;
    const warning = cancel
      ? 'Cancel ' + (booking.bookingNumber || '#' + booking.id) + '? The booking history will be kept. No refund or payment change will be made.'
      : 'Save the amended booking total of ' + money(quote.total) + '?';
    if (!window.confirm(warning)) return;
    const errorGeneration=captureErrorGeneration();
    return action(async () => {
      const body = cancel ? {revision:booking.revision,reason:reason.trim()} : {...requestBody(),quotedTotal:quote.total};
      const result = await apiRequest('/bookings/' + id + '/' + mode,{method:'POST',body:JSON.stringify(body)});
      setPanel(null);
      setQuote(null);
      await onChanged(booking.id, mode, result.message,errorGeneration);
    });
  }

  return <details>
    <summary>Manage existing bookings</summary>
    <label htmlFor="manage-booking">Booking</label>
    <select id="manage-booking" value={id} disabled={busy} onChange={event => {
      setId(event.target.value);setPanel(null);setQuote(null);setError('');setInfo('');
    }}>
      <option value="">Select a booking</option>
      {bookings.map(b => <option key={b.id} value={b.id}>{b.bookingNumber || '#' + b.id} · {b.guestName} · {b.status}</option>)}
    </select>
    {current && <p>Current status: {current.status}</p>}
    {current && current.status !== 'expected' && <p>Only bookings awaiting check-in can be cancelled or amended.</p>}
    <div className="btn-group-row">
      <button type="button" className="btn btn-secondary" disabled={busy || current?.status !== 'expected'} onClick={() => open('amend')}>Edit Booking</button>
      <button type="button" className="btn btn-secondary" disabled={busy || current?.status !== 'expected'} onClick={() => open('cancel')}>Cancel Booking</button>
    </div>
    {busy && <p role="status">Working on booking request…</p>}
    {error && <p role="alert">{error}</p>}
    {info && <p role="status">{info}</p>}
    {panel && <section aria-label={panel.mode === 'cancel' ? 'Cancel selected booking' : 'Edit selected booking'}>
      <h3>{booking.bookingNumber || '#' + booking.id}</h3>
      <p>Status: {booking.status}. Room {rooms.find(r => r.id === booking.roomId)?.number}{booking.bedNumber != null && ` · Bed ${booking.bedNumber}`}. Current total: {money(booking.total)}.</p>
      <p>Check-in: {booking.checkInExpectedAt ? dateLabel(booking.checkInExpectedAt) : 'Not recorded'}. Checkout: {booking.checkOutExpectedAt ? dateLabel(booking.checkOutExpectedAt) : 'Based on booked nights'}.</p>
      <p>Verified: {money(payment.verified)}. Pending: {money(payment.pending)}. Payment records: {payment.records}. Current balance: {money(Math.max(0, Number(booking.total) - payment.verified))}.</p>
      <p>No automatic refunds or changes to payments or receipts.</p>
      {restriction && <p role="alert">{restriction}</p>}
      {panel.mode === 'cancel' ? <>
        <label htmlFor="cancel-reason">Cancellation reason</label>
        <input id="cancel-reason" maxLength={500} value={reason} disabled={busy || !!restriction} onChange={e => setReason(e.target.value)} />
        <button type="button" className="btn btn-danger" disabled={busy || !!restriction} onClick={() => commit('cancel')}>Confirm Cancellation</button>
      </> : <>
        <form onSubmit={preview}>
          <fieldset disabled={busy}>
            <label htmlFor="amend-room">Proposed room</label>
            <select id="amend-room" disabled={booking.bedNumber != null} value={draft.roomId} onChange={e => updateDraft('roomId',e.target.value)}>
              {rooms.map(room => <option key={room.id} value={room.id}>{room.number} · {room.bedType}</option>)}
            </select>
            <label htmlFor="amend-start">Proposed check-in</label>
            <input id="amend-start" type="datetime-local" required value={draft.start} onChange={e => updateDraft('start',e.target.value)} />
            <label htmlFor="amend-end">Proposed checkout</label>
            <input id="amend-end" type="datetime-local" required value={draft.end} onChange={e => updateDraft('end',e.target.value)} />
            <button className="btn btn-secondary">Review Price</button>
          </fieldset>
        </form>
        {quote && <>
          <p>New total: {money(quote.total)}. Change: {money(quote.difference)}. Outstanding: {money(quote.outstanding)}. Overpayment: {money(quote.overpayment)}.</p>
          {quote.restriction && quote.restriction !== restriction && <p role="alert">{quote.restriction}</p>}
          <button type="button" className="btn btn-primary" disabled={busy || !!restriction || !!quote.restriction} onClick={() => commit('amend')}>Save Amendment</button>
        </>}
      </>}
    </section>}
  </details>;
}
