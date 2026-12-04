import {decimalCents,money} from './money.js';
import {csvCell} from './customer-reports.js';

const fail=(message,status=409)=>{throw Object.assign(new Error(message),{status});};
const manager=user=>{if(user?.role!=='manager') fail('Manager access required.',403);};
export function initializeReconciliation(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS customer_reconciliations(
    id INTEGER PRIMARY KEY, request_key TEXT NOT NULL UNIQUE, shift_id INTEGER NOT NULL REFERENCES staff_shifts(id),
    reason TEXT NOT NULL, approved_by INTEGER NOT NULL REFERENCES users(id), approved_at TEXT NOT NULL, snapshot_json TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS customer_reconciliation_members(
    id INTEGER PRIMARY KEY, report_id INTEGER NOT NULL REFERENCES customer_reconciliations(id), payment_id INTEGER NOT NULL REFERENCES payments(id),
    shift_id INTEGER NOT NULL REFERENCES staff_shifts(id), direction INTEGER NOT NULL CHECK(direction IN (-1,1)),
    booking_id INTEGER NOT NULL REFERENCES bookings(id), amount TEXT NOT NULL, UNIQUE(payment_id,direction));
    CREATE TRIGGER IF NOT EXISTS reconciliation_original_guard BEFORE INSERT ON customer_report_payments
    WHEN EXISTS(SELECT 1 FROM customer_reconciliation_members WHERE payment_id=NEW.payment_id AND direction=1)
    BEGIN SELECT RAISE(ABORT,'Payment already allocated to supplementary report'); END;
    CREATE TRIGGER IF NOT EXISTS reconciliation_supplement_guard BEFORE INSERT ON customer_reconciliation_members
    WHEN NEW.direction=1 AND EXISTS(SELECT 1 FROM customer_report_payments WHERE payment_id=NEW.payment_id)
    BEGIN SELECT RAISE(ABORT,'Payment already allocated to original report'); END;`);
  db.exec(`CREATE TABLE IF NOT EXISTS customer_precision_corrections(
    payment_id INTEGER PRIMARY KEY REFERENCES payments(id),replacement_payment_id INTEGER NOT NULL UNIQUE REFERENCES payments(id),
    reason TEXT NOT NULL,approved_by INTEGER NOT NULL REFERENCES users(id),approved_at TEXT NOT NULL,
    original_amount TEXT NOT NULL,replacement_amount TEXT NOT NULL,CHECK(payment_id<>replacement_payment_id));`);
  for(const table of ['customer_reconciliations','customer_reconciliation_members','customer_precision_corrections']) {
    for(const operation of ['UPDATE','DELETE']) db.exec(`CREATE TRIGGER IF NOT EXISTS ${table}_${operation.toLowerCase()}_protected BEFORE ${operation} ON ${table} BEGIN SELECT RAISE(ABORT,'Reconciliation evidence is append-only'); END;`);
  }
}

export function createReconciliation(db,transaction) {
  const ready=()=>db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE type='table' AND name IN ('customer_reconciliation_members','customer_reconciliations','customer_precision_corrections')").get().n===3;
  const required=()=>{if(!ready()) fail('Reconciliation requires approved additive schema activation.',503);};
  const audit=(user,action,id,details)=>db.prepare('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,details,created_at) VALUES(?,?,?,?,?,?)').run(user.sub,action,'customer-reconciliation',id,JSON.stringify(details),new Date().toISOString());
  function source(id) {
    return db.prepare(`SELECT p.*,b.client_id,b.company_id,b.booking_number,r.number AS room_number,
      c.first_name,c.surname,c.national_id,c.contact_number AS guest_phone,c.nok_name,c.physical_address AS guest_address,c.customer_type AS guest_type,
      co.company_name,co.contact_number AS company_phone,co.vat_number,co.tin_number,co.physical_address AS company_address,co.customer_type AS payer_type,
      EXISTS(SELECT 1 FROM payment_voids v WHERE v.payment_id=p.id) AS reversed
      FROM payments p JOIN bookings b ON b.id=p.booking_id JOIN rooms r ON r.id=b.room_id
      LEFT JOIN clients c ON c.id=b.client_id LEFT JOIN clients co ON co.id=b.company_id WHERE p.id=?`).get(id);
  }
  const shifts=p=>db.prepare('SELECT * FROM staff_shifts WHERE staff_user_id=? AND ended_at IS NOT NULL AND started_at<=? AND ended_at>? ORDER BY id').all(p.created_by_user_id,p.paid_at,p.paid_at);
  function original(id) {
    const membership=db.prepare('SELECT shift_id FROM customer_report_payments WHERE payment_id=?').get(id);
    if(membership) {
      const s=JSON.parse(db.prepare('SELECT snapshot_json FROM customer_shift_reports WHERE shift_id=?').get(membership.shift_id).snapshot_json);
      const p=s.payments.find(p=>p.paymentId===id),row=[...s.individual,...s.company].find(r=>r.paymentIds.includes(id));
      if(!p||!row) fail('Original report membership is inconsistent.');
      return {shiftId:membership.shift_id,...p,type:row.type,guest:row.type==='company'?(s.version>=2?row.columns.slice(0,-1):[row.columns[0],row.columns[2],row.columns[3],row.columns[4],row.columns[5],row.columns[1],'','','','',row.roomNumber]):[row.columns[0],row.columns[1],row.columns[2],row.columns[3],row.columns[5],row.columns[6]],originalReference:'SHIFT-'+membership.shift_id};
    }
    const m=db.prepare('SELECT r.id,r.snapshot_json FROM customer_reconciliation_members m JOIN customer_reconciliations r ON r.id=m.report_id WHERE m.payment_id=? AND m.direction=1').get(id);
    return m?{...JSON.parse(m.snapshot_json).entries.find(e=>e.paymentId===id),originalReference:'REC-'+m.id}:null;
  }
  function queue(user) {
    manager(user);required();const unresolved=[],reversals=[],precisionExceptions=[];
    for(const {id} of db.prepare('SELECT id FROM payments ORDER BY id').all()) {
      const p=source(id);if(!p) continue;const allocation=original(id);
      const reversed=!!p.voided_at||!!p.reversed||p.status==='rejected';
      if(allocation) {
        if(reversed&&!db.prepare('SELECT id FROM customer_reconciliation_members WHERE payment_id=? AND direction=-1').get(id)) reversals.push({paymentId:id,shiftId:allocation.shiftId,amount:allocation.amount,originalReference:allocation.originalReference});
        continue;
      }
      let precisionError=null;try{decimalCents(p.amount);}catch(e){precisionError=e.message;}
      if(precisionError&&!db.prepare('SELECT payment_id FROM customer_precision_corrections WHERE payment_id=?').get(id)) {precisionExceptions.push({paymentId:id,bookingId:p.booking_id,amount:p.amount,voidedAt:p.voided_at,reason:precisionError});continue;}
      if(p.status!=='verified'||reversed) continue;
      const matches=shifts(p);
      const row={paymentId:id,bookingId:p.booking_id,method:p.method,amount:p.amount,paidAt:p.paid_at,verifiedAt:p.verified_at,status:p.status,staffId:p.created_by_user_id,payer:p.company_name||[p.first_name,p.surname].filter(Boolean).join(' '),candidateShiftIds:matches.map(s=>s.id),reason:precisionError||(matches.length===1?'Review for supplementary allocation':matches.length?'Ambiguous shift boundaries':'No legitimate saved shift covers this payment')};
      (precisionError?precisionExceptions:unresolved).push(row);
    }
    return {unresolved,reversals,precisionExceptions,shifts:db.prepare('SELECT s.*,u.name AS staffName FROM staff_shifts s JOIN users u ON u.id=s.staff_user_id WHERE ended_at IS NOT NULL ORDER BY id DESC').all(),reports:db.prepare('SELECT id,shift_id,reason,approved_by,approved_at FROM customer_reconciliations ORDER BY id DESC').all()};
  }
  function approve(body,user) {
    manager(user);required();
    const {shiftId,paymentIds,reason,requestKey}=body;
    if(!Number.isSafeInteger(shiftId)||!Array.isArray(paymentIds)||!paymentIds.length||paymentIds.length>200||paymentIds.some(n=>!Number.isSafeInteger(n)||n<=0)||new Set(paymentIds).size!==paymentIds.length||typeof reason!=='string'||reason.trim().length<5||reason.length>500||typeof requestKey!=='string'||!/^[\w-]{8,80}$/.test(requestKey)||!['allocation','reversal'].includes(body.kind)) fail('Select payments, a closed shift, a reason and a valid request key.',400);
    return transaction(()=>{
      const signature=JSON.stringify({shiftId,paymentIds:[...paymentIds].sort((a,b)=>a-b),reason:reason.trim(),kind:body.kind});
      const previous=db.prepare('SELECT * FROM customer_reconciliations WHERE request_key=?').get(requestKey);
      if(previous) {if(JSON.parse(previous.snapshot_json).signature!==signature) fail('Request key was already used for another approval.');return {reportId:previous.id,repeated:true};}
      const shift=db.prepare('SELECT * FROM staff_shifts WHERE id=? AND ended_at IS NOT NULL').get(shiftId);if(!shift) fail('Select a legitimate closed shift.');
      const entries=[];
      for(const id of paymentIds) {
        const p=source(id);if(!p) fail('Payment/booking links are unavailable.');
        const allocation=original(id),direction=body.kind==='reversal'?-1:1;
        if(direction===-1) {
          if(!allocation||allocation.shiftId!==shiftId||!(p.voided_at||p.reversed||p.status==='rejected')) fail('Only a reversed original allocation can receive a correction.');
          entries.push({...allocation,paymentId:id,direction,amount:money(-decimalCents(allocation.amount)),bookingId:allocation.bookingId});
        } else {
          if(allocation||p.status!=='verified'||p.voided_at||p.reversed) fail('Payment is already allocated or is not eligible.');
          const matches=shifts(p);if(matches.length!==1||matches[0].id!==shiftId) fail('Payment must match exactly one closed shift for its original creator and transaction time. Outside-period payments remain unresolved.');
          if(!p.client_id||p.guest_type!=='individual'||(p.company_id&&p.payer_type!=='company')) fail('Ambiguous guest or payer relationship.');
          const type=p.company_id?'company':'individual';
          entries.push({paymentId:id,bookingId:p.booking_id,guestId:p.client_id,companyId:p.company_id,shiftId,type,direction,amount:money(decimalCents(p.amount)),method:p.method,paidAt:p.paid_at,verifiedAt:p.verified_at,reference:p.reference,guest:type==='company'?[p.company_name,p.company_phone,p.vat_number,p.tin_number,p.company_address,p.first_name,p.surname,p.national_id,p.guest_phone,p.nok_name,p.room_number]:[p.first_name,p.surname,p.guest_address,p.national_id,p.room_number,p.nok_name]});
        }
      }
      const totals=Object.fromEntries(['individual','company'].map(type=>[type,money(entries.filter(e=>e.type===type).reduce((sum,e)=>sum+BigInt(e.direction)*decimalCents(e.amount.replace(/^-/,'')),0n))]));
      const approvedAt=new Date().toISOString(),snapshot={version:1,signature,shiftId,entries,totals,reason:reason.trim(),approvedBy:user.sub,approvedAt};
      const result=db.prepare('INSERT INTO customer_reconciliations(request_key,shift_id,reason,approved_by,approved_at,snapshot_json) VALUES(?,?,?,?,?,?)').run(requestKey,shiftId,reason.trim(),user.sub,approvedAt,JSON.stringify(snapshot));
      const id=Number(result.lastInsertRowid);
      for(const e of entries) db.prepare('INSERT INTO customer_reconciliation_members(report_id,payment_id,shift_id,direction,booking_id,amount) VALUES(?,?,?,?,?,?)').run(id,e.paymentId,shiftId,e.direction,e.bookingId,e.amount);
      audit(user,'approve-customer-reconciliation',id,{shiftId,reason:reason.trim(),paymentIds,kind:body.kind});
      return {reportId:id};
    });
  }
  function detail(id,user) {manager(user);required();const r=db.prepare('SELECT * FROM customer_reconciliations WHERE id=?').get(id);if(!r) fail('Supplementary report not found.',404);return {reference:'REC-'+id,...JSON.parse(r.snapshot_json)};}
  function download(id,user) {
    manager(user);required();return transaction(()=>{
      const r=db.prepare('SELECT * FROM customer_reconciliations WHERE id=?').get(id);if(!r) fail('Supplementary report not found.',404);
      const s=JSON.parse(r.snapshot_json);
      for(const e of s.entries) {
        const p=source(e.paymentId);
        const correction=db.prepare('SELECT id FROM customer_reconciliation_members WHERE payment_id=? AND direction=-1').get(e.paymentId);
        if(e.direction===1 && correction && (!p||!(p.voided_at||p.reversed||p.status==='rejected')||money(decimalCents(p.amount))!==e.amount||p.booking_id!==e.bookingId||p.client_id!==e.guestId||p.company_id!==e.companyId)) fail('Payment changed after its approved reversal correction; review preserved evidence.');
        if(e.direction===1&&(!p||p.status!=='verified'||p.voided_at||p.reversed||money(decimalCents(p.amount))!==e.amount||p.booking_id!==e.bookingId||p.client_id!==e.guestId||p.company_id!==e.companyId)) {
          if(!correction) fail('A supplementary payment changed or was reversed; approve its explicit reversal correction first.');
        }
      }
      const headers=['Original Shift','Reconciliation Reference','Category','Payment ID','Booking ID','Direction','Amount Paid','Original Reference','Company Name','Contact Person Phone','VAT Number','TIN Number','Physical Address','First Name','Surname','National ID','Phone Number','Next of Kin','Room Number'];
      const rows=s.entries.map(e=>{const g=e.guest||[];return [s.shiftId,'REC-'+id,e.type,e.paymentId,e.bookingId,e.direction===1?'Allocation':'Reversal',e.amount,e.originalReference||'',...(e.type==='company'?g:[...Array(4).fill(''),g[2],g[0],g[1],g[3],'',g[5],g[4]])];});
      audit(user,'download-customer-reconciliation',id,{shiftId:s.shiftId,reportType:[...new Set(s.entries.map(e=>e.type))].join(' + ')});
      return {filename:`YWCA-shift-${s.shiftId}-REC-${id}-SUPPLEMENTARY-NOT-FOR-PASTEL-IMPORT.csv`,mediaType:'text/csv;charset=utf-8',content:[headers,...rows].map(r=>r.map((value,i)=>i===6&&/^-\d+\.\d{2}$/.test(String(value))?'\"'+value+'\"':csvCell(value)).join(',')).join('\r\n')+'\r\n'};
    });
  }
  function correctPrecision(body,user) {
    manager(user);required();const {paymentId,replacementPaymentId,reason}=body;
    if(!Number.isSafeInteger(paymentId)||!Number.isSafeInteger(replacementPaymentId)||typeof reason!=='string'||reason.trim().length<5||reason.length>500) fail('Select the voided original, verified replacement and a reason.',400);
    return transaction(()=>{
      const old=db.prepare('SELECT * FROM customer_precision_corrections WHERE payment_id=?').get(paymentId);
      if(old) {if(old.replacement_payment_id!==replacementPaymentId||old.reason!==reason.trim()) fail('Original already has another correction.');return {corrected:true,repeated:true};}
      const p=source(paymentId),replacement=source(replacementPaymentId);let invalid=false;
      if(!p||!replacement) fail('Payment not found.',404);
      try{decimalCents(p.amount);}catch{invalid=true;}
      if(!invalid||!p.voided_at||!p.reversed||replacement.status!=='verified'||replacement.voided_at||replacement.reversed||p.booking_id!==replacement.booking_id||original(paymentId)) fail('Use the existing audited void and verified replacement workflow for the same booking; original must be an unreported precision exception.');
      const amount=money(decimalCents(replacement.amount));
      db.prepare('INSERT INTO customer_precision_corrections VALUES(?,?,?,?,?,?,?)').run(paymentId,replacementPaymentId,reason.trim(),user.sub,new Date().toISOString(),String(p.amount),amount);
      audit(user,'correct-payment-precision',paymentId,{replacementPaymentId,reason:reason.trim(),originalAmount:String(p.amount),replacementAmount:amount});
      return {corrected:true};
    });
  }
  function history(user) {manager(user);return db.prepare(`SELECT a.id,a.actor_user_id,u.name AS staffName,a.action,a.entity_id,a.created_at,a.details FROM audit_logs a LEFT JOIN users u ON u.id=a.actor_user_id WHERE a.action IN ('download-customer-report','download-customer-reconciliation') ORDER BY a.id DESC`).all().map(r=>({...r,...JSON.parse(r.details)}));}
  return {ready,queue,approve,detail,download,history,correctPrecision};
}
