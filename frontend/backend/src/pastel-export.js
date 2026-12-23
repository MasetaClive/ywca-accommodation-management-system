import {Router} from 'express';
import {z} from 'zod';
import {reportRange} from './financial-reports.js';
import {decimalCents,money} from './money.js';
import {customerTypesReady} from './customer-types.js';

const fail=(message,status=400)=>{throw Object.assign(new Error(message),{status});};
const date=d=>new Date(d+'T00:00:00Z');
const iso=d=>d.toISOString().slice(0,10);
export function pastelPeriod(query){
 const period=query.period??'custom';if(!['day','week','month','year','custom'].includes(period))return null;
 let from=query.from,to=query.to;
 if(period!=='custom'){
  if(!reportRange({from:query.date,to:query.date})||query.date.slice(0,4)<'1000')return null;
  const d=date(query.date),year=d.getUTCFullYear(),month=d.getUTCMonth();
  if(period==='day')from=to=query.date;
  if(period==='week'){d.setUTCDate(d.getUTCDate()-((d.getUTCDay()+6)%7));from=iso(d);d.setUTCDate(d.getUTCDate()+6);to=iso(d);}
  if(period==='month'){from=iso(new Date(Date.UTC(year,month,1)));to=iso(new Date(Date.UTC(year,month+1,0)));}
  if(period==='year'){from=String(year).padStart(4,'0')+'-01-01';to=String(year).padStart(4,'0')+'-12-31';}
 }
 const range=reportRange({from,to});if(!range||from.slice(0,4)<'1000'||to.slice(0,4)<'1000'||range.start.length!==24||range.end.length!==24)return null;
 return {period,from,to,...range,timeZone:'Africa/Harare'};
}
export const mappingBlockers=Object.freeze([
 'Confirm the installed Pastel document import field meanings, encoding and reference limits.',
 'Confirm tax code, tax rate, inclusive/exclusive treatment and line/document rounding.',
 'Confirm buyer name/address, VAT, TIN, phone and due-date field mappings against a test import.',
 'Obtain accountant review and successful Pastel test-import acceptance before enabling production export.'
]);
export const emptyDraft=()=>({taxCode:'',taxRate:'',taxTreatment:'',rounding:'',referenceMaxLength:null,buyerNameField:null,buyerAddressField:null,buyerVatField:null,buyerTinField:null,buyerPhoneField:null,dueDateField:null,evidence:''});
const position=z.number().int().min(2).max(29).nullable();
const draftSchema=z.object({taxCode:z.string().trim().max(30),taxRate:z.string().trim().max(12).refine(s=>s===''||/^\d{1,3}(?:\.\d{1,4})?$/.test(s)&&Number(s)<=100),taxTreatment:z.enum(['','inclusive','exclusive','exempt']),rounding:z.enum(['','line','document']),referenceMaxLength:z.number().int().min(1).max(64).nullable(),buyerNameField:position,buyerAddressField:position,buyerVatField:position,buyerTinField:position,buyerPhoneField:position,dueDateField:position,evidence:z.string().trim().max(2000)}).strict();
export function validateDraft(body){
 const parsed=draftSchema.safeParse(body);if(!parsed.success)fail('Invalid Pastel draft configuration. Check tax rate, field positions and reference length.');
 const positions=Object.entries(parsed.data).filter(([k,v])=>k.endsWith('Field')&&v!==null).map(([,v])=>v);
 if(new Set(positions).size!==positions.length||positions.some(v=>[2,5,6,7,9,10,20,25].includes(v)))fail('Buyer/due-date fields must be distinct and cannot overwrite observed fixed document fields.');
 return parsed.data;
}
function configuration(db){const row=db.prepare("SELECT value FROM settings WHERE key='pastel_export_draft'").get();return {draft:row?validateDraft(JSON.parse(row.value)):emptyDraft(),status:'unverified',productionEnabled:false,blockers:mappingBlockers,fixed:{customerAccount:'USD001',itemCode:'1100/010',description:'Accommodation'}};}
export function pastelPreview(db,range){
 if(!customerTypesReady(db))fail('The existing customer/company schema must be activated through its approved procedure before this report can be used.',503);
 const rows=db.prepare(`SELECT p.id,p.booking_id,p.amount,p.method,p.paid_at,
 b.client_id,b.company_id,b.booking_number,c.customer_type,c.name,c.first_name,c.surname,c.physical_address,c.national_id,c.contact_number,c.nok_name,
 co.company_name,co.physical_address AS company_address,co.contact_number AS company_phone,co.vat_number,co.tin_number,
 r.receipt_number
 FROM payments p LEFT JOIN bookings b ON b.id=p.booking_id
 LEFT JOIN clients c ON c.id=b.client_id LEFT JOIN clients co ON co.id=b.company_id
 LEFT JOIN receipts r ON r.payment_id=p.id
 WHERE p.status='verified' AND p.voided_at IS NULL
 AND NOT EXISTS(SELECT 1 FROM payment_voids v WHERE v.payment_id=p.id)
 AND julianday(p.paid_at)>=julianday(?) AND julianday(p.paid_at)<julianday(?)
 ORDER BY p.paid_at,p.id`).all(range.start,range.end);
 let total=0n;const ids=new Set(),clients=new Set();
 const payments=rows.map(row=>{
  if(ids.has(row.id)||!Number.isSafeInteger(row.id))fail('Payment identity requires reconciliation before reporting.',409);ids.add(row.id);
  const cents=decimalCents(row.amount);total+=cents;const company=row.company_id!==null,payer=company?row.company_id:row.client_id;if(payer!==null)clients.add(payer);
  return {paymentId:row.id,documentReference:'YP'+row.id.toString(36).toUpperCase().padStart(6,'0'),bookingId:row.booking_id,bookingNumber:row.booking_number,paidAt:row.paid_at,method:row.method,amount:money(cents),receiptNumber:row.receipt_number,clientId:payer,customerType:company?'company':'individual',customerName:company?row.company_name:row.name,guestName:row.name,companyName:row.company_name??null,address:company?row.company_address:row.physical_address,nationalId:row.national_id,contactNumber:company?row.company_phone:row.contact_number,nextOfKin:row.nok_name,vatNumber:company?row.vat_number:null,tinNumber:company?row.tin_number:null};
 });
 const unplaced=db.prepare("SELECT COUNT(*) n FROM payments p WHERE status='verified' AND voided_at IS NULL AND NOT EXISTS(SELECT 1 FROM payment_voids v WHERE v.payment_id=p.id) AND julianday(paid_at) IS NULL").get().n;
 return {range,clientCount:clients.size,paymentCount:payments.length,totalVerified:money(total),payments,unplacedVerifiedPaymentCount:unplaced,unresolvedRelationshipCount:payments.filter(p=>p.clientId==null||!p.customerName).length,productionEnabled:false,blockers:mappingBlockers,referenceStatus:'Stable payment identities; Pastel format/length requires acceptance',currencyStatus:'No historical per-payment currency is recorded; confirm the USD001 account currency before production import.'};
}
// Observed structure only: unknown codes/tax semantics remain unverified. Never used with real payments.
const header=['Header','',' ',' ','USD001','6','','                         ','Y','0','                              ','                              ','                              ','                              ','                              ','                              ','                              ','                              ','     ','0','','                ','                ','                ','1','          ','                ','',' '];
const detail=['Detail','0','1','8.696','10','    ','5','3','0','1100/010       ','Accommodation                           ','4','     ','1','','','','','','','','','','','','','','',''];
export function pastelCsvRow(row){if(row.length!==29)fail('Pastel test records require exactly 29 fields.',409);return row.map(value=>{const s=String(value??'');if(/^[=+\-@\t\r]/.test(s.trimStart())||s.includes('\0'))fail('Unsafe CSV field.',409);return /[",\r\n]/.test(s)?'"'+s.replaceAll('"','""')+'"':s;}).join(',');}
export function syntheticCandidate(range){
 const d=range.from.split('-').reverse().join('/'),records=[];
 for(const [i,name,address] of [[1,'SYNTHETIC INDIVIDUAL','TEST INDIVIDUAL ADDRESS'],[2,'SYNTHETIC COMPANY','TEST COMPANY ADDRESS']]){const h=[...header];h[1]='YT90000'+i;h[6]=d;h[13]=name.padEnd(30);h[14]=address.padEnd(30);h[15]='TEST CITY'.padEnd(30);h[20]=d;records.push(h,[...detail]);}
 return {filename:`SYNTHETIC_TEST_ONLY_YWCA_Pastel_${range.from}_to_${range.to}.csv`,mediaType:'text/csv;charset=us-ascii',content:records.map(pastelCsvRow).join('\r\n')+'\r\n',syntheticOnly:true,productionApproved:false,totalInclusive:'20.00',note:'Unverified sample tax/code values copied only for isolated Pastel test import. Never import into the live company.'};
}
export function createPastelRouter(db,transaction){
 const router=Router(),range=req=>{const r=pastelPeriod(req.query);if(!r)fail('Select valid ordered reporting dates and a supported period.');return r;};
 const safe=fn=>(req,res)=>{try{return fn(req,res);}catch(error){return res.status(error.status||500).json({message:error.status?error.message:'Pastel report could not be prepared.'});}};
 router.get('/configuration',safe((_req,res)=>res.json(configuration(db))));
 router.put('/configuration',safe((req,res)=>{const draft=validateDraft(req.body);transaction(()=>{db.prepare("INSERT INTO settings(key,value) VALUES('pastel_export_draft',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify(draft));db.prepare('INSERT INTO audit_logs(actor_user_id,action,entity_type,details,created_at) VALUES(?,?,?,?,?)').run(req.user.sub,'pastel-configuration-draft','settings',JSON.stringify({status:'unverified',productionEnabled:false}),new Date().toISOString());});return res.json({...configuration(db),message:'Draft saved. Production export remains disabled pending mapping and test-import acceptance.'});}));
 router.get('/preview',safe((req,res)=>res.json(pastelPreview(db,range(req)))));
 router.get('/test-candidate',safe((req,res)=>res.json(syntheticCandidate(range(req)))));
 router.get('/download',safe((req,res)=>{range(req);return res.status(409).json({code:'PASTEL_MAPPING_UNCONFIRMED',message:'Production Pastel export is disabled until field mappings, tax rules and test-import acceptance are confirmed.',blockers:mappingBlockers});}));
 return router;
}
