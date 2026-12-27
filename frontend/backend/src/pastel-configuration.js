import {Router} from 'express';
import {emptyAccounting,validateAccounting,accountingBlockers,formatDocument,assertConfirmedDocument,encodePastel,digest,layoutIdentity,pastelSources} from './pastel-accounting.js';
import {decimalCents,money} from './money.js';

const prefix='pastel_export_';
const fail=(message,status=400)=>{throw Object.assign(new Error(message),{status});};
export function accountingStore(db){
 const get=key=>{const r=db.prepare('SELECT value FROM settings WHERE key=?').get(prefix+key);return r?JSON.parse(r.value):null;};
 const put=(key,value)=>db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(prefix+key,JSON.stringify(value));
 const profiles=()=>db.prepare("SELECT value FROM settings WHERE key LIKE 'pastel_export_profile:%' ORDER BY key").all().map(r=>JSON.parse(r.value)).sort((a,b)=>b.revision-a.revision);
 const current=()=>{const id=get('current');return id?get('profile:'+id):null;};
 return {get,put,profiles,current};
}
export function createAccountingRouter(db,transaction,{pastelPeriod,pastelPreview,pastelCsvRow,syntheticCandidate}){
 const router=Router(),store=accountingStore(db);
 const audit=(user,action,details)=>db.prepare('INSERT INTO audit_logs(actor_user_id,action,entity_type,details,created_at) VALUES(?,?,?,?,?)').run(user.sub,action,'pastel-export',JSON.stringify(details),new Date().toISOString());
 const downloads=()=>db.prepare("SELECT id,actor_user_id,details,created_at FROM audit_logs WHERE action='pastel-csv-download' ORDER BY id DESC LIMIT 100").all().map(r=>({...r,details:JSON.parse(r.details)}));
 const legacySettings=()=>{const c=emptyAccounting(),legacy=store.get('draft');if(!legacy)return c;for(const key of ['taxCode','taxRate','taxTreatment'])if(typeof legacy[key]==='string')c[key]=legacy[key];if(Number.isInteger(legacy.referenceMaxLength))c.referenceMaxLength=legacy.referenceMaxLength;for(const [key,source] of [['buyerNameField','customerName'],['buyerAddressField','address'],['buyerVatField','vatNumber'],['buyerTinField','tinNumber'],['buyerPhoneField','contactNumber'],['dueDateField','dueDate']])if(Number.isInteger(legacy[key])&&legacy[key]>=2&&legacy[key]<=29){const old=c.header.findIndex(f=>f.source===source);if(old>=0)c.header[old]={source:'blank',value:'',width:0,required:false};c.header[legacy[key]-1]={source,value:'',width:0,required:['customerName','dueDate'].includes(source)};}if(typeof legacy.evidence==='string')c.evidence=legacy.evidence;return validateAccounting(c);};
 const configuration=()=>{const p=store.current(),settings=p?.settings??legacySettings(),blockers=accountingBlockers(settings);if(!p?.confirmation)blockers.push('Manager confirmation of the saved accounting settings is required.');return {settings,revision:p?.revision??0,confirmation:p?.confirmation??null,externalAcceptance:p?.externalAcceptance??{status:'not-tested'},productionEnabled:blockers.length===0,blockers,sources:pastelSources,downloadHistory:downloads(),fixed:{customerAccount:'USD001',itemCode:'1100/010',description:'Accommodation'},history:store.profiles().map(({revision,savedAt,savedBy,confirmation,externalAcceptance,settingsHash,settings})=>({revision,savedAt,savedBy,effectiveFrom:settings.effectiveFrom,settingsHash,confirmation,externalAcceptance}))};};
 const range=req=>{const r=pastelPeriod(req.query);if(!r)fail('Select valid ordered reporting dates and a supported period.');return r;};
 const safe=fn=>(req,res)=>{try{return fn(req,res);}catch(e){return res.status(e.status||500).json({message:e.status?e.message:'Pastel export could not be prepared; no partial export was committed.'});}};
 const revision=body=>{const p=store.current();if(!p||body.revision!==p.revision)fail('Accounting settings changed. Reload and review the current revision.',409);return p;};
 router.get('/configuration',safe((_req,res)=>res.json(configuration())));
 router.get('/configuration/history/:revision',safe((req,res)=>{const id=Number(req.params.revision);if(!Number.isSafeInteger(id)||id<1)fail('Invalid configuration revision.');const p=store.get('profile:'+id);if(!p)fail('Configuration revision not found.',404);res.json(p);}));
 router.put('/configuration',safe((req,res)=>{
  if(!req.body||Object.keys(req.body).some(k=>!['revision','settings'].includes(k)))fail('Submit settings and the reviewed revision.');
  const settings=validateAccounting(req.body.settings);
  transaction(()=>{const old=store.current();if(req.body.revision!==(old?.revision??0))fail('Accounting settings changed. Reload before saving.',409);const id=(old?.revision??0)+1,p={revision:id,settings,settingsHash:digest(settings),savedAt:new Date().toISOString(),savedBy:req.user.sub,confirmation:null,externalAcceptance:{status:'not-tested'}};store.put('profile:'+id,p);store.put('current',id);audit(req.user,'pastel-configuration-saved',{revision:id,settingsHash:p.settingsHash});});
  res.json({...configuration(),message:'Accounting settings saved. Review and confirm this revision before export.'});
 }));
 router.post('/configuration/confirm',safe((req,res)=>{
  if(Object.keys(req.body??{}).some(k=>!['revision','confirmed'].includes(k))||req.body?.confirmed!==true)fail('Explicit Manager confirmation is required.');
  transaction(()=>{const p=revision(req.body),errors=accountingBlockers(p.settings);if(errors.length)fail(errors.join(' '),409);if(!p.confirmation){p.confirmation={by:req.user.sub,at:new Date().toISOString(),settingsHash:p.settingsHash};store.put('profile:'+p.revision,p);audit(req.user,'pastel-configuration-confirmed',{revision:p.revision,settingsHash:p.settingsHash});}});
  res.json({...configuration(),message:'Accounting configuration confirmed. External Pastel import acceptance remains separate.'});
 }));
 router.post('/configuration/acceptance',safe((req,res)=>{
  if(!req.body||Object.keys(req.body).some(k=>!['revision','status','evidence'].includes(k))||!['not-tested','accepted','rejected'].includes(req.body.status)||typeof req.body.evidence!=='string'||req.body.evidence.trim().length<10||req.body.evidence.length>2000)fail('Record the actual external acceptance result and evidence (10–2000 characters).');
  transaction(()=>{const p=revision(req.body);if(!p.confirmation)fail('Confirm accounting settings before recording external acceptance.',409);p.externalAcceptance={status:req.body.status,evidence:req.body.evidence.trim(),by:req.user.sub,at:new Date().toISOString()};store.put('profile:'+p.revision,p);audit(req.user,'pastel-external-acceptance',{revision:p.revision,status:req.body.status,evidence:p.externalAcceptance.evidence});});
  res.json(configuration());
 }));
 function prepare(r){
  const preview=pastelPreview(db,r);if(preview.unplacedVerifiedPaymentCount)fail('Verified payments with invalid dates require reconciliation before any period export.',409);
  if(preview.unresolvedRelationshipCount)fail('Payment/customer relationships require reconciliation before export.',409);
  if(!preview.paymentCount)fail('No eligible verified payments in the selected period.',409);
  const profiles=store.profiles(),documents=[],newDocuments=[],layouts=new Set(),refs=new Set(),currencies=new Set();let accepted=true,net=0n,tax=0n,gross=0n;
  for(const payment of preview.payments){
   const fingerprint=digest({id:payment.paymentId,bookingId:payment.bookingId,clientId:payment.clientId,paidAt:payment.paidAt,method:payment.method,amount:payment.amount,receiptNumber:payment.receiptNumber});
   let doc=store.get('document:'+payment.paymentId);
   if(doc){if(doc.financialFingerprint!==fingerprint)fail('Previously exported payment '+payment.paymentId+' changed and requires accounting reconciliation.',409);}
   else{
    const day=new Date(new Date(payment.paidAt).getTime()+7200000).toISOString().slice(0,10);
    const p=profiles.filter(p=>p.settings.effectiveFrom&&p.settings.effectiveFrom<=day).sort((a,b)=>b.settings.effectiveFrom.localeCompare(a.settings.effectiveFrom)||b.revision-a.revision)[0];
    if(!p||!p.confirmation)fail('No confirmed accounting configuration covers payment '+payment.paymentId+'.',409);
    const errors=accountingBlockers(p.settings);if(errors.length)fail(errors.join(' '),409);
    doc={...formatDocument(payment,p.settings,pastelCsvRow),financialFingerprint:fingerprint,profileRevision:p.revision,profileHash:p.settingsHash,layout:layoutIdentity(p.settings),encoding:p.settings.encoding,externalAccepted:p.externalAcceptance?.status==='accepted'};
    newDocuments.push(doc);
   }
   const profile=profiles.find(p=>p.revision===doc.profileRevision&&p.settingsHash===doc.profileHash);
   if(!profile?.confirmation)fail('Previously exported payment '+payment.paymentId+' requires its confirmed accounting profile.',409);
   assertConfirmedDocument(doc,payment,profile.settings);
   if(refs.has(doc.documentReference))fail('Duplicate document references require reconciliation.',409);refs.add(doc.documentReference);
   layouts.add(doc.layout);currencies.add(doc.currency);accepted=accepted&&profiles.find(p=>p.revision===doc.profileRevision&&p.settingsHash===doc.profileHash)?.externalAcceptance?.status==='accepted';
   net+=BigInt(doc.netAmount.replace('.',''));tax+=BigInt(doc.taxAmount.replace('.',''));gross+=decimalCents(doc.grossAmount);documents.push(doc);
  }
  if(layouts.size!==1||currencies.size!==1)fail('This period contains incompatible accounting layouts or currencies. Select compatible periods; no payments were omitted.',409);
  if(net+tax!==gross||money(gross)!==preview.totalVerified)fail('Export totals do not reconcile with eligible verified payments.',409);
  const content=documents.flatMap(d=>d.rows).map(pastelCsvRow).join('\r\n')+'\r\n',bytes=encodePastel(content,documents[0].encoding);
  return {preview,documents,newDocuments,bytes,file:{filename:(accepted?'':'REQUIRES_PASTEL_ACCEPTANCE_')+'YWCA_Pastel_'+r.from+'_to_'+r.to+'.csv',mediaType:'text/csv',contentBase64:bytes.toString('base64'),sha256:digest(bytes),currency:[...currencies][0],totalVerified:preview.totalVerified,netTotal:money(net),taxTotal:money(tax),paymentCount:documents.length,documentReferences:documents.map(d=>d.documentReference),profileRevisions:[...new Set(documents.map(d=>d.profileRevision))],syntheticOnly:false,externalAcceptance:accepted?'accepted':'not-accepted',posted:false,notice:'Downloading never confirms Pastel import or posting. Repeated or overlapping exports reuse document references; reconcile before import.'}};
 }
 router.get('/preview',safe((req,res)=>{const r=range(req),preview=pastelPreview(db,r);let readiness;try{const p=prepare(r);readiness={productionEnabled:true,blockers:[],netTotal:p.file.netTotal,taxTotal:p.file.taxTotal,currency:p.file.currency,externalAcceptance:p.file.externalAcceptance};}catch(e){if(!e.status)throw e;readiness={productionEnabled:false,blockers:[e.message]};}res.json({...preview,...readiness});}));
 router.get('/test-candidate',safe((req,res)=>{const r=range(req),p=store.current();if(!p?.confirmation)return res.json(syntheticCandidate(r));const errors=accountingBlockers(p.settings);if(errors.length)fail(errors.join(' '),409);const day=r.from<p.settings.effectiveFrom?p.settings.effectiveFrom:r.from,documents=[1,2].map(i=>formatDocument({paymentId:900000+i,paidAt:day+'T10:00:00+02:00',amount:'10.00',customerType:i===1?'individual':'company',customerName:i===1?'SYNTHETIC INDIVIDUAL':'SYNTHETIC COMPANY',guestName:'SYNTHETIC GUEST',companyName:i===2?'SYNTHETIC COMPANY':'',address:'SYNTHETIC TEST ADDRESS',contactNumber:'000000',vatNumber:i===2?'TEST-VAT':'',tinNumber:i===2?'TEST-TIN':'',receiptNumber:'TEST-RECEIPT-'+i,bookingNumber:'TEST-BOOKING-'+i},p.settings,pastelCsvRow));const bytes=encodePastel(documents.flatMap(d=>d.rows).map(pastelCsvRow).join('\r\n')+'\r\n',p.settings.encoding);res.json({filename:'SYNTHETIC_TEST_ONLY_YWCA_Pastel_'+r.from+'_to_'+r.to+'.csv',mediaType:'text/csv',contentBase64:bytes.toString('base64'),sha256:digest(bytes),syntheticOnly:true,productionApproved:false,totalInclusive:'20.00',profileRevision:p.revision,note:'Synthetic acceptance documents generated using the confirmed production formatter and settings. Never import into a live company.'});}));
 router.get('/download',safe((req,res)=>{
  let file;
  transaction(()=>{const p=prepare(range(req)),at=new Date().toISOString();for(const doc of p.newDocuments){
   // Reserve references across all periods, including documents no longer eligible after a void.
   if(db.prepare("SELECT 1 FROM settings WHERE key LIKE 'pastel_export_reference:%' AND key=?").get(prefix+'reference:'+doc.documentReference))fail('Document reference is already reserved; review numbering configuration.',409);
   store.put('reference:'+doc.documentReference,{paymentId:doc.paymentId});store.put('document:'+doc.paymentId,{...doc,createdAt:at,createdBy:req.user.sub});
  }
  audit(req.user,'pastel-csv-download',{from:p.preview.range.from,to:p.preview.range.to,paymentCount:p.file.paymentCount,total:p.file.totalVerified,currency:p.file.currency,sha256:p.file.sha256,profileRevisions:p.file.profileRevisions,externalAcceptance:p.file.externalAcceptance});file=p.file;});res.json({...file,downloadHistory:downloads()});
 }));
 return router;
}
