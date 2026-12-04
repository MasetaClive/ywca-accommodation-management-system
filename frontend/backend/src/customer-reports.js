import {customerTypesReady} from './customer-types.js';

const fail=(message,status=409)=>{throw Object.assign(new Error(message),{status});};

export {decimalCents} from './money.js';
import {decimalCents} from './money.js';

const money=n=>`${n/100n}.${String(n%100n).padStart(2,'0')}`;

export const csvCell=value=>{let s=String(value??'');if(/^[=+\-@\t\r]/.test(s.trimStart())) s="'"+s;return '"'+s.replaceAll('"','""')+'"';};

export function createCustomerReports(db,transaction) {

  const ready=()=>customerTypesReady(db)&&!!db.prepare("SELECT name FROM sqlite_master WHERE name='customer_shift_reports'").get();

  const audit=(user,action,id,type)=>db.prepare('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,details,created_at) VALUES(?,?,?,?,?,?)').run(user.sub,action,'shift',id,JSON.stringify({reportType:type||'both'}),new Date().toISOString());

  const payments=shift=>db.prepare(`SELECT p.id,p.booking_id,p.amount,p.status,p.voided_at,

    EXISTS(SELECT 1 FROM payment_voids v WHERE v.payment_id=p.id) AS reversed,

    b.client_id,b.company_id,b.booking_number,r.number AS room_number,

    c.customer_type AS guest_type,c.first_name,c.surname,c.name AS guest_name,c.physical_address AS guest_address,c.national_id,c.nok_name,c.contact_number AS guest_phone,

    co.customer_type AS payer_type,co.company_name,co.contact_number,co.vat_number,co.tin_number,co.physical_address AS company_address

    FROM payments p LEFT JOIN bookings b ON b.id=p.booking_id LEFT JOIN rooms r ON r.id=b.room_id

    LEFT JOIN clients c ON c.id=b.client_id LEFT JOIN clients co ON co.id=b.company_id

    WHERE p.created_by_user_id=? AND p.paid_at>=? AND p.paid_at<? ORDER BY p.id`).all(shift.staff_user_id,shift.started_at,shift.ended_at);

  function prepare(id,user) {

    if(!ready()) fail('Customer report schema requires approved activation.',503);

    const previous=db.prepare('SELECT snapshot_json FROM customer_shift_reports WHERE shift_id=?').get(id);

    if(previous) return JSON.parse(previous.snapshot_json);

    const shift=db.prepare('SELECT * FROM staff_shifts WHERE id=?').get(id);

    if(!shift) fail('Shift not found.',404);

    if(!shift.ended_at) fail('End the shift before preparing customer reports.');

    const snapshot={version:2,shiftId:id,preparedAt:new Date().toISOString(),label:'CUSTOMER REPORT — NOT FOR PASTEL IMPORT',notice:'Amounts reflect verification at preparation time. Pending payments are listed as exclusions; later verification requires reconciliation and is not silently added to an already downloaded report.',individual:[],company:[],exclusions:[],payments:[]};

    const groups=new Map();

    for(const p of payments(shift)) {

      let reason=p.voided_at||p.reversed?'Voided or reversed':p.status!=='verified'?'Not verified':null;

      const claimed=db.prepare('SELECT shift_id FROM customer_report_payments WHERE payment_id=?').get(p.id) || (db.prepare("SELECT name FROM sqlite_master WHERE name='customer_reconciliation_members'").get() && db.prepare('SELECT shift_id FROM customer_reconciliation_members WHERE payment_id=? AND direction=1').get(p.id));

      if(!reason&&claimed) reason=`Already included in shift ${claimed.shift_id}`;

      if(reason) {snapshot.exclusions.push({paymentId:p.id,bookingId:p.booking_id,reason});continue;}

      if(!p.client_id||p.guest_type!=='individual'||(p.company_id&&p.payer_type!=='company')) fail(`Payment ${p.id} has ambiguous customer/booking links; reconcile before reporting.`);

      const cents=decimalCents(p.amount),type=p.company_id?'company':'individual';

      const group=groups.get(p.booking_id)||{type,bookingId:p.booking_id,bookingNumber:p.booking_number,guestId:p.client_id,companyId:p.company_id,roomNumber:p.room_number,paymentIds:[],cents:0n,fields:type==='company'?[p.company_name,p.contact_number,p.vat_number,p.tin_number,p.company_address,p.first_name||p.guest_name,p.surname,p.national_id,p.guest_phone,p.nok_name,p.room_number]:[p.first_name||p.guest_name,p.surname,p.guest_address,p.national_id,p.room_number,p.nok_name]};

      group.cents+=cents;group.paymentIds.push(p.id);groups.set(p.booking_id,group);

      snapshot.payments.push({paymentId:p.id,bookingId:p.booking_id,guestId:p.client_id,companyId:p.company_id,amount:money(cents)});

    }

    for(const g of groups.values()) {const amount=money(g.cents);delete g.cents;g.amountPaid=amount;const f=g.fields;g.columns=g.type==='company'?[...f,amount]:[...f.slice(0,4),amount,...f.slice(4)];delete g.fields;snapshot[g.type].push(g);}

    snapshot.totals=Object.fromEntries(['individual','company'].map(type=>[type,money(snapshot[type].reduce((sum,g)=>sum+decimalCents(g.amountPaid),0n))]));

    db.prepare('INSERT INTO customer_shift_reports(shift_id,snapshot_json,created_at,created_by_user_id) VALUES(?,?,?,?)').run(id,JSON.stringify(snapshot),snapshot.preparedAt,user.sub);

    for(const p of snapshot.payments) db.prepare('INSERT INTO customer_report_payments(payment_id,shift_id,booking_id) VALUES(?,?,?)').run(p.paymentId,id,p.bookingId);

    audit(user,'prepare-customer-reports',id);

    return snapshot;

  }

  function validate(snapshot) {

    for(const p of snapshot.payments) {

      const current=db.prepare(`SELECT p.amount,p.status,p.voided_at,p.booking_id,b.client_id,b.company_id,EXISTS(SELECT 1 FROM payment_voids v WHERE v.payment_id=p.id) AS reversed FROM payments p JOIN bookings b ON b.id=p.booking_id WHERE p.id=?`).get(p.paymentId);

      const reversedApproved=db.prepare("SELECT name FROM sqlite_master WHERE name='customer_reconciliation_members'").get() && db.prepare('SELECT id FROM customer_reconciliation_members WHERE payment_id=? AND direction=-1').get(p.paymentId);
      if(reversedApproved) {
        if(current && (current.voided_at||current.reversed||current.status==='rejected') && current.booking_id===p.bookingId && current.client_id===p.guestId && current.company_id===p.companyId && money(decimalCents(current.amount))===p.amount) continue;
        fail('A payment changed after its approved reversal correction. Review the preserved evidence before downloading.');
      }
      if(!current||current.status!=='verified'||current.voided_at||current.reversed||current.booking_id!==p.bookingId||current.client_id!==p.guestId||current.company_id!==p.companyId||money(decimalCents(current.amount))!==p.amount) fail('A reported payment was changed or reversed. Reconcile this frozen report before downloading.');

    }

    return snapshot;

  }

  const manager=user=>{if(user.role!=='manager') fail('Manager access required.',403);};

  function detail(id,user) {manager(user);return transaction(()=>validate(prepare(id,user)));}

  function download(id,type,user) {

    manager(user);if(!['individual','company'].includes(type)) fail('Invalid customer report type.',400);

    return transaction(()=>{const report=validate(prepare(id,user));const headers=type==='individual'?['First Name','Surname','Physical Address','National ID','Amount Paid','Room Number','Next of Kin']:(report.version>=2?['Company Name','Contact Person Phone','VAT Number','TIN Number','Physical Address','First Name','Surname','National ID','Phone Number','Next of Kin','Room Number','Amount Paid']:['Company Name','Guest Name','Contact Person Phone','VAT Number','TIN Number','Physical Address','Amount Paid']);

      const content=[headers,...report[type].map(r=>r.columns)].map(row=>row.map(csvCell).join(',')).join('\r\n')+'\r\n';

      audit(user,'download-customer-report',id,type);

      return {filename:`YWCA-shift-${id}-${type}-CUSTOMER-REPORT-NOT-FOR-PASTEL-IMPORT.csv`,mediaType:'text/csv;charset=utf-8',content};});

  }

  return {ready,prepare,detail,download};

}

