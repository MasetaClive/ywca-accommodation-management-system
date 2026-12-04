import {safeCents} from '../money.js';
import { journalSchemaReady } from './schema.js';
import { csv, fingerprint, loadSage50Configuration, configurationErrors, formatSage50Csv } from './adapters/sage50-csv.js';

const fail = (message,status=409) => { throw Object.assign(new Error(message),{status}); };
const cents = safeCents;
export function createJournalService(db, transaction, accounting, configuration = loadSage50Configuration) {
  const ready = () => journalSchemaReady(db);
  function row(shiftId,user) {
    const value=db.prepare(`SELECT j.*,s.staff_user_id,u.name AS staffName FROM accounting_shift_journals j
      JOIN staff_shifts s ON s.id=j.shift_id JOIN users u ON u.id=s.staff_user_id WHERE j.shift_id=?`).get(shiftId);
    if (!value) fail('Shift journal not found.',404);
    if (user.role!=='manager' && value.staff_user_id!==user.sub) fail('Not authorized to view this journal.',403);
    return value;
  }
  function audit(shiftId,user,action,details) {
    db.prepare('INSERT INTO audit_logs (actor_user_id,action,entity_type,entity_id,details,created_at) VALUES (?,?,?,?,?,?)')
      .run(user.sub,action,'shift-journal',shiftId,JSON.stringify(details),new Date().toISOString());
  }
  function queue(shiftId) {
    const now=new Date().toISOString();
    db.prepare("INSERT OR IGNORE INTO accounting_shift_journals (shift_id,reference,status,created_at,updated_at) VALUES (?,?,'preparing',?,?)").run(shiftId,'YWCA-SHIFT-'+shiftId,now,now);
  }
  function snapshot(shift,journal,batch) {
    const payments=accounting.paymentsFor(shift), included=[],excluded=[];
    for (const payment of payments) {
      let reason=null;
      if (payment.voidedAt) reason='Voided payment';
      else if (payment.status!=='verified') reason=payment.status==='pending'?'Pending verification':'Payment is not verified';
      else if (payment.batchId && payment.batchId!==batch?.id) reason=payment.postingStatus==='posted'?'Previously posted':'Reserved in another accounting batch ('+payment.postingStatus+')';
      if (reason) excluded.push({...payment,reason});
      else if (payment.batchId===batch?.id) included.push({...payment,amountCents:cents(payment.amount)});
      else excluded.push({...payment,reason:'Verified after preparation; manager refresh is required'});
    }
    const config=configuration(), previous=journal.snapshot_json?JSON.parse(journal.snapshot_json):null;
    const currency=previous ? previous.currency : db.prepare("SELECT value FROM settings WHERE key='currency'").get()?.value || null;
    const entries=included.flatMap(p=>{
      const method=p.method==='transfer'?'bank_transfer':p.method, mapping=config.mappings?.[method];
      const common={paymentId:p.id,reference:p.reference || '',date:p.paidAt,currency,taxCode:mapping?.taxCode ?? null};
      return [{...common,direction:'debit',account:mapping?.debitAccount || null,debitCents:p.amountCents,creditCents:0},
        {...common,direction:'credit',account:mapping?.creditAccount || null,debitCents:0,creditCents:p.amountCents}];
    });
    const totalCents=included.reduce((sum,p)=>sum+p.amountCents,0),debitCents=entries.reduce((sum,e)=>sum+e.debitCents,0),creditCents=entries.reduce((sum,e)=>sum+e.creditCents,0);
    const errors=configurationErrors(config,[...new Set(included.map(p=>p.method==='transfer'?'bank_transfer':p.method))],currency);
    if (!included.length) errors.push('No eligible verified payments in this journal.');
    if (![totalCents,debitCents,creditCents].every(Number.isSafeInteger) || debitCents!==creditCents || totalCents!==(batch?.total_cents || 0)) errors.push('Journal entries do not balance to the reserved batch total.');
    return {shiftId:shift.id,batchId:batch?.id || null,reference:journal.reference,shiftStart:shift.started_at,shiftEnd:shift.ended_at,
      currency,currencySource:'Application currency setting at journal preparation; payments have no per-payment currency field',payments:included,excluded,entries,totalCents,debitCents,creditCents,errors,configurationFingerprint:fingerprint(config)};
  }
  function prepare(shiftId,user,refresh=false) {
    try {
      return transaction(()=>{
        const journal=row(shiftId,user);
        if (!refresh && journal.status==='prepared') return journal;
        if (refresh && user.role!=='manager') fail('Manager authorization is required.',403);
        const shift=db.prepare('SELECT * FROM staff_shifts WHERE id=?').get(shiftId);
        if (!shift.ended_at) fail('End the shift before preparing the journal.');
        let batch=journal.batch_id ? accounting.batchFor(journal.batch_id,user) : null;
        if (batch && !['prepared','authorized'].includes(batch.status)) fail('Failed, uncertain, submitting or posted batches require reconciliation; no refresh is allowed.');
        if (batch) {
          accounting.validatePayments(batch.id);
          const available=accounting.paymentsFor(shift).filter(p=>p.status==='verified'&&!p.voidedAt&&!p.batchId);
          for (const p of available) db.prepare("INSERT INTO accounting_payment_postings (payment_id,batch_id,amount_cents,method,payment_reference,status) VALUES (?,?,?,?,?,'reserved')").run(p.id,batch.id,cents(p.amount),p.method,p.reference || null);
          const total=db.prepare('SELECT sum(amount_cents) AS total FROM accounting_payment_postings WHERE batch_id=?').get(batch.id).total;
          db.prepare("UPDATE accounting_batches SET total_cents=?,status='prepared',authorized_by_user_id=NULL,authorized_at=NULL,updated_at=? WHERE id=?").run(total,new Date().toISOString(),batch.id);
          batch=accounting.batchFor(batch.id,user);
        } else if (accounting.paymentsFor(shift).some(p=>p.status==='verified'&&!p.voidedAt&&!p.batchId)) batch=accounting.reserveJournal(shiftId,user).batch;
        const report=snapshot(shift,journal,batch);
        db.prepare("UPDATE accounting_shift_journals SET batch_id=?,status='prepared',snapshot_json=?,error=NULL,updated_at=?,approved_by_user_id=NULL,approved_at=NULL,approved_fingerprint=NULL WHERE shift_id=?")
          .run(batch?.id || null,JSON.stringify(report),new Date().toISOString(),shiftId);
        audit(shiftId,user,'journal-prepared',{reference:journal.reference,batchId:batch?.id || null,totalCents:report.totalCents,excludedPaymentIds:report.excluded.map(p=>p.id)});
        return row(shiftId,user);
      });
    } catch(error) {
      if ([401,403,404].includes(error.status)) throw error;
      // Shift closure was committed separately. Reservation/preparation changes rolled back.
      transaction(()=>{
        const message=error.status ? error.message + ' The shift remains closed; manager review/retry is required.' : 'Journal preparation failed. Manager review/retry is required; the shift remains closed.';
        db.prepare("UPDATE accounting_shift_journals SET error=?,status=CASE WHEN snapshot_json IS NULL THEN 'error' ELSE status END,updated_at=? WHERE shift_id=?")
          .run(message,new Date().toISOString(),shiftId);
        audit(shiftId,user,'journal-preparation-error',{message:'Preparation failed; no partial batch or reservation changes committed.'});
      });
      return row(shiftId,user);
    }
  }
  function detail(shiftId,user) {
    const journal=row(shiftId,user), report=journal.snapshot_json?JSON.parse(journal.snapshot_json):null;
    const warnings=[];
    if (report) {
      const shift=db.prepare('SELECT * FROM staff_shifts WHERE id=?').get(shiftId);
      const now=accounting.paymentsFor(shift);
      if (db.prepare("SELECT value FROM settings WHERE key='currency'").get()?.value!==report.currency) warnings.push('Application currency changed since preparation; reconcile transaction currencies before export.');
      if (fingerprint(configuration())!==report.configurationFingerprint) warnings.push('Configuration changed; manager refresh and approval are required.');
      if (report.payments.some(old=>{const p=now.find(v=>v.id===old.id);return !p||p.status!=='verified'||p.voidedAt||cents(p.amount)!==old.amountCents||p.method!==old.method||(p.reference||'')!==(old.reference||'');})) warnings.push('Included payments changed; reconciliation is required.');
      if (now.some(p=>p.status==='verified'&&!p.voidedAt&&!p.batchId)) warnings.push('Additional verified payments require manager refresh before release.');
      if (journal.batch_id) {
        const batch=accounting.batchFor(journal.batch_id,user);
        if (!['prepared','authorized'].includes(batch.status)) warnings.push('Batch state '+batch.status+' prevents export. Reconcile the accounting result.');
        if (batch.total_cents!==report.totalCents) warnings.push('Reserved batch total changed.');
      }
    }
    return {journal:{...journal,snapshot_json:undefined},report,warnings,
      history:db.prepare("SELECT actor_user_id,action,details,created_at FROM audit_logs WHERE entity_type='shift-journal' AND entity_id=? ORDER BY id").all(shiftId)
        .map(e=>({...e,details:JSON.parse(e.details)}))};
  }
  function approve(shiftId,user) {
    if(user.role!=='manager') fail('Manager authorization is required.',403);
    return transaction(()=>{
      const value=detail(shiftId,user);
      if (!value.report || value.journal.status!=='prepared' || value.journal.error || value.warnings.length) fail('Resolve preparation errors and changed payments before approval.');
      if (value.journal.batch_id) {
        const batch=accounting.batchFor(value.journal.batch_id,user); accounting.validatePayments(batch.id);
        if (batch.status==='prepared') {
          const now=new Date().toISOString(); db.prepare("UPDATE accounting_batches SET status='authorized',authorized_by_user_id=?,authorized_at=?,updated_at=? WHERE id=?").run(user.sub,now,now,batch.id);
          accounting.event(batch.id,user.sub,'authorized',{journalReference:value.journal.reference});
        }
      }
      const signature=fingerprint(value.report);
      db.prepare('UPDATE accounting_shift_journals SET approved_by_user_id=?,approved_at=?,approved_fingerprint=? WHERE shift_id=?').run(user.sub,new Date().toISOString(),signature,shiftId);
      audit(shiftId,user,'journal-approved',{reference:value.journal.reference,batchId:value.journal.batch_id,reviewOnly:value.report.errors.length>0});
      return detail(shiftId,user);
    });
  }
  function download(shiftId,user,format) {
    if(user.role!=='manager') fail('Manager authorization is required.',403);
    if(!['internal','pastel'].includes(format)) fail('Unknown journal format.',400);
    return transaction(()=>{
      const {journal,report,warnings}=detail(shiftId,user);
      if (!report || journal.error || !journal.approved_at || journal.approved_fingerprint!==fingerprint(report)) fail('Manager approval of the prepared journal is required before download.');
      // Internal review remains available for reconciliation; it is never an import file.
      let content;
      if(format==='pastel') {
        if(warnings.length || report.errors.length || !journal.batch_id) fail('Pastel-compatible export is disabled until mappings, layout and reconciliation are complete.');
        accounting.validatePayments(journal.batch_id);
        content=formatSage50Csv(report,configuration());
      } else content=csv([
        ['NOT FOR PASTEL IMPORT — INTERNAL REVIEW ONLY'],['Journal',journal.reference,'Shift',shiftId,'Batch',journal.batch_id || '', 'Preparation status',journal.status],
        ['Warnings',...report.errors,...warnings],['Currency source',report.currencySource],
        ['Payment','Date','Reference','Currency','Direction','Account','Debit','Credit'],
        ...report.entries.map(e=>[e.paymentId,e.date,e.reference,e.currency,e.direction,e.account || 'MAPPING REQUIRED',(e.debitCents/100).toFixed(2),(e.creditCents/100).toFixed(2)]),
        ['TOTAL','','','','','',(report.debitCents/100).toFixed(2),(report.creditCents/100).toFixed(2)],
        ['EXCLUDED PAYMENTS','Reason','Amount','Reference'],...report.excluded.map(p=>[p.id,p.reason,p.amount,p.reference]),
      ]);
      const filename=`${format==='internal'?'NOT-FOR-PASTEL-IMPORT-':''}shift-${shiftId}-${journal.reference}.csv`;
      audit(shiftId,user,'journal-downloaded',{reference:journal.reference,batchId:journal.batch_id,format,filename});
      return {filename,content,mediaType:'text/csv;charset=utf-8'};
    });
  }
  return {ready,queue,prepare,detail,approve,download};
}
