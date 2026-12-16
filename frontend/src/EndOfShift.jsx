import {useAsyncState} from './useAsyncState.js';
import {useBoundedRefresh} from './useBoundedRefresh.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import './EndOfShift.css';
import { saveJournalFile } from './journalDownload.js';

const date = value => value ? new Date(value).toLocaleString("en-GB", {timeZone:"Africa/Harare"}) : 'Active — not ended';
const methods = { cash: 'Cash', zipit: 'ZIPIT', bank_transfer: 'Bank transfer', other: 'Other historical methods', grand: 'Grand total' };

export default function EndOfShift({ user, apiRequest, currencySymbol }) {
  const requestRef = useRef(apiRequest);
  useEffect(() => { requestRef.current = apiRequest; }, [apiRequest]);
  const request = useCallback((...args) => requestRef.current(...args), []);
  const [index, setIndex] = useState({ shifts: [], batches: [], adapters: [] });
  const [shiftId, setShiftId] = useState('');
  const [summary, setSummary] = useState(null);
  const [customerReport,setCustomerReport]=useState(null);
  const working = useRef(false);
  const [error, setErrorState] = useState('');
  const {asyncState,errorOwner,scope}=useAsyncState(setErrorState);const setError=errorOwner.set;
  const live=useRef(null);live.current={shiftId};
  const [info, setInfo] = useState('');
  const [busy, setBusy] = useState(false);
  const money = amount => currencySymbol + Number(amount || 0).toFixed(2);
  const loadIndex = useCallback(async () => {
    const ticket=asyncState.begin('shift-index');let data;try{data=await request('/end-of-shift');}catch(error){if(ticket.current())throw error;return;}if(!ticket.current())return;setIndex(data);
    setShiftId(previous => previous || String(data.shifts[0]?.id || ''));
  }, [request]);
  useEffect(() => {const owner=errorOwner.capture();Promise.resolve().then(loadIndex).catch(e => {if(scope.active)errorOwner.setIfCurrent(owner,e.message);});}, [loadIndex]);
  useEffect(() => {
    let cancelled = false;const ticket=asyncState.begin('shift-summary',()=>live.current.shiftId),owner=errorOwner.capture();
    Promise.resolve().then(async () => {
      if (!shiftId) { if (!cancelled&&ticket.current()) setSummary(null); return; }
      try { const data = await request('/end-of-shift/shifts/' + shiftId); if (!cancelled&&ticket.current()) setSummary(data); }
      catch (e) { if (!cancelled&&ticket.current()) { setSummary(null);errorOwner.setIfCurrent(owner,e.message); } }
    });
    return () => { cancelled = true; };
  }, [shiftId, request]);
  async function action(path,body={}){
    if(working.current)return;working.current=true;setBusy(true);setError('');setInfo('');
    const owner=errorOwner.capture(),selection=shiftId;let saved=false;
    asyncState.invalidate('shift-summary','shift-index');
    try{
      const result=await request('/end-of-shift'+path,{method:'POST',body:JSON.stringify(body)});saved=true;if(!scope.active)return;
      setInfo(result.journalMessage||(result.preparation?'Batch prepared and payments reserved. No accounting export or submission occurred.':'Action saved and audited.'));
      asyncState.invalidate('shift-summary','shift-index');await loadIndex();if(!scope.active)return;
      const id=String(result.shift?.id||selection);
      if(live.current.shiftId===selection){if(id!==selection)setShiftId(id);else {const ticket=asyncState.begin('shift-summary',()=>live.current.shiftId);const data=await request('/end-of-shift/shifts/'+id);if(ticket.current())setSummary(data);}}
    }catch(error){if(scope.active){const message=(saved?'Action saved, but refresh failed. Do not submit it again. ':'')+error.message;if(!errorOwner.setIfCurrent(owner,message)&&saved)setInfo(previous=>previous+' '+message);}}
    finally{working.current=false;if(scope.active)setBusy(false);}
  }

  async function customerReportAction(id,type){
    if(working.current)return;working.current=true;setBusy(true);setError('');
    const ticket=asyncState.begin('customer-report'),owner=errorOwner.capture();
    try{const data=await request(`/end-of-shift/customer-reports/${id}`+(type?`/download?type=${type}`:''));if(!ticket.current())return;
      if(type){saveJournalFile(data);setInfo('Customer report downloaded. NOT FOR PASTEL IMPORT. No accounting posting occurred.');}else setCustomerReport(data);
      await loadIndex();
    }catch(error){if(ticket.current())errorOwner.setIfCurrent(owner,error.message);}finally{working.current=false;if(scope.active)setBusy(false);}
  }
  async function refresh(background=false){
    background=background===true;if(working.current)return true;if(!background)setError('');
    const ticket=asyncState.begin('shift-summary',()=>live.current.shiftId),id=shiftId,owner=errorOwner.capture();
    try{await loadIndex();if(!ticket.current())return true;if(id){const data=await request('/end-of-shift/shifts/'+id);if(ticket.current())setSummary(data);}return true;}
    catch(error){if(ticket.current()&&!background)errorOwner.setIfCurrent(owner,error.message);return false;}
  }

  useBoundedRefresh({viewKey:shiftId,read:()=>refresh(true)});
  const active = index.shifts.find(s => !s.ended_at);
  const verified = summary?.payments.filter(p => p.status === 'verified' && !p.voidedAt) || [];
  function paymentTable(payments) {
    return <div className="table-responsive"><table className="data-table"><thead><tr><th>Payment</th><th>Booking</th><th>Recorded</th><th>Method</th><th>Amount</th><th>Reference</th><th>Receipt</th><th>Posting status</th></tr></thead><tbody>
      {payments.map(p => <tr key={p.id}><td>#{p.id}</td><td>#{p.bookingId}</td><td>{date(p.paidAt)}</td><td>{methods[p.method] || p.method}</td><td>{money(p.amount)}</td><td>{p.reference || '—'}</td><td>{p.receiptNumber || 'Not issued'}</td><td>{p.postingStatus || 'Not reserved'}{p.batchId ? ' · Batch #' + p.batchId : ''}</td></tr>)}
      {!payments.length && <tr><td colSpan="8">No payments in this category.</td></tr>}
    </tbody></table></div>;
  }
  return <div className="view-content end-of-shift">
    <section className="operations-card">
      <h2>End of Shift</h2><p><strong>Logged-in staff:</strong> {user.name} ({user.role})</p>
      <p>Start and end your shift explicitly. Historical payments outside saved shift boundaries are not assigned to an invented shift.</p>
      <p>{'Ending a shift prepares separate customer CSV reports. Pending payments remain excluded until verified and reconciled.'}</p>
      {error && <p className="alert alert-error" role="alert">{error}</p>}{info && <p className="alert alert-info" role="status">{info}</p>}
      <div className="shift-actions"><button className="btn btn-primary" type="button" disabled={busy || !!active || !index.adapters.length} onClick={() => action('/shifts/start')}>Start Shift</button>
        <button className="btn btn-secondary" type="button" disabled={busy || !active} onClick={() => action('/shifts/' + active.id + '/end')}>End Active Shift</button>
        <button className="btn btn-secondary" type="button" disabled={busy} onClick={refresh}>Refresh</button></div>
      <div className="form-group"><label htmlFor="shift-selection">Your shift</label><select id="shift-selection" value={shiftId} onChange={e => { setSummary(null); setShiftId(e.target.value); }}><option value="">Select a saved shift</option>{index.shifts.map(s => <option value={s.id} key={s.id}>#{s.id} · {date(s.started_at)} · {s.ended_at ? 'Ended' : 'Active'}</option>)}</select></div>
      {summary && <p><strong>Start:</strong> {date(summary.shift.started_at)}<br /><strong>End:</strong> {date(summary.shift.ended_at)}</p>}
    </section>
    {summary && <>
      <section className="operations-card"><h3>Available verified total</h3><p>Verified, non-voided payments recorded by you during this shift, excluding payments already reserved in any accounting batch.</p>
        <div className="shift-totals">{Object.entries(summary.totals).filter(([key,value]) => key !== 'other' || value !== 0).map(([key,value]) => <div key={key}><span>{methods[key]}</span><strong>{money(value)}</strong></div>)}</div>
        <p>All verified payments in this shift, including reserved payments: {money(summary.verifiedTotals.grand)}.</p>
        {paymentTable(verified)}
      </section>
      <section className="operations-card"><h3>Pending verification ({summary.pending.length})</h3><p>These payments are excluded from posting totals. Existing manager verification rules apply.</p>{paymentTable(summary.pending)}</section>
    </>}
    {user.role==='manager' && <section className="operations-card"><h2>Shift customer CSV reports</h2><p>Walk-in individuals and company-paid guests are separate customer reports - NOT FOR PASTEL IMPORT. Downloads do not post to accounting.</p>
      {!index.customerReportsEnabled ? <p>Requires approved customer-type schema activation.</p> : <>
        {(index.customerReportShifts||[]).map(s=><div className="shift-actions" key={s.id}><span>Shift #{s.id} | {s.staffName} | {date(s.ended_at)} | {s.prepared_at?'Prepared':'Not yet prepared'}</span><button type="button" className="btn btn-secondary" disabled={busy} onClick={()=>customerReportAction(s.id)}>Preview reports</button><button type="button" className="btn btn-secondary" disabled={busy} onClick={()=>customerReportAction(s.id,'individual')}>Download Walk-in Individuals CSV</button><button type="button" className="btn btn-secondary" disabled={busy} onClick={()=>customerReportAction(s.id,'company')}>Download Companies CSV</button></div>)}
        {customerReport && <div><h3>Shift #{customerReport.shiftId} customer report</h3><p>Prepared {date(customerReport.preparedAt)}. {customerReport.notice}</p><p>Walk-in total: {customerReport.totals.individual} | Company total: {customerReport.totals.company}</p>
          {[...customerReport.individual,...customerReport.company].map(row=><p key={row.bookingId}>{row.type} | Booking #{row.bookingId} | Room {row.roomNumber} | {row.columns.join(' | ')} | Payments: {row.paymentIds.join(', ')}</p>)}
          <h4>Excluded payments</h4>{customerReport.exclusions.length?customerReport.exclusions.map(p=><p key={p.paymentId}>Payment #{p.paymentId} | Booking #{p.bookingId}: {p.reason}</p>):<p>None.</p>}
        </div>}
      </>}
    </section>}
    {user.role==='manager' && <Reconciliation request={request} busy={busy} setBusy={setBusy} working={working} errorOwner={errorOwner} setError={setError} setInfo={setInfo} />}
  </div>;
}

function Reconciliation({request,busy,setBusy,working,setError,setInfo,errorOwner}) {
  const {asyncState,scope}=useAsyncState(setError);
  const [data,setData]=useState(null),[history,setHistory]=useState([]),[reason,setReason]=useState(''),[choices,setChoices]=useState({}),[replacement,setReplacement]=useState({}),[preview,setPreview]=useState(null);
  const load=useCallback(async()=>{
    const ticket=asyncState.begin('reconciliation');
    const history=await request('/end-of-shift/customer-report-history');if(!ticket.current())return;
    let details;try{details=await request('/end-of-shift/reconciliation');}catch(error){details={unresolved:[],reversals:[],precisionExceptions:[],reports:[],unavailable:error.message};}
    if(ticket.current()){setHistory(history.history);setData(details);}
  },[request]);
  useEffect(()=>{const owner=errorOwner.capture();load().catch(error=>{if(scope.active)errorOwner.setIfCurrent(owner,error.message);});},[load,errorOwner]);
  useBoundedRefresh({viewKey:'reconciliation',read:()=>working.current?true:load()});
  async function run(callback){
    if(working.current)return;working.current=true;setBusy(true);setError('');const owner=errorOwner.capture();asyncState.invalidate('reconciliation');
    try{await callback();if(scope.active)await load();}catch(error){if(scope.active)errorOwner.setIfCurrent(owner,error.message);}finally{working.current=false;if(scope.active)setBusy(false);}
  }

  function approve(p,kind){return run(async()=>{const shiftId=kind==='reversal'?p.shiftId:Number(choices[p.paymentId]||p.candidateShiftIds[0]);const result=await request('/end-of-shift/reconciliation',{method:'POST',body:JSON.stringify({shiftId,paymentIds:[p.paymentId],kind,reason,requestKey:crypto.randomUUID()})});if(scope.active)setInfo('Supplementary report REC-'+result.reportId+' approved. Original reports are unchanged.');});}
  return <>
    <section className="operations-card"><h2>Manager reconciliation review</h2><p>Original reports stay frozen. Approvals create separate supplementary CSVs. Payments outside every legitimate saved shift remain unresolved; no historical shifts are invented.</p>
      <button type="button" disabled={busy} onClick={()=>run(load)}>Refresh reconciliation and download history</button>
      {data?.unavailable&&<p role="alert">{data.unavailable}</p>}
      <label htmlFor="reconciliation-reason">Approval / attribution reason (required)</label><input id="reconciliation-reason" value={reason} maxLength={500} onChange={e=>setReason(e.target.value)} />
      <h3>Unallocated verified payments</h3>{!data?<p>Loading…</p>:!data.unresolved.length?<p>No unallocated verified payments.</p>:data.unresolved.map(p=><div key={p.paymentId}><p>Payment #{p.paymentId} | Booking #{p.bookingId} | {p.payer} | {p.method} | {p.amount} | Recorded {date(p.paidAt)} | {p.status} | {p.reason}</p><select aria-label={'Original shift for payment '+p.paymentId} value={choices[p.paymentId]||p.candidateShiftIds[0]||''} onChange={e=>setChoices({...choices,[p.paymentId]:e.target.value})}><option value="">No eligible shift</option>{p.candidateShiftIds.map(id=><option key={id} value={id}>Shift #{id}</option>)}</select><button type="button" disabled={busy||reason.trim().length<5||p.candidateShiftIds.length!==1} onClick={()=>approve(p,'allocation')}>Approve supplementary allocation</button></div>)}
      <h3>Reported payment reversals</h3>{data?.reversals.length?data.reversals.map(p=><div key={p.paymentId}><p>Payment #{p.paymentId} | Original shift #{p.shiftId} | {p.originalReference} | Reverse original amount {p.amount}</p><button type="button" disabled={busy||reason.trim().length<5} onClick={()=>approve(p,'reversal')}>Approve explicit reversal correction</button></div>):<p>No unresolved reported reversals.</p>}
      <h3>Historical precision exceptions</h3>{data?.precisionExceptions.length?data.precisionExceptions.map(p=><p key={p.paymentId}>Payment #{p.paymentId} | Booking #{p.bookingId} | {p.amount}: {p.reason}. Manager must use the existing audited payment-void workflow, then record and verify a separately authorized correct replacement payment. Do not round or edit this record. {p.voidedAt&&<><input aria-label={'Replacement payment for '+p.paymentId} inputMode="numeric" value={replacement[p.paymentId]||''} onChange={e=>setReplacement({...replacement,[p.paymentId]:e.target.value})}/><button type="button" disabled={busy||reason.trim().length<5||!replacement[p.paymentId]} onClick={()=>run(async()=>{await request('/end-of-shift/precision-corrections',{method:'POST',body:JSON.stringify({paymentId:p.paymentId,replacementPaymentId:Number(replacement[p.paymentId]),reason})});if(scope.active)setInfo('Precision correction linkage recorded; original payment and void evidence retained.');})}>Record reviewed replacement linkage</button></>}</p>):<p>No unallocated precision exceptions detected.</p>}
      <h3>Supplementary reports</h3>{preview&&<div><h4>{preview.reference} preview</h4><p>Original shift #{preview.shiftId} | {preview.reason} | Individual total {preview.totals?.individual} | Company total {preview.totals?.company}</p>{preview.entries.map(e=><p key={e.paymentId}>Payment #{e.paymentId} | Booking #{e.bookingId} | {e.type} | {e.direction===1?'Allocation':'Reversal'} | {e.amount} | {e.guest.join(' | ')}</p>)}</div>}{data?.reports.length?data.reports.map(r=><p key={r.id}>REC-{r.id} | Original shift #{r.shift_id} | Approved {date(r.approved_at)} | {r.reason} <button type="button" disabled={busy} onClick={()=>run(async()=>{const data=await request('/end-of-shift/reconciliation/'+r.id);if(scope.active)setPreview(data);})}>Preview supplement</button> <button type="button" disabled={busy} onClick={()=>run(async()=>{const file=await request('/end-of-shift/reconciliation/'+r.id+'/download');if(!scope.active)return;saveJournalFile(file);setInfo('Supplementary customer CSV released — NOT FOR PASTEL IMPORT. No accounting posting occurred.');})}>Download supplementary CSV</button></p>):<p>No supplementary reports approved.</p>}
    </section>
    <section className="operations-card"><h2>Customer-report download history</h2><p>These server release events do not prove that the browser saved a file.</p>{history.length?history.map(h=><p key={h.id}>{h.action==='download-customer-reconciliation'?'Supplementary REC-'+h.entity_id:'Original'} | Shift #{h.shiftId||h.entity_id} | {h.reportType||'both'} | {h.staffName||'Staff #'+h.actor_user_id} | {date(h.created_at)}</p>):<p>No customer-report download events.</p>}</section>
  </>;
}
