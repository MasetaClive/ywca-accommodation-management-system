import {z} from 'zod';
import {createHash} from 'node:crypto';
import {decimalCents,money} from './money.js';

const fail=(message,status=400)=>{throw Object.assign(new Error(message),{status});};
export const digest=value=>createHash('sha256').update(typeof value==='string'||Buffer.isBuffer(value)?value:JSON.stringify(value)).digest('hex');
const sources=['blank','unconfirmed','literal','recordType','account','itemCode','description','documentReference','transactionDate','dueDate','customerName','guestName','companyName','address','vatNumber','tinNumber','contactNumber','receiptNumber','bookingNumber','currency','taxCode','taxRate','taxTreatment','quantity','unitPrice','netAmount','taxAmount','grossAmount'];
export {sources as pastelSources};
const slot=z.object({source:z.enum(sources),value:z.string().max(200),width:z.number().int().min(0).max(200),required:z.union([z.boolean(),z.enum(['company','individual'])])}).strict();
const schema=z.object({
 taxCode:z.string().trim().max(30),taxRate:z.string().trim().max(12).refine(s=>s===''||/^\d{1,3}(?:\.\d{1,4})?$/.test(s)&&Number(s)<=100),
 taxTreatment:z.enum(['','inclusive','exclusive','exempt']),rounding:z.enum(['','half-up','half-even','down']),roundingTarget:z.enum(['','tax','net']),
 currency:z.string().regex(/^$|^[A-Z]{3}$/),currencyConfirmed:z.boolean(),effectiveFrom:z.string().regex(/^$|^\d{4}-\d{2}-\d{2}$/),
 referencePrefix:z.string().regex(/^[A-Z0-9]{0,10}$/),referenceWidth:z.number().int().min(1).max(16),referenceMaxLength:z.number().int().min(1).max(32),
 dueDays:z.number().int().min(0).max(3650).nullable(),dateFormat:z.enum(['','DD/MM/YYYY','YYYY-MM-DD']),encoding:z.enum(['','ascii','utf8','windows-1252']),
 unitPrecision:z.number().int().min(2).max(6),header:z.array(slot).length(29),detail:z.array(slot).length(29),evidence:z.string().trim().max(2000)
}).strict();
const field=(source='blank',width=0,required=false,value='')=>({source,value,width,required});
const confirmedMappings=[['header',0,'recordType'],['header',4,'account'],['detail',0,'recordType'],['detail',2,'quantity'],['detail',3,'unitPrice'],['detail',4,'grossAmount'],['detail',9,'itemCode'],['detail',10,'description']];
export function emptyAccounting(){
 const header=Array.from({length:29},()=>field()),detail=Array.from({length:29},()=>field());
 for(const [i,width] of [[2,1],[3,1],[7,25],[10,30],[11,30],[12,30],[15,30],[16,30],[17,30],[18,5],[21,16],[22,16],[23,16],[25,10],[26,16],[28,1]])header[i]=field('blank',width);
 detail[5]=field('blank',4);detail[12]=field('blank',5);
 header[0]=field('recordType');header[1]=field('documentReference',0,true);header[4]=field('account');header[6]=field('transactionDate',0,true);
 header[13]=field('customerName',30,true);header[14]=field('address',30);header[20]=field('dueDate',0,true);
 // Sample nonblank codes have unknown semantics. An accountant must explicitly configure them.
 for(const i of [5,8,9,19,24])header[i]=field('unconfirmed');
 detail[0]=field('recordType');detail[1]=field('unconfirmed');detail[2]=field('quantity');detail[3]=field('unitPrice');detail[4]=field('grossAmount');
 detail[6]=field('taxCode',0,true);for(const i of [7,8,11,13])detail[i]=field('unconfirmed');
 detail[9]=field('itemCode',15);detail[10]=field('description',40);
 return {taxCode:'',taxRate:'',taxTreatment:'',rounding:'',roundingTarget:'',currency:'',currencyConfirmed:false,effectiveFrom:'',referencePrefix:'YP',referenceWidth:6,referenceMaxLength:8,dueDays:null,dateFormat:'',encoding:'',unitPrecision:3,header,detail,evidence:''};
}
export function validateAccounting(body){
 const p=schema.safeParse(body);if(!p.success)fail('Invalid accounting configuration: check tax rate, dates, currency, numbering and all 29 field definitions.');
 const c=p.data;
 if(c.effectiveFrom&&(!Number.isFinite(Date.parse(c.effectiveFrom+'T00:00:00Z'))||new Date(c.effectiveFrom+'T00:00:00Z').toISOString().slice(0,10)!==c.effectiveFrom))fail('Invalid configuration effective date.');
 if(c.taxTreatment==='exempt'&&c.taxRate!==''&&Number(c.taxRate)!==0)fail('Exempt treatment requires a zero VAT rate.');
 for(const [kind,position,source] of confirmedMappings)if(c[kind][position].source!==source)fail('Confirmed 29-field record, account, quantity, exclusive/inclusive unit-price and item mappings cannot be replaced.');
 for(const kind of ['header','detail'])for(const s of c[kind]){
  if(/[\u0000-\u001f]/.test(s.value)||/^[=+\-@]/.test(s.value.trimStart()))fail('Unsafe literal field value.');
  if(['recordType','account','itemCode','description'].includes(s.source)&&!((kind==='header'&&['recordType','account'].includes(s.source))||(kind==='detail'&&['recordType','itemCode','description'].includes(s.source))))fail('Invalid fixed-field source.');
 }
 return c;
}
export function accountingBlockers(c){
 const errors=[];
 for(const [kind,position,source] of confirmedMappings)if(c[kind][position].source!==source)errors.push('Restore confirmed '+kind+' field '+(position+1)+' ('+source+').');
 for(const [key,label] of [['taxCode','VAT code'],['taxRate','VAT rate'],['taxTreatment','tax treatment'],['rounding','rounding rule'],['roundingTarget','tax/net rounding target'],['currency','currency'],['effectiveFrom','effective date'],['dateFormat','date format'],['encoding','CSV encoding'],['evidence','accounting mapping evidence']])if(c[key]==='')errors.push('Configure '+label+'.');
 if(!c.currencyConfirmed)errors.push('Confirm the currency of historical payments and account USD001; no currency conversion is performed.');
 if(c.dueDays===null)errors.push('Configure payment-date due-day offset.');
 if(c.referencePrefix.length+c.referenceWidth>c.referenceMaxLength)errors.push('Document numbering exceeds its maximum length.');
 if([...c.header,...c.detail].some(f=>f.source==='unconfirmed'))errors.push('Resolve every unconfirmed CSV field.');
 for(const source of ['documentReference','transactionDate','dueDate','customerName'])if(!c.header.some(f=>f.source===source))errors.push('Map header '+source+'.');
 for(const source of ['quantity','unitPrice','grossAmount','taxCode'])if(!c.detail.some(f=>f.source===source))errors.push('Map detail '+source+'.');
 for(const source of ['documentReference','transactionDate','dueDate','customerName','quantity','unitPrice','grossAmount','taxCode'])if([...c.header,...c.detail].filter(f=>f.source===source).length>1)errors.push('Ambiguous repeated mapping: '+source+'.');
 return errors;
}
function rounded(n,d,mode){
 const q=n/d,r=n%d;if(mode==='down')return q;
 return q+(r*2n>d||(r*2n===d&&(mode==='half-up'||q%2n===1n))?1n:0n);
}
export function amounts(amount,c){
 const gross=decimalCents(amount),parts=c.taxRate.split('.'),rate=BigInt(parts[0]+(parts[1]||'').padEnd(4,'0')),base=1000000n;
 // A payment is the gross control amount, including for exclusive-price document layouts.
 const net=c.taxTreatment==='exempt'?gross:c.roundingTarget==='tax'?gross-rounded(gross*rate,base+rate,c.rounding):rounded(gross*base,base+rate,c.rounding),tax=gross-net;
 const scale=10n**BigInt(c.unitPrecision),exclusive=c.taxTreatment==='exclusive';
 const unitScaled=exclusive?rounded(gross*base*scale,100n*(base+rate),c.rounding):gross*scale/100n;
 if(exclusive){const serializedNet=rounded(unitScaled*100n,scale,c.rounding),serializedTax=rounded(unitScaled*rate*100n,scale*base,c.rounding);if(serializedNet!==net||serializedTax!==tax||serializedNet+serializedTax!==gross)fail('Configured exclusive unit-price precision and VAT rounding do not reconcile with verified gross. Review precision or the approved tax treatment; no export was created.',409);}
 const unitPrice=String(unitScaled/scale)+'.'+String(unitScaled%scale).padStart(c.unitPrecision,'0');
 if(net+tax!==gross)fail('Tax reconciliation failed.',409);
 return {netAmount:money(net),taxAmount:money(tax),grossAmount:money(gross),unitPrice};
}
const cp1252=new Map();for(let n=0;n<256;n++)cp1252.set(new TextDecoder('windows-1252').decode(Uint8Array.of(n)),n);
export function encodePastel(content,encoding){
 if(encoding==='utf8')return Buffer.from(content,'utf8');
 const bytes=[];for(const char of content){const n=encoding==='ascii'?(char.codePointAt(0)<128?char.codePointAt(0):undefined):cp1252.get(char);if(n===undefined)fail('A CSV field cannot be represented in the configured encoding; update the source or approved encoding without truncation.',409);bytes.push(n);}return Buffer.from(bytes);
}
export function formatDocument(payment,c,csvRow){
 const date=new Date(new Date(payment.paidAt).getTime()+7200000).toISOString().slice(0,10);
 if(date<c.effectiveFrom)fail('A payment predates the accounting configuration effective date.',409);
 const due=new Date(date+'T00:00:00Z');due.setUTCDate(due.getUTCDate()+c.dueDays);
 const format=d=>c.dateFormat==='DD/MM/YYYY'?d.split('-').reverse().join('/'):d;
 const ref=c.referencePrefix+payment.paymentId.toString(36).toUpperCase().padStart(c.referenceWidth,'0');
 if(ref.length>c.referenceMaxLength)fail('A payment document reference exceeds the configured limit; no records exported.',409);
 // The confirmed import layout carries BOTH prices: D4 exclusive and D5 inclusive, regardless of input tax treatment.
 const a=amounts(payment.amount,{...c,taxTreatment:c.taxTreatment==='exempt'?'exempt':'exclusive'}),values={...payment,...a,documentReference:ref,transactionDate:format(date),dueDate:format(due.toISOString().slice(0,10)),currency:c.currency,taxCode:c.taxCode,taxRate:c.taxRate,taxTreatment:c.taxTreatment,quantity:'1',account:'USD001',itemCode:'1100/010',description:'Accommodation'};
 const render=(fields,kind)=>fields.map(s=>{
  let value=s.source==='recordType'?kind:s.source==='blank'?'':s.source==='literal'?s.value:values[s.source];
  if((s.required===true||s.required===payment.customerType)&&(value===null||value===undefined||String(value).trim()===''))fail('Payment '+payment.paymentId+' is missing required '+s.source+'; no records exported.',409);
  value=String(value??'');if(/[\u0000-\u001f]/.test(value))fail('Control characters in a CSV field require reconciliation.',409);
  if(s.width&&value.length>s.width)fail('Payment '+payment.paymentId+' exceeds the width of '+s.source+'; no truncation performed.',409);
  return s.width?value.padEnd(s.width):value;
 });
 const rows=[render(c.header,'Header'),render(c.detail,'Detail')];rows.forEach(csvRow);
 return {paymentId:payment.paymentId,documentReference:ref,rows,...a,currency:c.currency};
}
export function assertConfirmedDocument(doc,payment,c){
 const errors=accountingBlockers(c);if(errors.length)fail('Previously exported payment '+payment.paymentId+' requires accounting configuration reconciliation: '+errors.join(' '),409);
 const expected=amounts(payment.amount,{...c,taxTreatment:c.taxTreatment==='exempt'?'exempt':'exclusive'});
 const rows=doc.rows;
 if(doc.netAmount!==expected.netAmount||doc.taxAmount!==expected.taxAmount||doc.grossAmount!==expected.grossAmount||
    !Array.isArray(rows)||rows.length!==2||rows.some(row=>!Array.isArray(row)||row.length!==29)||
    [[0,0,'Header'],[0,4,'USD001'],[1,0,'Detail'],[1,2,'1'],[1,3,expected.unitPrice],[1,4,expected.grossAmount],[1,9,'1100/010'],[1,10,'Accommodation']].some(([r,i,value])=>String(rows[r][i]).trim()!==value))
   fail('Previously exported payment '+payment.paymentId+' does not match the confirmed exclusive/inclusive 29-field layout; reconcile the sealed document before import. Existing references were preserved.',409);
}
export function layoutIdentity(c){return digest({header:c.header,detail:c.detail,dateFormat:c.dateFormat,encoding:c.encoding,currency:c.currency});}
