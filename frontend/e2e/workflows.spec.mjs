import {test,expect,login,api,withDb} from './fixtures.mjs';import {waitForDashboardHydration} from './login-readiness.mjs';
const interval=n=>{const start=Date.now()+n*86400000-1000;return {checkInExpectedAt:new Date(start).toISOString(),checkOutExpectedAt:new Date(start+86400000).toISOString()};};
async function book(page,n=10,roomId=1){const r=await api(page,'/bookings',{roomId,guestName:'Synthetic Browser '+n,source:'manual',...interval(n)});expect(r.status).toBe(201);return r.body.bookingId;}
test('authentication: invalid credentials, manager login and explicit logout',async({page})=>{
 await page.goto('/');await page.getByLabel('Email Address').fill('manager@e2e.test');await page.getByLabel('Password',{exact:true}).fill('invalid-synthetic-only');await page.getByRole('button',{name:'Sign In',exact:true}).click();await expect(page.getByText('Invalid email or password.',{exact:true})).toBeVisible();
 await login(page);await page.getByRole('button',{name:/Log Out/}).click();await expect(page.getByRole('heading',{name:'Sign In',exact:true})).toBeVisible();
});
test('matron browser role restrictions and staff management API permissions',async({page})=>{
 await login(page,'matron');await expect(page.getByRole('button',{name:/Super Administrator/})).toHaveCount(0);
 expect((await api(page,'/admin/users')).status).toBe(403);expect((await api(page,'/admin/audit-logs/export')).status).toBe(403);
 await page.getByRole('button',{name:/Log Out/}).click();await expect(page.getByRole('heading',{name:'Sign In',exact:true})).toBeVisible();
});
test('Audit Logs render, employee/action filtering and CSV download',async({page})=>{
 await login(page);await page.getByRole('button',{name:/Super Administrator/}).click();await page.getByRole('button',{name:/Audit Logs/}).click();await expect(page.getByRole('heading',{name:'Staff activity — Africa/Harare'})).toBeVisible();
 await page.getByLabel('Employee ID',{exact:true}).fill('1');await page.getByLabel('Action',{exact:true}).fill('login-success');await page.getByRole('button',{name:'Apply filters'}).click();await expect(page.locator('tbody').getByText('login-success').first()).toBeVisible();
 const download=page.waitForEvent('download');await page.getByRole('button',{name:'Download activity CSV'}).click();const d=await download;expect(d.suggestedFilename()).toMatch(/^ywca-activity-.*\.csv$/);const stream=await d.createReadStream();let csv='';for await(const chunk of stream)csv+=chunk;expect(csv).toContain('Africa/Harare');expect(csv).toContain('login-success');
});
test('session expiry and revocation reject stale browser sessions',async({page})=>{
 await login(page);withDb(db=>db.exec("UPDATE staff_sessions SET expires_at='2000-01-01T00:00:00Z' WHERE user_id=1"));expect((await api(page,'/dashboard')).status).toBe(401);
 await page.evaluate(()=>localStorage.clear());await login(page);withDb(db=>db.exec('DELETE FROM staff_sessions WHERE user_id=1'));expect((await api(page,'/dashboard')).status).toBe(401);
});
test('customer validation, registration, room pricing, timestamp booking and existing customer reuse',async({page})=>{
 await login(page);await page.locator('#stay-start').fill('2030-02-01T12:00');await page.locator('#stay-end').fill('2030-02-02T12:00');await expect(page.getByRole('button',{name:'Select room 102',exact:true})).toBeVisible();await page.getByRole('button',{name:'Save booking',exact:true}).click();await expect(page.locator('.alert-error')).toContainText(/available room/i);await page.getByRole('button',{name:'Select room 102',exact:true}).click();await page.getByRole('button',{name:'Save booking',exact:true}).click();await expect(page.locator('.alert-error')).toContainText(/customer/i);
 await page.getByRole('button',{name:'Register customer',exact:true}).click();await expect(page.locator('.alert-error')).toContainText(/Complete all six customer details/i);
 for(const [id,value] of Object.entries({'new-first_name':'Browser','new-surname':'Customer','new-national_id':'E2E-ID-001','new-contact_number':'0700000001','new-nok_name':'Synthetic Kin','new-nok_contact':'0700000002','new-physical-address':'Synthetic browser address'}))await page.locator('#'+id).fill(value);
 await page.getByRole('button',{name:'Register customer',exact:true}).click();await expect(page.getByText('Selected: Browser Customer',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Select room 102',exact:true}).click();await expect(page.locator('[aria-labelledby="booking-heading"]')).toContainText('Total:');
 const request=page.waitForResponse(r=>r.url().endsWith('/api/bookings')&&r.request().method()==='POST');await page.getByRole('button',{name:'Save booking',exact:true}).click();expect((await request).status()).toBe(201);
 const booking=withDb(db=>db.prepare("SELECT * FROM bookings WHERE guest_name='Browser Customer'").get());expect(booking.client_id).toBeTruthy();expect(booking.checked_in_at).toBeNull();expect(booking.check_out_expected_at).toBeTruthy();expect(booking.total_amount).toBe(80);
 const count=withDb(db=>db.prepare('SELECT count(*) n FROM clients').get().n);await page.getByRole('button',{name:'Choose another customer'}).click();await page.locator('#existing-customer').selectOption(String(booking.client_id));await expect(page.getByText('Selected: Browser Customer',{exact:true})).toBeVisible();expect(withDb(db=>db.prepare('SELECT count(*) n FROM clients').get().n)).toBe(count);
});
for(const [index,method] of ['cash','zipit','bank_transfer'].entries())test('payment browser flow: '+method+' pending, verification, receipt and inactive-barcode gate',async({page})=>{
 await login(page);const id=await book(page,0,index+1);await page.reload();await page.locator('#payment-booking').selectOption(String(id));await page.locator('#payment-method').selectOption(method);await page.locator('#payment-amount').fill(String([50,80,75][index]));
 if(method!=='cash'){
  await page.getByRole('button',{name:'Record Payment Transaction'}).click();await expect(page.locator('.alert-error')).toContainText(/reference/i);await page.locator('#payment-ref').fill('E2E-'+method);
 }
 const pending=page.waitForResponse(r=>r.url().endsWith('/api/payments')&&r.request().method()==='POST');await page.getByRole('button',{name:'Record Payment Transaction'}).click();const response=await pending;expect(response.status()).toBe(201);const payment=await response.json();
 expect(withDb(db=>db.prepare('SELECT status FROM payments WHERE id=?').get(payment.paymentId)).status).toBe('pending');await expect(page.locator('.receipt-print-overlay')).toContainText('PENDING VERIFICATION');await expect(page.locator('.receipt-print-overlay')).toContainText('Not an official receipt');await page.getByRole('button',{name:'Close',exact:true}).click();
 expect((await api(page,'/bookings/'+id+'/check-in',{})).status).toBe(402);
 await page.getByRole('button',{name:'Verify',exact:true}).click();await expect.poll(()=>withDb(db=>db.prepare('SELECT status FROM payments WHERE id=?').get(payment.paymentId)).status).toBe('verified');
 expect((await api(page,'/receipts/'+payment.paymentId)).status).toBe(200);await page.getByRole('button',{name:'Print Receipt',exact:true}).click();await expect(page.locator('.receipt-print-overlay')).toContainText('Official Receipt No:');await page.getByRole('button',{name:'Close',exact:true}).click();
 const gated=await api(page,'/bookings/'+id+'/check-in',{});expect(gated.status).toBe(503);expect(gated.body.message).toMatch(/barcode|key|activation/i);
 await page.getByRole('button',{name:'Check in selected booking'}).click();await expect(page.getByRole('dialog')).toBeVisible();await page.locator('#room-key-scan').fill('1'.repeat(40));await page.locator('#room-key-scan').press('Enter');await expect(page.getByRole('dialog')).toContainText(/activation|not.*active|not.*available/i);
});
test('interval boundaries, concurrent overlap protection, invalid API payloads and payment idempotency',async({page})=>{
 await login(page);const range=interval(60),payload={roomId:3,guestName:'Concurrent Synthetic',source:'manual',...range};
 const both=await Promise.all([api(page,'/bookings',payload),api(page,'/bookings',payload)]);expect(both.map(r=>r.status).sort()).toEqual([201,409]);const id=both.find(r=>r.status===201).body.bookingId;
 expect((await api(page,'/bookings',{...payload,checkInExpectedAt:range.checkOutExpectedAt,checkOutExpectedAt:new Date(Date.parse(range.checkOutExpectedAt)+86400000).toISOString()})).status).toBe(201);
 expect((await api(page,'/bookings',{roomId:-1})).status).toBe(400);expect((await api(page,'/payments',{bookingId:-1,amount:0,method:'cash'})).status).toBe(400);
 expect((await api(page,'/payments',{bookingId:id,amount:10,method:'zipit'})).status).toBe(400);
 const payment={bookingId:id,amount:10,method:'cash',idempotencyKey:'e2e-repeat-one'};const a=await api(page,'/payments',payment),b=await api(page,'/payments',payment);expect(a.status).toBe(201);expect(b.status).toBe(201);expect(b.body.paymentId).toBe(a.body.paymentId);expect(withDb(db=>db.prepare('SELECT count(*) n FROM payments WHERE idempotency_key=?').get('e2e-repeat-one')).n).toBe(1);
 const unauthorized=await page.evaluate(async()=>{const r=await fetch('/api/dashboard');return r.status;});expect(unauthorized).toBe(401);
});
test('pre-barcode eligible legacy checkout and housekeeping readiness in browser',async({page})=>{
 await login(page);await page.getByText('Current stays and room readiness',{exact:true}).click();await page.getByRole('button',{name:'Check out',exact:true}).click();await expect(page.getByRole('dialog')).toBeVisible();
 await page.getByRole('button',{name:/Confirm.*checkout|Confirm.*check.out|Complete.*checkout/i}).click();await expect.poll(()=>withDb(db=>db.prepare('SELECT status FROM bookings WHERE id=20').get()).status).toBe('checked-out');
 expect(withDb(db=>db.prepare('SELECT status,is_clean FROM rooms WHERE id=4').get())).toEqual({status:'cleaning',is_clean:0});expect((await api(page,'/bookings/20/check-out',{})).status).toBe(400);
 await page.getByRole('button',{name:'Mark cleaned',exact:true}).click();await expect.poll(()=>withDb(db=>db.prepare('SELECT is_clean FROM rooms WHERE id=4').get()).is_clean).toBe(1);
});
test('End of Shift browser totals, batch reservation duplicates, authorization and disabled journal export',async({page})=>{
 await login(page);await page.getByRole('button',{name:/End of Shift/,exact:false}).click();await page.getByRole('button',{name:'Start Shift',exact:true}).click();await expect(page.getByRole('button',{name:'End Active Shift'})).toBeEnabled();
 const index=await api(page,'/end-of-shift');const shift=index.body.shifts.find(s=>!s.ended_at);expect(shift.staff_user_id).toBe(1);
 const id=await book(page,80,1);const pay=await api(page,'/payments',{bookingId:id,amount:12.34,method:'cash'});expect((await api(page,'/payments/'+pay.body.paymentId+'/verify',{status:'verified'})).status).toBe(200);
 await page.getByRole('button',{name:'Refresh',exact:true}).click();await expect(page.locator('.shift-totals')).toContainText('12.34');await page.getByRole('button',{name:'End Active Shift'}).click();
 await expect(page.getByRole('button',{name:'Prepare Batch',exact:true})).toHaveCount(0);
 const batch=await api(page,'/end-of-shift/batches',{shiftId:shift.id,product:'sage50'});expect(batch.status).toBe(200);
 const duplicate=await api(page,'/end-of-shift/batches',{shiftId:shift.id,product:'sage200'});expect(duplicate.status).toBe(409);
 const batches=(await api(page,'/end-of-shift')).body.batches;expect((await api(page,'/end-of-shift/batches/'+batches[0].id+'/authorize',{})).status).toBe(200);expect((await api(page,'/end-of-shift/batches/'+batches[0].id+'/submit',{})).status).toBe(503);
 expect((await api(page,'/end-of-shift/journals/'+shift.id+'/download')).status).toBe(503);
 await expect(page.getByRole('button',{name:'Download Companies CSV'}).first()).toBeVisible();
});





test('manager creates staff; matron verifies payments but cannot create staff or void payments',async({page})=>{
 await login(page);await page.getByRole('button',{name:/Super Administrator/}).click();await page.getByRole('button',{name:/Staff Users/}).click();await page.getByRole('button',{name:/Add Staff User/}).click();
 await page.locator('#staffname-input').fill('Synthetic Browser Staff');await page.locator('#staffemail-input').fill('browser-staff@e2e.test');await page.locator('#staffpass-input').fill('Synthetic-Staff-4297!');await page.locator('#staffrole-select').selectOption('matron');
 await page.getByRole('button',{name:'Create Account',exact:true}).click();await expect(page.getByRole('row').filter({hasText:'browser-staff@e2e.test'})).toContainText('Active');
 await page.getByRole('button',{name:/Log Out/}).click();await expect(page.getByRole('heading',{name:'Sign In',exact:true})).toBeVisible();await login(page,'matron');expect((await api(page,'/admin/users',{name:'Forbidden Synthetic',email:'forbidden@e2e.test',password:'Synthetic-Forbidden-4297!',role:'manager'})).status).toBe(403);
 const payment=withDb(db=>db.prepare('SELECT id FROM payments ORDER BY id DESC LIMIT 1').get());expect((await api(page,'/payments/'+payment.id+'/void',{reason:'Unauthorized synthetic void'})).status).toBe(403);const bookingId=await book(page,150,1),pending=await api(page,'/payments',{bookingId,amount:50,method:'cash',reference:'MATRON-APPROVAL-UI',idempotencyKey:'matron-approval-ui'});expect(pending.status).toBe(201);await page.reload();await expect(page.getByRole('heading',{name:'1. Available rooms',exact:true})).toBeVisible();await page.getByRole('navigation').getByRole('button',{name:'Payments',exact:true}).click();const row=page.getByRole('row').filter({hasText:'MATRON-APPROVAL-UI'});await row.getByRole('button',{name:'Verify',exact:true}).click();await expect.poll(()=>withDb(db=>db.prepare('SELECT status FROM payments WHERE id=?').get(pending.body.paymentId).status)).toBe('verified');expect(withDb(db=>db.prepare('SELECT count(*) n FROM receipts WHERE payment_id=?').get(pending.body.paymentId).n)).toBe(1);
 const batch=withDb(db=>db.prepare('SELECT id FROM accounting_batches ORDER BY id DESC LIMIT 1').get()||{id:1});expect((await api(page,'/end-of-shift/batches/'+batch.id+'/authorize',{})).status).toBe(403);
});
test('security: protected origins are blocked and API data omits password hashes and signing secrets',async({page})=>{
 await login(page);const body=JSON.stringify((await api(page,'/dashboard')).body);expect(body).not.toContain('password_hash');expect(body).not.toContain('synthetic-e2e-signing-secret-only-4297');expect(body).not.toContain('Synthetic-Manager-4297!');
 const blocked=await page.evaluate(async()=>{try{await fetch('http://127.0.0.1:4000/api/health');return false;}catch{return true;}});expect(blocked).toBe(true);
});

test('date/time validation and maintenance exclude unsafe rooms',async({page})=>{
 await login(page);await page.locator('#stay-start').fill('2030-01-10T12:00');await page.locator('#stay-end').fill('2030-01-09T12:00');await expect(page.getByRole('alert')).toContainText('later check-out');await expect(page.getByRole('button',{name:'Save booking',exact:true})).toBeDisabled();
 withDb(db=>db.exec('UPDATE rooms SET is_under_maintenance=1 WHERE id=1'));
 try{
  await page.locator('#stay-end').fill('2030-01-11T12:00');await expect(page.getByRole('button',{name:'Select room 103',exact:true})).toBeVisible();await expect(page.getByRole('button',{name:'Select room 101',exact:true})).toHaveCount(0);
  expect((await api(page,'/bookings',{roomId:1,guestName:'Maintenance Synthetic',source:'manual',checkInExpectedAt:'2030-01-10T12:00:00Z',checkOutExpectedAt:'2030-01-11T12:00:00Z'})).status).toBe(409);
 }finally{withDb(db=>db.exec('UPDATE rooms SET is_under_maintenance=0 WHERE id=1'));}
});

test('booking management browser confirms amendments, blocks paid cancellation and refreshes availability', async ({page}) => {
  await login(page,'matron');
  const start='2031-06-01T10:00:00Z', end='2031-06-02T10:00:00Z';
  const makeBooking = async roomId => {
    const result=await api(page,'/bookings',{roomId,guestName:'Synthetic Manage '+roomId,source:'manual',checkInExpectedAt:start,checkOutExpectedAt:end});
    expect(result.status).toBe(201);
    return result.body.bookingId;
  };
  const id=await makeBooking(1), blocker=await makeBooking(2);
  expect((await api(page,'/payments',{bookingId:blocker,amount:10,method:'cash'})).status).toBe(201);
  await page.reload();
  await page.getByText('Manage existing bookings',{exact:true}).click();
  const selection=page.locator('#manage-booking');
  await selection.selectOption(String(id));
  let release;
  const delay=new Promise(resolve=>{release=resolve;});
  await page.route('http://127.0.0.1:5297/api/bookings/'+id+'/manage',async route=>{await delay;await route.continue();},{times:1});
  await page.getByRole('button',{name:'Edit Booking',exact:true}).click();
  try {
    await expect(page.getByText('Working on booking request…')).toBeVisible();
    await expect(selection).toBeDisabled();
  } finally { release(); }
  const editor=page.getByRole('region',{name:'Edit selected booking'});
  await editor.getByLabel('Proposed room').selectOption('2');
  await editor.getByRole('button',{name:'Review Price'}).click();
  await expect(page.getByText(/overlapping active booking/)).toBeVisible();
  await editor.getByLabel('Proposed room').selectOption('3');
  await editor.getByLabel('Proposed checkout').fill('2031-05-31T12:00');
  await editor.getByRole('button',{name:'Review Price'}).click();
  await expect(page.getByText(/after check-in/)).toBeVisible();
  await editor.getByLabel('Proposed checkout').fill('2031-06-03T12:00');
  const quoteResponse=page.waitForResponse(response=>response.url().endsWith('/api/bookings/'+id+'/amendment-quote'),{timeout:20000});
  await editor.getByRole('button',{name:'Review Price'}).click();
  expect((await quoteResponse).status()).toBe(200);
  await expect(editor.getByText(/New total:.*Change:.*Outstanding:.*Overpayment:/)).toBeVisible();
  page.once('dialog',dialog=>dialog.dismiss());
  await editor.getByRole('button',{name:'Save Amendment'}).click();
  expect(withDb(db=>db.prepare('SELECT booking_revision FROM bookings WHERE id=?').get(id)).booking_revision).toBe(0);
  page.once('dialog',dialog=>dialog.accept());
  await editor.getByRole('button',{name:'Save Amendment'}).click();
  await expect(page.getByText('Booking amended.',{exact:true})).toBeVisible();
  await selection.selectOption(String(blocker));
  await page.getByRole('button',{name:'Cancel Booking',exact:true}).click();
  const cancellation=page.getByRole('region',{name:'Cancel selected booking'});
  await expect(cancellation.getByText(/Active pending or verified payments/)).toBeVisible();
  await expect(cancellation.getByRole('button',{name:'Confirm Cancellation'})).toBeDisabled();
  await selection.selectOption(String(id));
  await page.locator('#stay-start').fill('2031-06-01T12:00');
  await page.locator('#stay-end').fill('2031-06-02T12:00');
  await expect(page.getByRole('button',{name:'Select room 103',exact:true})).toHaveCount(0);
  await page.getByRole('button',{name:'Cancel Booking',exact:true}).click();
  await cancellation.getByRole('button',{name:'Confirm Cancellation'}).click();
  await expect(page.getByText(/reason of at least 5 characters/)).toBeVisible();
  await cancellation.getByLabel('Cancellation reason').fill('Synthetic cancellation');
  page.once('dialog',dialog=>dialog.accept());
  await cancellation.getByRole('button',{name:'Confirm Cancellation'}).click();
  await expect(page.getByText(/Booking cancelled. No payment/)).toBeVisible();
  await expect(page.getByRole('button',{name:'Select room 103',exact:true})).toBeVisible();
});

test('manager room editor exposes maintenance and protects booking-derived status', async ({page}) => {
  await login(page);
  await book(page,170,2);
  await page.reload();
  await page.getByRole('button',{name:/Super Administrator/}).click();
  await page.getByRole('button',{name:/Rooms & Pricing/}).click();
  const row=page.getByRole('row').filter({hasText:'Room 102'});
  await expect(row).toContainText('check-in expected');
  await expect(row.getByRole('button',{name:'Remove',exact:true})).toHaveCount(0);
  await row.getByRole('button',{name:'Edit Room',exact:true}).click();
  await expect(page.getByText(/Booking and housekeeping actions set this status/)).toBeVisible();
  await expect(page.getByLabel('Room Number',{exact:true})).toBeDisabled();
  await expect(page.getByLabel('Under maintenance',{exact:true})).toBeDisabled();
  await expect(page.locator('#roomstatus-select')).toHaveCount(0);
});


test('Manager configures a dormitory and reception books the selected bed', async ({page}) => {
  await login(page);
  await page.getByRole('button',{name:/Super Administrator/}).click();
  await page.getByRole('button',{name:/Rooms & Pricing/}).click();
  await page.getByRole('button',{name:'Register Room',exact:true}).click();
  const form = page.getByRole('dialog');
  await form.getByLabel('Room Number').fill('Dorm-E2E');
  await form.locator('#roomtype-select').selectOption('dorm');
  await form.getByLabel('Number of beds').fill('5');
  await form.getByLabel('Nightly price per bed').fill('20');
  const created = page.waitForResponse(r => r.url().endsWith('/api/admin/rooms') && r.request().method() === 'POST');
  await form.getByRole('button',{name:'Register Room',exact:true}).click();
  expect((await created).status()).toBe(201);
  await expect(form).toHaveCount(0);
  await page.reload();
  await page.locator('#stay-start').fill('2030-02-01T12:00');
  await page.locator('#stay-end').fill('2030-02-02T12:00');
  const third = page.getByRole('button',{name:'Select room Dorm-E2E · Bed 3',exact:true});
  await expect(third).toBeVisible();
  for (const [id,value] of Object.entries({
    'new-first_name':'Dormitory','new-surname':'Browser','new-national_id':'E2E-DORM-BED',
    'new-contact_number':'0700000021','new-nok_name':'Synthetic Kin',
    'new-nok_contact':'0700000022','new-physical-address':'Synthetic bed booking address',
  })) await page.locator('#' + id).fill(value);
  await page.getByRole('button',{name:'Register customer',exact:true}).click();
  await expect(page.getByText('Selected: Dormitory Browser',{exact:true})).toBeVisible();
  await third.click();
  await expect(page.locator('[aria-labelledby="booking-heading"]')).toContainText('Bed 3');
  const saved = page.waitForResponse(r => r.url().endsWith('/api/bookings') && r.request().method() === 'POST');
  await page.getByRole('button',{name:'Save booking',exact:true}).click();
  const response = await saved;
  expect(response.status()).toBe(201);
  expect(response.request().postDataJSON().bedNumber).toBe(3);
  await expect(third).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Select room Dorm-E2E · Bed 4',exact:true})).toBeVisible();
});


test('Manager configures Students beds and Matron books an independent student bed',async({page})=>{
 await login(page);
 await page.getByRole('button',{name:/Super Administrator/}).click();
 await page.getByRole('button',{name:/Rooms & Pricing/}).click();
 await page.getByRole('button',{name:'Register Room',exact:true}).click();
 const form=page.getByRole('dialog');
 await form.getByLabel('Room Number').fill('Students-E2E');
 await form.locator('#roomtype-select').selectOption('Students');
 await expect(form.getByLabel('Number of beds')).toBeVisible();
 await form.getByLabel('Number of beds').fill('3');
 await form.getByLabel('Nightly price per bed').fill('17.25');
 const created=page.waitForResponse(r=>r.url().endsWith('/api/admin/rooms')&&r.request().method()==='POST');
 await form.getByRole('button',{name:'Register Room',exact:true}).click();
 expect((await created).status()).toBe(201);await expect(form).toHaveCount(0);
 await page.getByRole('button',{name:'Log Out',exact:true}).click();
 await expect(page.getByRole('heading',{name:'Sign In',exact:true})).toBeVisible();
 await login(page,'matron');
 await page.locator('#stay-start').fill('2030-07-10T12:00');
 await page.locator('#stay-end').fill('2030-07-11T12:00');
 const second=page.getByRole('button',{name:'Select room Students-E2E · Bed 2',exact:true});await expect(second).toBeVisible();
 for(const [id,value]of Object.entries({'new-first_name':'Student','new-surname':'Browser','new-national_id':'STUDENTS-E2E-ONLY','new-contact_number':'0700000061','new-nok_name':'Synthetic Student Kin','new-nok_contact':'0700000062','new-physical-address':'Synthetic Students address'}))await page.locator('#'+id).fill(value);
 await page.getByRole('button',{name:'Register customer',exact:true}).click();
 await expect(page.getByText('Selected: Student Browser',{exact:true})).toBeVisible();
 await second.click();await expect(page.locator('[aria-labelledby="booking-heading"]')).toContainText('Bed 2');
 const booked=page.waitForResponse(r=>r.url().endsWith('/api/bookings')&&r.request().method()==='POST');await page.getByRole('button',{name:'Save booking',exact:true}).click();
 const response=await booked;expect(response.status()).toBe(201);expect(response.request().postDataJSON().bedNumber).toBe(2);
 await expect(second).toHaveCount(0);await expect(page.getByRole('button',{name:'Select room Students-E2E · Bed 1',exact:true})).toBeVisible();await expect(page.getByRole('button',{name:'Select room Students-E2E · Bed 3',exact:true})).toBeVisible();
});

test('consolidated paid price correction and reversed-payment cancellation preserve history and refresh reception',async({page})=>{
  await login(page,'matron');const b=await api(page,'/bookings',{roomId:3,guestName:'Synthetic Consolidated Price',source:'manual',checkInExpectedAt:'2048-01-01T10:00:00Z',checkOutExpectedAt:'2048-01-02T10:00:00Z'});expect(b.status).toBe(201);const id=b.body.bookingId;
  const p=await api(page,'/payments',{bookingId:id,amount:25,method:'cash',idempotencyKey:crypto.randomUUID()});expect(p.status).toBe(201);expect((await api(page,'/payments/'+p.body.paymentId+'/verify',{status:'verified'})).status).toBe(200);
  const before=withDb(db=>({payment:db.prepare('SELECT * FROM payments WHERE id=?').get(p.body.paymentId),receipt:db.prepare('SELECT * FROM receipts WHERE payment_id=?').get(p.body.paymentId)}));
  await waitForDashboardHydration(page,()=>page.reload());await page.getByText('Manage existing bookings',{exact:true}).click();await page.locator('#manage-booking').selectOption(String(id));await page.getByRole('button',{name:'Edit Booking',exact:true}).click();
  const editor=page.getByRole('region',{name:'Edit selected booking'});await editor.getByLabel('Correct booking price',{exact:true}).check();await editor.getByLabel('Corrected booking total',{exact:true}).fill('20.00');await editor.getByRole('button',{name:'Review Price',exact:true}).click();await expect(page.getByRole('alert').filter({hasText:/correction reason/})).toBeVisible();await editor.getByLabel('Correction reason',{exact:true}).fill('Agreed accommodation price correction');await editor.getByRole('button',{name:'Review Price',exact:true}).click();await expect(editor).toContainText('New total: $20.00');await expect(editor).toContainText('Overpayment: $5.00');page.once('dialog',dialog=>dialog.accept());await editor.getByRole('button',{name:'Save Amendment',exact:true}).click();await expect(page.getByText('Booking amended.',{exact:true})).toBeVisible();
  expect(withDb(db=>db.prepare('SELECT total_amount FROM bookings WHERE id=?').get(id).total_amount)).toBe(20);expect(withDb(db=>db.prepare('SELECT * FROM payments WHERE id=?').get(p.body.paymentId))).toEqual(before.payment);expect(withDb(db=>db.prepare('SELECT * FROM receipts WHERE payment_id=?').get(p.body.paymentId))).toEqual(before.receipt);
  await page.locator('#manage-booking').selectOption(String(id));await page.getByRole('button',{name:'Cancel Booking',exact:true}).click();const cancel=page.getByRole('region',{name:'Cancel selected booking'});await expect(cancel.getByRole('button',{name:'Confirm Cancellation'})).toBeDisabled();
  await page.getByRole('button',{name:/Log.?out|Sign Out/i}).click();await expect(page.getByRole('heading',{name:'Sign In',exact:true})).toBeVisible();await login(page);expect((await api(page,'/payments/'+p.body.paymentId+'/void',{reason:'Authorized reversal before cancellation'})).status).toBe(200);await waitForDashboardHydration(page,()=>page.reload());await page.getByText('Manage existing bookings',{exact:true}).click();await page.locator('#manage-booking').selectOption(String(id));await page.getByRole('button',{name:'Cancel Booking',exact:true}).click();const approved=page.getByRole('region',{name:'Cancel selected booking'});await approved.getByLabel('Cancellation reason').fill('Guest no longer coming');page.once('dialog',dialog=>dialog.accept());await approved.getByRole('button',{name:'Confirm Cancellation'}).click();await expect(page.getByText('Booking cancelled. No payment or refund was changed.',{exact:true})).toBeVisible();
  const dashboard=await api(page,'/dashboard');expect(dashboard.body.bookings.find(x=>x.id===id).status).toBe('cancelled');expect(dashboard.body.notifications.upcomingReservations.some(x=>x.id===id)).toBe(false);expect(dashboard.body.notifications.outstandingPayments.some(x=>x.id===id)).toBe(false);expect(withDb(db=>db.prepare('SELECT count(*) n FROM receipts WHERE payment_id=?').get(p.body.paymentId).n)).toBe(1);
});

test('1.0.5 Summary attributes each payment to its recorder and filters staff without using receipt issuer',async({page})=>{
  await login(page);
  const actors=withDb(db=>db.prepare('SELECT id,name,email FROM users').all()),manager=actors.find(u=>u.email===process.env.ADMIN_EMAIL),matron=actors.find(u=>u.email===process.env.MATRON_EMAIL);
  expect(manager).toBeTruthy();expect(matron).toBeTruthy();
  const customer=await api(page,'/clients',{customer_type:'individual',first_name:'Synthetic',surname:'TransactionRecorder',national_id:'BROWSER-RECORDER-105',contact_number:'0001',nok_name:'Synthetic Kin',nok_contact:'0002',physical_address:'Synthetic address'});expect(customer.status).toBe(201);
  const booking=await api(page,'/bookings',{roomId:1,clientId:customer.body.clientId,source:'manual',checkInExpectedAt:'2060-01-01T12:00:00.000Z',checkOutExpectedAt:'2060-01-02T12:00:00.000Z'});expect(booking.status).toBe(201);
  const managerPayment=await api(page,'/payments',{bookingId:booking.body.bookingId,amount:.1,method:'cash',idempotencyKey:crypto.randomUUID()});expect(managerPayment.status).toBe(201);
  const auth=await api(page,'/auth/login',{email:process.env.MATRON_EMAIL,password:process.env.MATRON_PASSWORD});expect(auth.status).toBe(200);const matronToken=auth.body.token;
  async function asMatron(path,body){return page.evaluate(async({path,body,token})=>{const r=await fetch('/api'+path,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,body:await r.json()};},{path,body,token:matronToken});}
  try{
    const matronPayment=await asMatron('/payments',{bookingId:booking.body.bookingId,amount:.2,method:'cash',idempotencyKey:crypto.randomUUID()});expect(matronPayment.status).toBe(201);
    expect((await api(page,'/payments/'+managerPayment.body.paymentId+'/verify',{status:'verified'})).status).toBe(200);
    expect((await api(page,'/payments/'+matronPayment.body.paymentId+'/verify',{status:'verified'})).status).toBe(200);
    expect((await asMatron('/admin/summary')).status).toBe(403);
    await page.getByRole('button',{name:'Administration — Super Administrator',exact:true}).click();
    await expect(page.getByRole('heading',{name:'Administration summary',exact:true})).toBeVisible();
    await page.getByRole('button',{name:'Load Summary',exact:true}).click();
    const managerRow=page.getByRole('row').filter({has:page.getByRole('cell',{name:'#'+managerPayment.body.paymentId,exact:true})}),matronRow=page.getByRole('row').filter({has:page.getByRole('cell',{name:'#'+matronPayment.body.paymentId,exact:true})});
    await expect(managerRow.locator('td').nth(6)).toHaveText(manager.name);await expect(matronRow.locator('td').nth(6)).toHaveText(matron.name);await expect(matronRow.locator('td').nth(7)).toHaveText(manager.name);
    await page.locator('#summary-staff-filter').selectOption(String(matron.id));const loaded=page.waitForResponse(r=>r.url().includes('/api/admin/summary?')&&new URL(r.url()).searchParams.get('staffId')===String(matron.id));await page.getByRole('button',{name:'Load Summary',exact:true}).click();expect((await loaded).status()).toBe(200);
    await expect(managerRow).toHaveCount(0);await expect(matronRow.locator('td').nth(6)).toHaveText(matron.name);
    const expected=withDb(db=>db.prepare("SELECT coalesce(sum(CAST(round(p.amount*100) AS INTEGER)),0) AS cents FROM payments p WHERE p.created_by_user_id=? AND p.status='verified' AND p.voided_at IS NULL AND NOT EXISTS(SELECT 1 FROM payment_voids v WHERE v.payment_id=p.id)").get(matron.id).cents);
    await expect(page.locator('.stat-card').filter({has:page.getByText('Verified Income',{exact:true})}).locator('.stat-value')).toHaveText('$'+(expected/100).toFixed(2));
    expect(withDb(db=>db.prepare('SELECT created_by_user_id AS creator,verified_by_user_id AS verifier FROM payments WHERE id=?').get(matronPayment.body.paymentId))).toEqual({creator:matron.id,verifier:manager.id});
  }finally{expect((await asMatron('/auth/logout',{})).status).toBe(200);}
});
