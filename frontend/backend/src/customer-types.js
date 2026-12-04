// Opt-in additive customer schema. Never enabled implicitly.
export const customerTypesReady = db => db.prepare("PRAGMA table_info(bookings)").all().some(c=>c.name==='company_id') && db.prepare("PRAGMA table_info(clients)").all().some(c=>c.name==='customer_type');
const fail=(message,status=400)=>{throw Object.assign(new Error(message),{status});};
export function initializeCustomerTypes(db) {
  const add=(table,name,sql)=>{if(!db.prepare(`PRAGMA table_info(${table})`).all().some(c=>c.name===name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${sql}`);};
  add('clients','customer_type',"TEXT NOT NULL DEFAULT 'individual' CHECK(customer_type IN ('individual','company'))");
  for(const name of ['company_name','vat_number','tin_number','physical_address']) add('clients',name,'TEXT');
  add('bookings','company_id','INTEGER REFERENCES clients(id)');
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS company_name_unique ON clients(upper(trim(company_name))) WHERE customer_type='company';
    CREATE UNIQUE INDEX IF NOT EXISTS company_vat_unique ON clients(upper(trim(vat_number))) WHERE customer_type='company' AND vat_number IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS company_tin_unique ON clients(upper(trim(tin_number))) WHERE customer_type='company' AND tin_number IS NOT NULL;
    CREATE TABLE IF NOT EXISTS customer_shift_reports(shift_id INTEGER PRIMARY KEY REFERENCES staff_shifts(id),snapshot_json TEXT NOT NULL,created_at TEXT NOT NULL,created_by_user_id INTEGER NOT NULL REFERENCES users(id));
    CREATE TABLE IF NOT EXISTS customer_report_payments(payment_id INTEGER PRIMARY KEY REFERENCES payments(id),shift_id INTEGER NOT NULL REFERENCES customer_shift_reports(shift_id),booking_id INTEGER NOT NULL REFERENCES bookings(id));`);
}
export function customerAudit(db,user,action,id,details={}) {
  db.prepare('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,details,created_at) VALUES(?,?,?,?,?,?)').run(user.sub,action,'client',id,JSON.stringify(details),new Date().toISOString());
}
export function registerTypedCustomer(db,data,user) {
  if(!customerTypesReady(db)) fail('Customer types require approved additive schema activation.',503);
  const type=data.customer_type;
  if(!['individual','company'].includes(type)) fail('Select Walk-in Individual or Company.');
  const fields=['first_name','surname','national_id','contact_number','nok_name','nok_contact','company_name','vat_number','tin_number','physical_address','email','notes'];
  const c={};
  for(const key of fields) {if(data[key]!=null && typeof data[key]!=='string') fail('Invalid customer field.'); c[key]=(data[key]||'').trim(); if(c[key].length>({notes:1000,physical_address:300}[key]||120)) fail('Customer field exceeds permitted length.');}
  const required=type==='company'?['company_name','contact_number','vat_number','tin_number','physical_address']:['first_name','surname','national_id','contact_number','nok_name','nok_contact'];
  if(required.some(k=>!c[k])) fail('Complete all required customer details.');
  if(c.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.email)) fail('Enter a valid email address.');
  const name=type==='company'?c.company_name:`${c.first_name} ${c.surname}`;
  const matches=type==='company'?db.prepare("SELECT * FROM clients WHERE customer_type='company' AND (upper(trim(company_name))=upper(?) OR upper(trim(vat_number))=upper(?) OR upper(trim(tin_number))=upper(?))").all(c.company_name,c.vat_number,c.tin_number):db.prepare("SELECT * FROM clients WHERE customer_type='individual' AND (upper(trim(national_id))=upper(?) OR upper(name)=upper(?))").all(c.national_id,name);
  if(matches.length) {
    if(matches.length!==1) fail('Conflicting customer identities. Review existing records.',409);
    const old=matches[0];
    if(type==='company' && ['company_name','vat_number','tin_number'].some(k=>old[k]?.trim().toUpperCase()!==c[k].toUpperCase())) fail('Company identity conflicts with an existing registration. Select or review that company.',409);
    if(type==='individual' && old.national_id && old.national_id.trim().toUpperCase()!==c.national_id.toUpperCase()) fail('This name belongs to another National ID. Review the existing record.',409);
    if(!data.reuseExisting) fail('Customer is already registered.',409);
    return {id:old.id,clientId:old.id,name:old.name,customerType:type,reused:true};
  }
  const id=Number(db.prepare(`INSERT INTO clients(name,first_name,surname,national_id,contact_number,nok_name,nok_contact,email,phone,notes,created_at,customer_type,company_name,vat_number,tin_number,physical_address) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(name,type==='individual'?c.first_name:null,type==='individual'?c.surname:null,type==='individual'?c.national_id:null,c.contact_number,type==='individual'?c.nok_name:null,type==='individual'?c.nok_contact:null,c.email||null,c.contact_number,c.notes||null,new Date().toISOString(),type,type==='company'?c.company_name:null,type==='company'?c.vat_number:null,type==='company'?c.tin_number:null,c.physical_address||null).lastInsertRowid);
  customerAudit(db,user,'create-client',id,{customerType:type});
  return {id,clientId:id,name,customerType:type,reused:false};
}
export function validateBookingParties(db,guestId,companyId) {
  if(!customerTypesReady(db)) {if(companyId) fail('Company bookings require approved schema activation.',503); return;}
  const guest=db.prepare('SELECT * FROM clients WHERE id=?').get(guestId||0);
  if(guest?.customer_type==='company') fail('Select the individual occupying the room separately from the paying company.');
  if(companyId) {
    const company=db.prepare('SELECT * FROM clients WHERE id=?').get(companyId);
    if(company?.customer_type!=='company') fail('Select a registered paying company.');
    if(!guest || ['first_name','surname','national_id','contact_number','nok_name','nok_contact'].some(k=>!guest[k]?.trim())) fail('Company bookings require a registered individual guest with identity, contact and next-of-kin details.');
  }
}
