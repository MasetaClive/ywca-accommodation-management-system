import {decimalCents} from './money.js';
const fail=message=>{throw Object.assign(new Error(message),{status:409});};
export function monetaryAmount(cents){if(cents>BigInt(Number.MAX_SAFE_INTEGER)||cents<BigInt(Number.MIN_SAFE_INTEGER))fail('Report total exceeds safe monetary precision.');return Number(cents)/100;}
export const sumPaymentCents=rows=>rows.reduce((total,row)=>total+decimalCents(row.amount),0n);
export function reversalPredicate(db,alias='p'){
 return db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='payment_voids'").get()?`EXISTS(SELECT 1 FROM payment_voids reversal WHERE reversal.payment_id=${alias}.id)`:'0';
}
export function paymentCategory(row){return row.voided_at||row.reversed?'voided':['verified','pending','rejected'].includes(row.status)?row.status:'excluded';}
export function financialPayments(db,range=null,group='day'){
 const format={day:'%Y-%m-%d',month:'%Y-%m',week:'%Y-W%W'}[group];if(!format)throw Object.assign(new Error('Unsupported report grouping.'),{status:400});
 return db.prepare(`SELECT p.*,${reversalPredicate(db)} AS reversed,strftime('${format}',p.paid_at,'+2 hours') AS period FROM payments p ${range?'WHERE julianday(p.paid_at)>=julianday(?) AND julianday(p.paid_at)<julianday(?)':''} ORDER BY p.id`).all(...(range?[range.start,range.end]:[]));
}
export function verifiedCentsForBooking(db,id){return sumPaymentCents(db.prepare(`SELECT p.amount FROM payments p WHERE p.booking_id=? AND p.status='verified' AND p.voided_at IS NULL AND NOT (${reversalPredicate(db)})`).all(id));}
