import {useRef,useState} from 'react';

export default function BookingManagement({bookings,rooms,apiRequest,onChanged,captureErrorGeneration=()=>undefined,money,dateLabel,localDateTime,userRole}) {
  const [id,setId]=useState(''),[panel,setPanel]=useState(null),[draft,setDraft]=useState(null),[quote,setQuote]=useState(null);
  const [reason,setReason]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[info,setInfo]=useState('');
  const working=useRef(false);
  const current=bookings.find(b=>b.id===Number(id)),booking=panel?.details.booking,payment=panel?.details.payment;
  const restriction=panel?.mode==='cancel'?(panel.details.cancelRestriction??panel.details.restriction):panel?.details.restriction;
  const targetRoom=rooms.find(r=>r.id===Number(draft?.roomId));
  async function action(work) {
    if(working.current)return;
    working.current=true;setBusy(true);setError('');setInfo('');
    try{await work();}catch(err){setError(err.message||'Booking request failed.');}finally{working.current=false;setBusy(false);}
  }
  function open(mode){
    setPanel(null);setQuote(null);setReason('');
    return action(async()=>{const details=await apiRequest('/bookings/'+id+'/manage'),b=details.booking;
      const start=b.checkInExpectedAt?new Date(b.checkInExpectedAt):null,end=b.checkOutExpectedAt?new Date(b.checkOutExpectedAt):start&&new Date(start.getTime()+b.nights*86400000);
      const field=d=>d&&Number.isFinite(d.getTime())?localDateTime(d):'';
      setDraft({roomId:String(b.roomId),bedNumber:b.bedNumber==null?'':String(b.bedNumber),start:field(start),end:field(end),correctPrice:false,correctedTotal:String(b.total),useCurrentPolicy:false});setPanel({mode,details});
    });
  }
  function updateDraft(key,value){setDraft(previous=>({...previous,[key]:value,...(key==='roomId'?{bedNumber:''}:{})}));setQuote(null);setError('');}
  function requestBody(){
    const start=new Date(draft.start),end=new Date(draft.end);
    if(!draft.roomId||!Number.isFinite(start.getTime())||!Number.isFinite(end.getTime())||end<=start)throw Error('Choose a room and a checkout date and time after check-in.');
    const body={revision:booking.revision,roomId:Number(draft.roomId),bedNumber:draft.bedNumber===''?null:Number(draft.bedNumber),checkInExpectedAt:start.toISOString(),checkOutExpectedAt:end.toISOString()};
    if(draft.correctPrice){if(!/^\d+(?:\.\d{1,2})?$/.test(draft.correctedTotal))throw Error('Enter a nonnegative corrected total with at most two decimal places.');body.correctedTotal=Number(draft.correctedTotal);}
    if(draft.useCurrentPolicy)body.useCurrentPolicy=true;
    if(draft.correctPrice||draft.useCurrentPolicy){if(reason.trim().length<5)throw Error('Enter a correction reason of at least 5 characters.');body.priceCorrectionReason=reason.trim();}
    return body;
  }
  function preview(event){event.preventDefault();setQuote(null);return action(async()=>setQuote(await apiRequest('/bookings/'+id+'/amendment-quote',{method:'POST',body:JSON.stringify(requestBody())})));}
  function commit(mode){
    const cancel=mode==='cancel';
    if(cancel&&reason.trim().length<5){setError('Enter a cancellation reason of at least 5 characters.');return;}
    if(restriction||(!cancel&&(!quote||quote.restriction)))return;
    const warning=cancel?'Cancel '+(booking.bookingNumber||'#'+booking.id)+'? History will be kept. No refund or payment change will be made.':'Save the amended booking total of '+money(quote.total)+'? Existing payments and receipts will be retained.';
    if(!window.confirm(warning))return;
    const errorGeneration=captureErrorGeneration();
    return action(async()=>{const body=cancel?{revision:booking.revision,reason:reason.trim()}:{...requestBody(),quotedTotal:quote.total};
      const result=await apiRequest('/bookings/'+id+'/'+mode,{method:'POST',body:JSON.stringify(body)});setPanel(null);setQuote(null);await onChanged(booking.id,mode,result.message,errorGeneration);
    });
  }
  function revokeCredit(){
    if(reason.trim().length<5){setError('Enter a credit-revocation reason of at least 5 characters.');return;}
    const owner=captureErrorGeneration();return action(async()=>{const result=await apiRequest('/bookings/'+id+'/credit-exception/revoke',{method:'POST',body:JSON.stringify({revision:booking.revision,reason:reason.trim()})});const details=await apiRequest('/bookings/'+id+'/manage');setPanel(previous=>({...previous,details}));setQuote(null);setReason('');await onChanged(booking.id,'credit-revoke',result.message,owner);});
  }
  return <details><summary>Manage existing bookings</summary>
    <label htmlFor="manage-booking">Booking</label><select id="manage-booking" value={id} disabled={busy} onChange={e=>{setId(e.target.value);setPanel(null);setQuote(null);setError('');setInfo('');}}><option value="">Select a booking</option>{bookings.map(b=><option key={b.id} value={b.id}>{b.bookingNumber||'#'+b.id} · {b.guestName} · {b.status}</option>)}</select>
    {current&&<p>Current status: {current.status}</p>}{current&&current.status!=='expected'&&<p>Only bookings awaiting check-in can be cancelled or amended.</p>}
    <div className="btn-group-row"><button type="button" className="btn btn-secondary" disabled={busy||current?.status!=='expected'} onClick={()=>open('amend')}>Edit Booking</button><button type="button" className="btn btn-secondary" disabled={busy||current?.status!=='expected'} onClick={()=>open('cancel')}>Cancel Booking</button></div>
    {busy&&<p role="status">Working on booking request…</p>}{error&&<p role="alert">{error}</p>}{info&&<p role="status">{info}</p>}
    {panel&&<section aria-label={panel.mode==='cancel'?'Cancel selected booking':'Edit selected booking'}><h3>{booking.bookingNumber||'#'+booking.id}</h3>
      <p>Status: {booking.status}. Room {rooms.find(r=>r.id===booking.roomId)?.number}{booking.bedNumber!=null&&` · Bed ${booking.bedNumber}`}. Current total: {money(booking.total)}.</p>
      <p>Check-in: {booking.checkInExpectedAt?dateLabel(booking.checkInExpectedAt):'Not recorded'}. Checkout: {booking.checkOutExpectedAt?dateLabel(booking.checkOutExpectedAt):'Based on booked nights'}.</p>
      <p>Verified: {money(payment.verified)}. Pending: {money(payment.pending)}. Payment records: {payment.records}. Current balance: {money(Math.max(0,Number(booking.total)-payment.verified))}.</p><p>No automatic refunds or changes to payments or receipts. Original receipt booking details are retained.</p>
      {restriction&&<p role="alert">{restriction}</p>}
      {panel.details.creditException&&userRole==='manager'&&<div><label htmlFor="credit-revoke-reason">Credit revocation reason</label><input id="credit-revoke-reason" value={reason} maxLength={500} disabled={busy} onChange={e=>setReason(e.target.value)}/><button type="button" className="btn btn-secondary" disabled={busy} onClick={revokeCredit}>Revoke credit exception</button></div>}
      {panel.mode==='cancel'?<><label htmlFor="cancel-reason">Cancellation reason</label><input id="cancel-reason" maxLength={500} value={reason} disabled={busy||!!restriction} onChange={e=>setReason(e.target.value)}/><button type="button" className="btn btn-danger" disabled={busy||!!restriction} onClick={()=>commit('cancel')}>Confirm Cancellation</button></>:<>
        <form noValidate onSubmit={preview}><fieldset disabled={busy}>
          <label htmlFor="amend-room">Proposed room</label><select id="amend-room" value={draft.roomId} onChange={e=>updateDraft('roomId',e.target.value)}>{rooms.map(room=><option key={room.id} value={room.id}>{room.number} · {room.bedType}</option>)}</select>
          {targetRoom?.bedCount>0&&<><label htmlFor="amend-bed">Proposed bed</label><select id="amend-bed" required value={draft.bedNumber} onChange={e=>updateDraft('bedNumber',e.target.value)}><option value="">Select a bed</option>{Array.from({length:targetRoom.bedCount},(_,i)=><option key={i+1} value={i+1}>Bed {i+1}</option>)}</select></>}
          <label htmlFor="amend-start">Proposed check-in</label><input id="amend-start" type="datetime-local" required value={draft.start} onChange={e=>updateDraft('start',e.target.value)}/>
          <label htmlFor="amend-end">Proposed checkout</label><input id="amend-end" type="datetime-local" required value={draft.end} onChange={e=>updateDraft('end',e.target.value)}/>
          <label><input type="checkbox" checked={draft.correctPrice} onChange={e=>updateDraft('correctPrice',e.target.checked)}/>Correct booking price</label>
          {draft.correctPrice&&<><label htmlFor="amend-total">Corrected booking total</label><input id="amend-total" inputMode="decimal" required value={draft.correctedTotal} onChange={e=>updateDraft('correctedTotal',e.target.value)}/></>}
          <label><input type="checkbox" checked={draft.useCurrentPolicy} onChange={e=>updateDraft('useCurrentPolicy',e.target.checked)}/>Use current configured payment policy for this correction</label>
          {(draft.correctPrice||draft.useCurrentPolicy)&&<><label htmlFor="amend-reason">Correction reason</label><input id="amend-reason" value={reason} maxLength={500} required onChange={e=>{setReason(e.target.value);setQuote(null);}}/></>}
          <button className="btn btn-secondary">Review Price</button></fieldset></form>
        {quote&&<><p>New total: {money(quote.total)}. Change: {money(quote.difference)}. Outstanding: {money(quote.outstanding)}. Overpayment: {money(quote.overpayment)}.</p><p>Pricing: {quote.pricingSource}. Required verified payment: {money(quote.required)}.</p>{quote.restriction&&quote.restriction!==restriction&&<p role="alert">{quote.restriction}</p>}<button type="button" className="btn btn-primary" disabled={busy||!!restriction||!!quote.restriction} onClick={()=>commit('amend')}>Save Amendment</button></>}
      </>}
    </section>}
  </details>;
}
