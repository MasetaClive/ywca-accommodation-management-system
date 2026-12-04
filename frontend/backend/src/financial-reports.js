import {decimalCents} from './money.js';
const day=/^\d{4}-\d{2}-\d{2}$/;
function validDate(value){return typeof value==='string'&&day.test(value)&&Number.isFinite(Date.parse(value+'T00:00:00Z'))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;}
export function reportRange(query){
 if(!validDate(query.from)||!validDate(query.to)||query.from>query.to)return null;
 const start=new Date(query.from+'T00:00:00+02:00').toISOString();
 const end=new Date(Date.parse(query.to+'T00:00:00+02:00')+86400000).toISOString();
 return {start,end};
}
function amount(cents){if(cents>BigInt(Number.MAX_SAFE_INTEGER))throw Object.assign(new Error('Report total exceeds safe monetary precision.'),{status:409});return Number(cents)/100;}
const sum=rows=>rows.reduce((n,p)=>n+decimalCents(p.amount),0n);
function payments(db,range,group='day'){
 const format={day:'%Y-%m-%d',month:'%Y-%m',week:'%Y-W%W'}[group];
 if(!format)throw new Error('Unsupported report grouping');
 return db.prepare(`SELECT *,strftime('${format}',paid_at,'+2 hours') AS period FROM payments WHERE paid_at>=? AND paid_at<?`).all(range.start,range.end);
}
const eligible=p=>!p.voided_at&&['verified','pending'].includes(p.status);
export function financialReport(db,range){
 const all=payments(db,range),verified=all.filter(p=>eligible(p)&&p.status==='verified'),pending=all.filter(p=>eligible(p)&&p.status==='pending');
 const voids=db.prepare('SELECT p.amount FROM payment_voids pv JOIN payments p ON p.id=pv.payment_id WHERE p.paid_at>=? AND p.paid_at<?').all(range.start,range.end);
 const v=sum(verified),p=sum(pending);
 return {totalIncome:amount(v),totalPayments:amount(v+p),incomeVerified:amount(v),pendingPayments:pending.length,pendingAmount:amount(p),voids:voids.length,voidedAmount:amount(sum(voids))};
}
export function incomeReport(db,range,group='day'){
 const groups=new Map();for(const p of payments(db,range,group).filter(eligible)){if(!groups.has(p.period))groups.set(p.period,[]);groups.get(p.period).push(p);}
 return {incomeByPeriod:[...groups].sort(([a],[b])=>a.localeCompare(b)).map(([period,rows])=>({period,verified:amount(sum(rows.filter(p=>p.status==='verified'))),pending:amount(sum(rows.filter(p=>p.status==='pending'))),total:amount(sum(rows)),count:rows.length}))};
}
export function methodReport(db,range){
 const groups=new Map();for(const p of payments(db,range).filter(eligible)){if(!groups.has(p.method))groups.set(p.method,[]);groups.get(p.method).push(p);}
 return {paymentsByMethod:[...groups].map(([method,rows])=>({method,verified:amount(sum(rows.filter(p=>p.status==='verified'))),count:rows.length})).sort((a,b)=>b.verified-a.verified||a.method.localeCompare(b.method))};
}

// The aggregate covers the complete eligible population, never the detail page.
export function outstandingReport(db, {offset=0,limit=100}={}) {
 if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(limit)||limit<1||limit>100)throw Object.assign(new Error('Invalid outstanding-balance page.'),{status:400});
 const rows=db.prepare(`SELECT b.id,b.booking_number AS bookingNumber,b.total_amount AS total,b.required_amount AS required,
 c.name AS clientName,c.first_name AS firstName,c.surname,c.national_id AS nationalId
 FROM bookings b LEFT JOIN clients c ON c.id=b.client_id
 WHERE b.cancelled_at IS NULL AND b.status IN ('expected','checked-in') ORDER BY b.id DESC`).all();
 const eligibleIds=new Set(rows.map(row=>row.id));
 const paid=new Map();for(const p of db.prepare("SELECT booking_id,amount FROM payments WHERE status='verified' AND voided_at IS NULL").all())if(eligibleIds.has(p.booking_id))paid.set(p.booking_id,(paid.get(p.booking_id)||0n)+decimalCents(p.amount));
 let outstanding=0n;
 const balances=rows.map(row=>{const total=row.total===0?0n:decimalCents(row.total),verified=paid.get(row.id)||0n;const balance=total>verified?total-verified:0n;outstanding+=balance;return {...row,paid:amount(verified),balance:amount(balance)};});
 const page=balances.slice(offset,offset+limit),count=balances.length;
 return {balances:page,totalOutstanding:amount(outstanding),totalEligibleCount:count,pagination:{offset,limit,returned:page.length,hasMore:offset+page.length<count,nextOffset:offset+page.length<count?offset+limit:null,previousOffset:offset>0?Math.max(0,offset-limit):null}};
}
