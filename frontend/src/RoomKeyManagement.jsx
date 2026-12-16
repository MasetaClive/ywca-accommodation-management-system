import {useAsyncState} from './useAsyncState.js';
import { createPortal } from 'react-dom';
import { useCallback, useEffect, useRef, useState } from 'react';
import JsBarcode from 'jsbarcode';
import { trapDialogFocus } from './roomKeyScan.js';
import './RoomKeys.css';

function KeyLabel({ room }) {
  const svg = useRef(null);
  useEffect(() => {
    JsBarcode(svg.current, room.barcode, { format: 'CODE128C', width: 2, height: 80, margin: 24, displayValue: false });
  }, [room.barcode]);
  return <div className="room-key-label"><strong>YWCA · Room {room.number}</strong>
    <svg ref={svg} role="img" aria-label={`Code 128 key barcode for room ${room.number}`} />
    <code className="room-key-value">{room.barcode}</code><small>Key #{room.keyId}</small></div>;
}

export default function RoomKeyManagement({ apiRequest }) {
  const requestRef = useRef(apiRequest);
  useEffect(() => { requestRef.current = apiRequest; }, [apiRequest]);
  const request = useCallback((...args) => requestRef.current(...args), []);
  const [rooms, setRooms] = useState([]), [roomId, setRoomId] = useState('');
  const [events, setEvents] = useState([]);
  const [history, setHistory] = useState([]), [reason, setReason] = useState('');
  const [error, setErrorState] = useState(''), [info, setInfo] = useState('');
  const [busy, setBusy] = useState(false), [printing, setPrinting] = useState(null);
  const working = useRef(false);
  const {asyncState,errorOwner,scope}=useAsyncState(setErrorState);const setError=errorOwner.set;
  const live=useRef(null);live.current={roomId,printing};
  const room = rooms.find(r => String(r.id) === roomId);
  const load = useCallback(async () => {
    const ticket=asyncState.begin('key-index');let data;try{data=await request('/admin/room-key-barcodes');}catch(error){if(ticket.current())throw error;return;}if(!ticket.current())return;
    setRooms(data.rooms); setRoomId(previous => previous || String(data.rooms[0]?.id || ''));
  }, [request]);
  useEffect(() => {const owner=errorOwner.capture();Promise.resolve().then(load).catch(e=>{if(scope.active)errorOwner.setIfCurrent(owner,e.message);});},[load]);
  useEffect(() => {
    let cancelled = false;const ticket=asyncState.begin('key-history',()=>live.current.roomId),owner=errorOwner.capture();setHistory([]);setEvents([]);
    if (roomId) request(`/admin/room-key-barcodes/${roomId}/history`).then(data => {
      if (!cancelled&&ticket.current()) { setHistory(data.history); setEvents(data.events || []); }
    }).catch(e => { if (!cancelled&&ticket.current())errorOwner.setIfCurrent(owner,e.message); });
    return () => { cancelled = true; };
  }, [request, roomId, rooms]);
  async function assign(revoke = false) {
    if (working.current || !room) return;
    working.current = true; setBusy(true); setError(''); setInfo('');
    const owner=errorOwner.capture();let saved=false;asyncState.invalidate('key-history','key-index');
    try {
      await request(`/admin/room-key-barcodes/${room.id}${revoke ? '/revoke' : ''}`, {
        method: 'POST', body: JSON.stringify({ reason }),
      });
      saved=true;if(!scope.active)return;asyncState.invalidate('key-history','key-index');setInfo(revoke?'Key revoked.':'Key assigned. Print and attach the current label to the room key.');setReason('');await load();
      setInfo(revoke ? 'Key revoked.' : 'Key assigned. Print and attach the current label to the room key.');
    } catch (e) {if(scope.active)errorOwner.setIfCurrent(owner,(saved?'Key operation saved, but refresh failed. Do not submit again. ':'')+e.message);}
    finally { working.current = false;if(scope.active)setBusy(false); }
  }
  async function printLabel() {
    if (working.current || !printing) return;
    working.current = true; setBusy(true); setError('');
    const owner=errorOwner.capture(),ticket=asyncState.begin('key-print',()=>live.current.printing?.keyId);
    try {
      await request(`/admin/room-key-barcodes/${printing.id}/print`, {method:'POST',body:JSON.stringify({keyId:printing.keyId})});
      if(!ticket.current())return;window.print();
      setInfo('Print requested for the current label. Confirm the physical output before issuing the key.');
      await load();
    } catch(e) {if(ticket.current())errorOwner.setIfCurrent(owner,e.message);}
    finally { working.current=false;if(scope.active)setBusy(false); }
  }
  return <section className="card room-key-management">
    <h3>Room Barcode Management</h3><p>Manager controls. Replacement immediately revokes the previous key barcode.</p>
    {error && <p role="alert">{error}</p>}{info && <p role="status">{info}</p>}
    <label htmlFor="key-room">Room</label><select id="key-room" value={roomId} disabled={busy} onChange={e => { setRoomId(e.target.value); setReason(''); setError(''); setInfo(''); }}>
      {rooms.map(r => <option key={r.id} value={r.id}>Room {r.number}{r.keyId ? ' · Key assigned' : ' · No active key'}</option>)}
    </select>
    {room && <>
      {room.barcode ? <><KeyLabel room={room} /><button className="btn btn-secondary" type="button" disabled={busy} onClick={() => setPrinting({ ...room })}>Print key label</button></> : <p>No active room key barcode.</p>}
      <label htmlFor="key-reason">Replacement / revocation reason (required for an active key)</label>
      <textarea id="key-reason" value={reason} maxLength={300} disabled={busy} onChange={e => setReason(e.target.value)} />
      <div className="room-key-actions"><button className="btn btn-primary" type="button" disabled={busy || (!!room.keyId && reason.trim().length < 5)} onClick={() => assign()}>{room.keyId ? 'Replace key barcode' : 'Generate and assign barcode'}</button>
        {!!room.keyId && <button className="btn btn-danger" type="button" disabled={busy || reason.trim().length < 5} onClick={() => assign(true)}>Revoke key barcode</button>}</div>
      <h4>Key history</h4><ul>{history.map(k => <li key={k.id}>Key #{k.id} · {k.active && !k.revoked_at ? 'Active' : 'Revoked'} · Assigned {new Date(k.created_at).toLocaleString("en-GB", {timeZone:"Africa/Harare"})} by staff #{k.created_by_user_id}
        {k.revoked_at && <> · Revoked {new Date(k.revoked_at).toLocaleString("en-GB", {timeZone:"Africa/Harare"})} by staff #{k.revoked_by_user_id}: {k.revocation_reason}</>}</li>)}</ul>
      <h4>Key activity</h4><ul>{events.map(e => <li key={e.id}>{e.action}  -  {new Date(e.created_at).toLocaleString('en-GB',{timeZone:'Africa/Harare'})}  -  Staff #{e.actor_user_id}</li>)}</ul>
    </>}
    {printing && createPortal(<div className="room-key-overlay room-key-print-overlay" onKeyDown={e => { trapDialogFocus(e); if (e.key === 'Escape' && !working.current) setPrinting(null); }}>
      <section className="room-key-dialog card" role="dialog" aria-modal="true" aria-label="Print room key label">
        {error && <p className="key-print-controls" role="alert">{error}</p>}<KeyLabel room={printing} /><p className="key-print-controls">Print at actual size in black on white. Keep the blank margins around the bars.</p>
        <div className="room-key-actions key-print-controls"><button type="button" autoFocus disabled={busy} className="btn btn-secondary" onClick={() => setPrinting(null)}>Close</button><button type="button" className="btn btn-primary" disabled={busy} onClick={printLabel}>{busy ? 'Authorizing...' : 'Print'}</button></div>
      </section>
    </div>, document.body)}
  </section>;
}
