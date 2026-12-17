import {waitForDashboardHydration} from '../frontend/e2e/login-readiness.mjs';
import {test,expect,login,api,withDb} from '../frontend/e2e/fixtures.mjs';
async function nav(page){await page.getByRole('navigation').getByRole('button',{name:'Payments',exact:true}).click();
 const ready=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/dashboard'&&r.request().method()==='GET');
 await page.getByRole('button',{name:'Refresh data',exact:true}).click();
 expect((await ready).status()).toBe(200);
 await expect(page.getByRole('button',{name:'Refresh data',exact:true})).toBeEnabled();}
async function payment(page,suffix,verify=true){
 const c=await api(page,'/clients',{customer_type:'individual',first_name:'Synthetic'+('Long'.repeat(18)),surname:suffix+'X'.repeat(65),national_id:'THERMAL-'+suffix,contact_number:'0001',nok_name:'Synthetic Kin',nok_contact:'0002',physical_address:'Synthetic address',reuseExisting:true});
 expect(c.status).toBe(201);
 const start=Date.now()+(700+suffix.length*3)*86400000;
 const b=await api(page,'/bookings',{roomId:2,clientId:c.body.clientId,source:'manual',checkInExpectedAt:new Date(start).toISOString(),checkOutExpectedAt:new Date(start+86400000).toISOString()});
 expect(b.status).toBe(201);
 const p=await api(page,'/payments',{bookingId:b.body.bookingId,amount:12345.67,method:'bank_transfer',reference:'SYNTHETIC'+('X'.repeat(70)),idempotencyKey:crypto.randomUUID()});
 expect(p.status).toBe(201);
 if(verify)expect((await api(page,'/payments/'+p.body.paymentId+'/verify',{status:'verified'})).status).toBe(200);
 return p.body.paymentId;
}
async function preview(page,id){await nav(page);
 await page.locator('#ui-app-field-1').fill(String(id));
 await page.getByRole('button',{name:'Find Receipt',exact:true}).click();
 await page.getByRole('button',{name:'Print Receipt',exact:true}).click();
 await expect(page.getByRole('dialog',{name:'Receipt preview'})).toBeVisible();}
function financial(){return withDb(db=>Object.fromEntries(['payments','receipts','bookings','accounting_batches','accounting_payment_reservations'].filter(name=>db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name)).map(name=>[name,db.prepare('SELECT * FROM '+name+' ORDER BY rowid').all()])));}
test('T01 thermal and A4 reprints preserve financial state, wrap long content and remember paper',async({page})=>{
 await login(page);
 const id=await payment(page,'Formats');
 await preview(page,id);
 const dialog=page.getByRole('dialog',{name:'Receipt preview'}),before=financial();
 await page.evaluate(()=>{window.syntheticPrints=[];window.print=()=>{const overlay=document.querySelector('.receipt-print-overlay');window.syntheticPrints.push({authorized:overlay.dataset.printAuthorized,format:overlay.dataset.paperFormat,text:overlay.textContent});};});
 for(const format of ['thermal-58','thermal-80','a4']){
  if(format!=='a4')await dialog.getByLabel('Thermal paper').selectOption(format);
  await dialog.getByRole('button',{name:format==='a4'?'Print A4':'Print Thermal',exact:true}).click();
  await expect.poll(()=>page.evaluate(()=>window.syntheticPrints.at(-1)?.format)).toBe(format);
  await expect(dialog).not.toHaveAttribute('data-print-authorized','true');
  expect(await page.evaluate(()=>window.syntheticPrints.at(-1).authorized)).toBe('true');
  await page.emulateMedia({media:'print'});
 await expect(dialog).not.toBeVisible();
 await expect(page.locator('.receipt-print-warning')).toBeVisible();
 await page.emulateMedia({media:'screen'});
 await expect(dialog.locator('.receipt-print-actions')).toBeVisible();
  if(format!=='a4'){
   // Test the actual print layout inside the authorized print window, not just screen preview.
   await page.evaluate(()=>document.querySelector('.receipt-print-overlay').setAttribute('data-print-authorized','true'));
   await page.emulateMedia({media:'print'});
   const layout=await dialog.locator('.receipt-paper').evaluate(el=>({width:el.getBoundingClientRect().width,height:el.getBoundingClientRect().height,overflow:el.scrollWidth>el.clientWidth+1,breakAfter:getComputedStyle(el).breakAfter,position:getComputedStyle(el.closest('.receipt-print-overlay')).position}));
   expect(await page.evaluate(()=>getComputedStyle(document.body).minWidth)).toBe('0px');
 expect(layout.width).toBeCloseTo((format==='thermal-58'?54:76)*96/25.4,0);
 expect(layout.overflow).toBe(false);
 expect(layout.breakAfter).toBe('auto');
 expect(layout.position).toBe('static');
 await expect(page.locator('.app-main')).not.toBeVisible();
   const pdf=await page.pdf({width:format==='thermal-58'?'58mm':'80mm',height:Math.ceil(layout.height+18)+'px',printBackground:false,displayHeaderFooter:false});
   expect(pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)).toHaveLength(1);
   await page.emulateMedia({media:'screen'});
 await expect(dialog.locator('.receipt-print-actions')).toBeVisible();
 await page.evaluate(()=>document.querySelector('.receipt-print-overlay').removeAttribute('data-print-authorized'));
  }
 }
 expect(await page.evaluate(()=>window.syntheticPrints.every(p=>p.text.includes('12345.67')&&p.text.includes('SYNTHETIC'+('X'.repeat(70)))&&p.text.includes('Official Receipt No:')))).toBe(true);
 // Returning from a canceled browser print dialog has exactly the same no-write path.
 expect(financial()).toEqual(before);
 await dialog.getByRole('button',{name:'Close',exact:true}).click();
 await waitForDashboardHydration(page,()=>page.reload());
 await preview(page,id);
 await expect(page.getByLabel('Thermal paper')).toHaveValue('thermal-80');
 expect(financial()).toEqual(before);
});
test('T02 pending thermal acknowledgment stays distinct and voided receipts retain current VOIDED status',async({page})=>{
 await login(page);
 const id=await payment(page,'PendingStatus',false);
 await nav(page);
 await page.locator('#ui-app-field-1').fill(String(id));
 await page.getByRole('button',{name:'Find Receipt',exact:true}).click();
 await expect(page.getByRole('button',{name:'Print Receipt',exact:true})).toHaveCount(0);
 // Use the existing payment-list acknowledgment action.
 const row=page.getByRole('row').filter({has:page.getByRole('cell',{name:'#'+id,exact:true})});
 await row.getByRole('button',{name:/acknowledg/i}).click();
 const dialog=page.getByRole('dialog',{name:'Receipt preview'});
 await expect(dialog).toContainText('PENDING VERIFICATION');
 await expect(dialog).toContainText('Not an official receipt');
 await dialog.getByLabel('Thermal paper').selectOption('thermal-58');
 await page.evaluate(()=>{window.syntheticReceiptText='';window.print=()=>window.syntheticReceiptText=document.querySelector('.receipt-paper').textContent;});
 const before=financial();
 await dialog.getByRole('button',{name:'Print Thermal',exact:true}).click();
 await expect.poll(()=>page.evaluate(()=>window.syntheticReceiptText)).toContain('PENDING VERIFICATION');
 expect(financial()).toEqual(before);
 await dialog.getByRole('button',{name:'Close',exact:true}).click();
 expect((await api(page,'/payments/'+id+'/verify',{status:'verified'})).status).toBe(200);
 expect((await api(page,'/payments/'+id+'/void',{reason:'Synthetic thermal void test'})).status).toBe(200);
 await preview(page,id);
 await expect(dialog).toContainText('VOIDED');
 const voidBefore=financial();
 await dialog.getByRole('button',{name:'Print Thermal',exact:true}).click();
 await expect.poll(()=>page.evaluate(()=>window.syntheticReceiptText)).toContain('VOIDED');
 expect(financial()).toEqual(voidBefore);
});

test('T03 Matron thermal print uses current authorization and expired sessions cannot print',async({page})=>{
 await login(page);
 const id=await payment(page,'MatronSecurity');
 await page.getByRole('button',{name:'Log Out',exact:true}).click();
 await expect(page.getByRole('heading',{name:'Sign In',exact:true})).toBeVisible();
 await login(page,'matron');
 await preview(page,id);
 const dialog=page.getByRole('dialog',{name:'Receipt preview'});
 await dialog.getByLabel('Thermal paper').selectOption('thermal-58');
 await page.evaluate(()=>{window.syntheticThermalCount=0;window.print=()=>window.syntheticThermalCount++;});
 const before=financial();
 await dialog.getByRole('button',{name:'Print Thermal',exact:true}).click();
 await expect.poll(()=>page.evaluate(()=>window.syntheticThermalCount)).toBe(1);
 expect(financial()).toEqual(before);
 let entered,release;
 const seen=new Promise(r=>entered=r),gate=new Promise(r=>release=r);
 await page.route('**/api/receipts/'+id,async route=>{entered();
 await gate;
 await route.fulfill({status:401,contentType:'application/json',body:JSON.stringify({message:'Session is invalid or expired.'})});});
 await dialog.getByRole('button',{name:'Print Thermal',exact:true}).click();
 await seen;release();
 await expect(page.getByRole('heading',{name:'Sign In',exact:true})).toBeVisible();
 expect(await page.evaluate(()=>window.syntheticThermalCount)).toBe(1);
 expect(await page.evaluate(()=>localStorage.getItem('token'))).toBeNull();
 expect(financial()).toEqual(before);
});
