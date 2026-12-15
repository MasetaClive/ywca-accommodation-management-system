import fs from 'node:fs';
import {test,expect,api,withDb,login} from '../frontend/e2e/fixtures.mjs';

const evidence=new URL('./evidence/',import.meta.url);fs.mkdirSync(evidence,{recursive:true});
const countBookings=()=>withDb(db=>db.prepare('SELECT count(*) n FROM bookings').get().n);
async function signIn(page){
 await page.goto('/');await expect(page.getByRole('heading',{name:'Sign In',exact:true})).toBeVisible();
 await page.getByLabel('Email Address',{exact:true}).fill('manager@e2e.test');
 await page.getByLabel('Password',{exact:true}).fill('Synthetic-Manager-4297!');
 await page.getByRole('button',{name:'Sign In',exact:true}).click();
 await expect(page.getByRole('heading',{name:'1. Available rooms',exact:true})).toBeVisible();
}
async function chooseRoom(page,day){
 const start=`2030-07-${String(day).padStart(2,'0')}T12:00`,end=`2030-07-${String(day+1).padStart(2,'0')}T12:00`;
 await page.locator('#stay-start').fill(start);
 const ready=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/availability'&&new URL(r.url()).searchParams.get('end')===new Date(end+'+02:00').toISOString());
 await page.locator('#stay-end').fill(end);await (await ready).finished();
 await page.getByRole('button',{name:'Select room 102',exact:true}).click();
}
async function invalidBooking(page){await page.getByRole('button',{name:'Save booking',exact:true}).click();await expect(page.locator('.alert-error')).toContainText('No customer selected or registered.');}

for(const [index,mode] of ['success','dashboard-failure','clients-failure','session-invalidated'].entries()){
 test(`Q01 error ownership: held initial hydration ${mode}`,async({page})=>{
  let release,entered;const gate=new Promise(r=>release=r),seen=new Promise(r=>entered=r);let once=true;
  const endpoint=mode==='clients-failure'?'/api/clients':'/api/dashboard';
  await page.route('**'+endpoint,async route=>{
   if(once&&route.request().method()==='GET'){once=false;const response=await route.fetch();entered();await gate;
    if(mode==='session-invalidated')await route.fulfill({status:401,contentType:'application/json',body:JSON.stringify({message:'Session is invalid or expired.'})});
    else if(mode.endsWith('failure'))await route.fulfill({status:500,contentType:'application/json',body:JSON.stringify({message:'Synthetic held read failed.'})});
    else await route.fulfill({response});
   }else await route.continue();
  });
  const before=countBookings();await signIn(page);await seen;await chooseRoom(page,1+index*3);await invalidBooking(page);
  expect(countBookings()).toBe(before);release();
  if(mode==='session-invalidated'){
   await expect(page.getByRole('heading',{name:'Sign In',exact:true})).toBeVisible();
   expect(await page.evaluate(()=>[localStorage.getItem('token'),localStorage.getItem('user')])).toEqual([null,null]);
  }else{
   await expect(page.locator('.loading-pill')).toHaveCount(0);
   await expect(page.locator('.alert-error')).toContainText('No customer selected or registered.');
   expect(countBookings()).toBe(before);
   if(mode==='success'){
    for(const[id,value]of Object.entries({'new-first_name':'Synthetic','new-surname':'OwnershipRepair','new-national_id':'Q01-OWNERSHIP-ONLY','new-contact_number':'0001','new-nok_name':'Synthetic Kin','new-nok_contact':'0002','new-physical-address':'Synthetic address'}))await page.locator('#'+id).fill(value);
    await page.getByRole('button',{name:'Register customer',exact:true}).click();
    await expect(page.getByText('Selected: Synthetic OwnershipRepair',{exact:true})).toBeVisible();
    await page.getByRole('button',{name:'Save booking',exact:true}).click();
    await expect(page.getByRole('status').filter({hasText:/Booking .* created/})).toBeVisible();
    expect(countBookings()).toBe(before+1);
    expect(withDb(db=>db.prepare("SELECT count(*) n FROM bookings b JOIN clients c ON c.id=b.client_id WHERE c.national_id='Q01-OWNERSHIP-ONLY' AND b.room_id=2").get().n)).toBe(1);
   }
  }
  expect(countBookings()).toBe(before+(mode==='success'?1:0));
  fs.writeFileSync(new URL('Q01-'+mode+'.json',evidence),JSON.stringify({syntheticOnly:true,olderReadCompleted:true,invalidBookingCreated:false,newErrorPreserved:mode!=='session-invalidated',sessionInvalidationPreserved:mode==='session-invalidated',correctedBookingSaved:mode==='success'}));
 });
}

test('Q01 error ownership: older administration failure cannot replace newer booking validation',async({page})=>{
 const hydrated=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/payment-policy');await signIn(page);await(await hydrated).finished();await expect(page.locator('.loading-pill')).toHaveCount(0);
 let release,entered;const gate=new Promise(r=>release=r),seen=new Promise(r=>entered=r);let once=true;
 await page.route('**/api/admin/room-types',async route=>{if(once&&route.request().method()==='GET'){once=false;entered();await gate;await route.fulfill({status:500,contentType:'application/json',body:JSON.stringify({message:'Synthetic older administration read failed.'})});}else await route.continue();});

 await page.getByRole('navigation').getByRole('button',{name:'Rooms',exact:true}).click();await seen;
 await page.getByRole('navigation').getByRole('button',{name:'Reception â€” Daily Reception',exact:true}).click();
 const before=countBookings();await chooseRoom(page,20);await invalidBooking(page);const older=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/admin/room-types');release();
 await(await older).finished();await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
 await expect(page.locator('.alert-error')).toContainText('No customer selected or registered.');expect(countBookings()).toBe(before);
});


for(const mode of ['newer-validation','current-error','session-invalidated']){
 test(`Q02 customer-detail ownership: held failure ${mode}`,async({page})=>{
  await login(page);
  const created=await api(page,'/clients',{customer_type:'individual',first_name:'Synthetic',surname:'DetailOwnership'+mode,national_id:'Q02-'+mode,contact_number:'0001',nok_name:'Synthetic Kin',nok_contact:'0002',physical_address:'Synthetic address',reuseExisting:true});
  expect(created.status).toBe(201);const id=created.body.clientId;
  let release,entered;const gate=new Promise(r=>release=r),seen=new Promise(r=>entered=r);let once=true;
  await page.route('**/api/clients/'+id,async route=>{if(once&&route.request().method()==='GET'){once=false;entered();await gate;await route.fulfill({status:mode==='session-invalidated'?401:500,contentType:'application/json',body:JSON.stringify({message:mode==='session-invalidated'?'Session is invalid or expired.':'Synthetic held customer detail failed.'})});}else await route.continue();});
  await page.getByRole('navigation').getByRole('button',{name:'Customers — Member Records',exact:true}).click();
  await page.getByRole('button',{name:'View Synthetic DetailOwnership'+mode,exact:true}).click();await seen;
  const before=countBookings();
  if(mode!=='current-error'){
   await page.getByRole('navigation').getByRole('button',{name:'Reception — Daily Reception',exact:true}).click();await chooseRoom(page,25);await invalidBooking(page);
  }
  const older=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/clients/'+id);release();await(await older).finished();
  if(mode==='session-invalidated'){
   await expect(page.getByRole('heading',{name:'Sign In',exact:true})).toBeVisible();expect(await page.evaluate(()=>[localStorage.getItem('token'),localStorage.getItem('user')])).toEqual([null,null]);
  }else{
   await expect(page.locator('.loading-pill')).toHaveCount(0);
   await expect(page.locator('.alert-error')).toContainText(mode==='current-error'?'Synthetic held customer detail failed.':'No customer selected or registered.');
  }
  expect(countBookings()).toBe(before);
 });
}
