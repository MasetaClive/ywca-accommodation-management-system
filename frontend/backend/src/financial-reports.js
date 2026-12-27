import {decimalCents} from './money.js';
const day=/^\d{4}-\d{2}-\d{2}$/;
function validDate(value){return typeof value==='string'&&day.test(value)&&Number.isFinite(Date.parse(value+'T00:00:00Z'))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;}
export function reportRange(query){
 if(!validDate(query.from)||!validDate(query.to)||query.from>query.to)return null;
 const start=new Date(query.from+'T00:00:00+02:00').toISOString();
 const end=new Date(Date.parse(query.to+'T00:00:00+02:00')+86400000).toISOString();
 return {start,end};
}
import {monetaryAmount as amount,sumPaymentCents as sum,financialPayments as payments,paymentCategory,reversalPredicate} from './financial-ledger.js';
export function financialReport(db,range){
 const all=payments(db,range),verified=all.filter(p=>paymentCategory(p)==='verified'),pending=all.filter(p=>paymentCategory(p)==='pending'),voided=all.filter(p=>paymentCategory(p)==='voided'),rejected=all.filter(p=>paymentCategory(p)==='rejected');
 const v=sum(verified),p=sum(pending);
 return {totalIncome:amount(v),totalPayments:amount(v+p),incomeVerified:amount(v),verifiedPayments:verified.length,pendingPayments:pending.length,pendingAmount:amount(p),voids:voided.length,voidedAmount:amount(sum(voided)),rejectedPayments:rejected.length,rejectedAmount:amount(sum(rejected)),transactionCount:all.length};
}
function grouped(rows,key){const groups=new Map();for(const p of rows){if(!groups.has(p[key]))groups.set(p[key],[]);groups.get(p[key]).push(p);}return groups;}
function aggregate(rows){const verified=rows.filter(p=>paymentCategory(p)==='verified'),pending=rows.filter(p=>paymentCategory(p)==='pending'),rejected=rows.filter(p=>paymentCategory(p)==='rejected'),voided=rows.filter(p=>paymentCategory(p)==='voided');return {verified:amount(sum(verified)),pending:amount(sum(pending)),total:amount(sum([...verified,...pending])),count:verified.length+pending.length,verifiedCount:verified.length,pendingCount:pending.length,rejectedCount:rejected.length,voidCount:voided.length,rejected:amount(sum(rejected)),voided:amount(sum(voided))};}
export function incomeReport(db,range,group='day'){return {incomeByPeriod:[...grouped(payments(db,range,group),'period')].sort(([a],[b])=>String(a).localeCompare(String(b))).map(([period,rows])=>({period,...aggregate(rows)}))};}
export function methodReport(db,range){return {paymentsByMethod:[...grouped(payments(db,range),'method')].map(([method,rows])=>({method,...aggregate(rows)})).sort((a,b)=>b.verified-a.verified||String(a.method).localeCompare(String(b.method)))};}

// The aggregate covers the complete eligible population, never the detail page.
export function outstandingReport(db, {offset=0,limit=100}={}) {
 if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(limit)||limit<1||limit>100)throw Object.assign(new Error('Invalid outstanding-balance page.'),{status:400});
 const rows=db.prepare(`SELECT b.id,b.booking_number AS bookingNumber,b.total_amount AS total,b.required_amount AS required,
 c.name AS clientName,c.first_name AS firstName,c.surname,c.national_id AS nationalId
 FROM bookings b LEFT JOIN clients c ON c.id=b.client_id
 WHERE b.cancelled_at IS NULL AND b.status IN ('expected','checked-in') ORDER BY b.id DESC`).all();
 const eligibleIds=new Set(rows.map(row=>row.id));
 const paid=new Map();for(const p of db.prepare(`SELECT p.booking_id,p.amount FROM payments p WHERE p.status='verified' AND p.voided_at IS NULL AND NOT (${reversalPredicate(db)})`).all())if(eligibleIds.has(p.booking_id))paid.set(p.booking_id,(paid.get(p.booking_id)||0n)+decimalCents(p.amount));
 let outstanding=0n,totalBooked=0n,totalVerifiedPaid=0n,totalOverpayment=0n;
 const balances=rows.map(row=>{const total=row.total===0?0n:decimalCents(row.total),verified=paid.get(row.id)||0n;const balance=total>verified?total-verified:0n;outstanding+=balance;totalBooked+=total;totalVerifiedPaid+=verified;if(verified>total)totalOverpayment+=verified-total;return {...row,paid:amount(verified),balance:amount(balance)};});
 const page=balances.slice(offset,offset+limit),count=balances.length;
 return {balances:page,totalOutstanding:amount(outstanding),totalBooked:amount(totalBooked),totalVerifiedPaid:amount(totalVerifiedPaid),totalOverpayment:amount(totalOverpayment),totalEligibleCount:count,pagination:{offset,limit,returned:page.length,hasMore:offset+page.length<count,nextOffset:offset+page.length<count?offset+limit:null,previousOffset:offset>0?Math.max(0,offset-limit):null}};
}
