import {test,expect,login,api,withDb} from './fixtures.mjs';
async function manage(page){await page.getByRole('button',{name:/Super Administrator/}).click();await page.getByRole('button',{name:/Rooms & Pricing/}).click();await expect(page.getByRole('heading',{name:'Room Barcode Management'})).toBeVisible();}
async function switchTo(page,role){await page.getByRole('button',{name:/Log Out/}).click();await expect(page.getByRole('heading',{name:'Sign In',exact:true})).toBeVisible();await login(page,role);}
async function key(page,roomId){const list=(await api(page,'/admin/room-key-barcodes')).body.rooms;const current=list.find(r=>r.id===roomId);if(current.barcode)return current;const r=await api(page,'/admin/room-key-barcodes/'+roomId,{});expect(r.status).toBe(200);return r.body;}

test('manager generation, Code128C preview, audited print, stale label rejection, replacement and revocation',async({page},info)=>{
 await login(page);await manage(page);await page.locator('#key-room').selectOption('1');await page.getByRole('button',{name:'Generate and assign barcode',exact:true}).click();
 await expect(page.getByRole('img',{name:'Code 128 key barcode for room 101'})).toBeVisible();const first=withDb(db=>db.prepare('SELECT id,barcode FROM room_key_barcodes WHERE room_id=1 AND active=1').get());expect(first.barcode).toMatch(/^\d{40}$/);
 await page.evaluate(()=>{window.__printCalls=0;window.print=()=>window.__printCalls++;});
 await page.getByRole('button',{name:'Print key label',exact:true}).click();const dialog=page.getByRole('dialog',{name:'Print room key label'});await expect(dialog.locator('svg rect').first()).toBeAttached();
 await page.emulateMedia({media:'print'});await expect(dialog.locator('svg')).toBeVisible();expect(await page.locator('#root').evaluate(el=>getComputedStyle(el).display)).toBe('none');const bounds=await dialog.locator('.room-key-label').boundingBox();expect(bounds.y).toBeLessThan(20);expect(bounds.width).toBeGreaterThan(250);await page.screenshot({path:info.outputPath('code128-label-print-preview.png')});await page.emulateMedia({media:null});
 await dialog.getByRole('button',{name:'Print',exact:true}).click();await expect.poll(()=>page.evaluate(()=>window.__printCalls)).toBe(1);
 expect(withDb(db=>db.prepare("SELECT count(*) n FROM audit_logs WHERE action='room-key-print-requested' AND actor_user_id=1").get()).n).toBe(1);
 await api(page,'/admin/room-key-barcodes/1',{reason:'Synthetic stale print replacement'});
 await dialog.getByRole('button',{name:'Print',exact:true}).click();await expect(dialog.getByRole('alert')).toContainText('no longer current');expect(await page.evaluate(()=>window.__printCalls)).toBe(1);
 await dialog.getByRole('button',{name:'Close',exact:true}).click();await page.locator('#key-reason').fill('Lost physical key replacement');await page.getByRole('button',{name:'Replace key barcode',exact:true}).click();
 await expect.poll(()=>withDb(db=>db.prepare('SELECT count(*) n FROM room_key_barcodes WHERE room_id=1').get()).n).toBe(3);
 await expect(page.getByText('room-key-replaced',{exact:false}).first()).toBeVisible();
 await page.locator('#key-reason').fill('Damaged label revoked');await page.getByRole('button',{name:'Revoke key barcode',exact:true}).click();await expect(page.getByText('No active room key barcode.',{exact:true})).toBeVisible();
 expect(withDb(db=>db.prepare('SELECT count(*) n FROM room_key_barcodes WHERE room_id=1 AND active=1').get()).n).toBe(0);
 expect(withDb(db=>db.prepare('SELECT barcode FROM room_key_barcodes WHERE id=?').get(first.id)).barcode).toBe(first.barcode);
});

test('matron keyboard scanner and manual entry complete only selected paid booking; checkout preserves cleaning',async({page})=>{
 await login(page);const correct=await key(page,2),wrong=await key(page,3);
 const booked=await api(page,'/bookings',{roomId:2,guestName:'Barcode Browser Stay',source:'manual',expectedNights:1});expect(booked.status).toBe(201);const id=booked.body.bookingId;
 const payment=(await api(page,'/payments',{bookingId:id,amount:80,method:'cash'})).body.paymentId;
 expect((await api(page,`/bookings/${id}/check-in`,{barcode:correct.barcode})).status).toBe(402);
 expect((await api(page,`/payments/${payment}/verify`,{status:'verified'})).status).toBe(200);
 await switchTo(page,'matron');expect((await api(page,'/admin/room-key-barcodes')).status).toBe(403);expect((await api(page,'/admin/room-key-barcodes/2/print',{keyId:correct.keyId})).status).toBe(403);
 await page.locator('#payment-booking').selectOption(String(id));await page.getByRole('button',{name:'Check in selected booking',exact:true}).click();const dialog=page.getByRole('dialog');const scan=page.locator('#room-key-scan');
 await expect(scan).toBeFocused();await expect(dialog).toContainText('Room 102');await expect(dialog).toContainText('Barcode Browser Stay');
 await scan.fill('123');await scan.press('Enter');await expect(dialog.getByRole('alert')).toContainText('exactly 40 digits');
 await scan.fill(correct.barcode+'0');await scan.press('Enter');await expect(dialog.getByRole('alert')).toContainText('exactly 40 digits');
 await scan.fill(wrong.barcode);await scan.press('Enter');await expect(dialog.getByRole('alert')).toContainText('Wrong, unknown or inactive');await expect(scan).toBeFocused();
 expect(withDb(db=>db.prepare('SELECT status FROM bookings WHERE id=?').get(id)).status).toBe('expected');
 await scan.fill('');await scan.pressSequentially(correct.barcode);await scan.press('Enter');await page.keyboard.press('Enter');await expect(dialog).toHaveCount(0);
 expect(withDb(db=>db.prepare("SELECT count(*) n FROM audit_logs WHERE action='check-in' AND entity_id=? AND actor_user_id=2").get(id)).n).toBe(1);
 expect((await api(page,`/bookings/${id}/check-in`,{barcode:correct.barcode})).status).toBe(400);
 let releaseRequirements;const requirementsGate=new Promise(resolve=>{releaseRequirements=resolve;});
 await page.route('**/api/bookings/'+id+'/checkout-requirements',async route=>{await requirementsGate;await route.fallback();});
 await page.getByText('Current stays and room readiness',{exact:true}).click();await page.getByText(/BKG-.*Barcode Browser Stay.*Room 102/).locator('..').getByRole('button',{name:'Check out',exact:true}).click();
 await expect(page.getByRole('dialog')).toContainText('Room 102');try{await expect(scan).not.toBeEditable();}finally{releaseRequirements();}await expect(scan).toBeEditable();await scan.fill(wrong.barcode);await scan.press('Enter');await expect(page.getByRole('dialog').getByRole('alert')).toContainText('Wrong, unknown or inactive');
 await scan.fill(correct.barcode);
 // Wait for the actual post-checkout dashboard, not an earlier background read.
 const checkedOut=page.waitForResponse(r=>r.url().endsWith('/api/bookings/'+id+'/check-out')&&r.request().method()==='POST');
 const refreshed=page.waitForResponse(async r=>{if(!r.url().endsWith('/api/dashboard')||r.status()!==200)return false;return (await r.json()).bookings.some(b=>b.id===id&&b.status==='checked-out');});
 await dialog.getByRole('button',{name:'Confirm check-out',exact:true}).click();expect((await checkedOut).status()).toBe(200);await refreshed;await expect(page.getByRole('dialog')).toHaveCount(0);
 expect(withDb(db=>db.prepare('SELECT status,is_clean FROM rooms WHERE id=2').get())).toEqual({status:'cleaning',is_clean:0});
 expect(withDb(db=>db.prepare("SELECT count(*) n FROM audit_logs WHERE action='check-out' AND entity_id=? AND actor_user_id=2").get(id)).n).toBe(1);
 expect((await api(page,`/bookings/${id}/check-out`,{barcode:correct.barcode})).status).toBe(400);
 await page.getByText('Room 102 — awaiting cleaning',{exact:true}).locator('..').getByRole('button',{name:'Mark cleaned',exact:true}).click();await expect.poll(()=>withDb(db=>db.prepare('SELECT is_clean FROM rooms WHERE id=2').get()).is_clean).toBe(1);
});

test('revoked and unknown keys cannot operate; manager cannot forge legacy eligibility; matron cannot manage',async({page})=>{
 await login(page);const assigned=await key(page,1);await api(page,'/admin/room-key-barcodes/1/revoke',{reason:'Synthetic lost key test'});
 const active=await key(page,1);const b=(await api(page,'/bookings',{roomId:1,guestName:'Barcode Security Guest',source:'manual',expectedNights:1})).body.bookingId;
 const p=(await api(page,'/payments',{bookingId:b,amount:50,method:'cash'})).body.paymentId;await api(page,`/payments/${p}/verify`,{status:'verified'});
 for(const barcode of [assigned.barcode,'9'.repeat(40)])expect((await api(page,`/bookings/${b}/check-in`,{barcode,legacy:true})).status).toBe(409);
 expect((await api(page,`/bookings/${b}/check-in`,{legacyCheckoutAllowed:true})).status).toBe(400);
 const concurrent=await Promise.all([api(page,`/bookings/${b}/check-in`,{barcode:active.barcode}),api(page,`/bookings/${b}/check-in`,{barcode:active.barcode})]);expect(concurrent.filter(r=>r.status===200)).toHaveLength(1);
 expect((await api(page,`/bookings/${b}/check-out`,{legacyCheckoutAllowed:true})).status).toBe(400);
 await switchTo(page,'matron');for(const route of ['/admin/room-key-barcodes/1','/admin/room-key-barcodes/1/revoke','/admin/room-key-barcodes/1/print'])expect((await api(page,route,{reason:'Forbidden management',keyId:active.keyId})).status).toBe(403);
 const unsigned=await page.evaluate(async()=>{const r=await fetch('/api/admin/room-key-barcodes');return r.status;});expect(unsigned).toBe(401);
});

test('activation snapshots only existing occupied stays; legacy checkout is single-use without a barcode',async({page})=>{
 await login(page,'matron');expect(withDb(db=>db.prepare('SELECT booking_id FROM room_key_legacy_checkouts').all())).toEqual([{booking_id:20}]);
 await page.getByText('Current stays and room readiness',{exact:true}).click();await page.getByText(/BKG-E2E-LEGACY.*Synthetic Legacy.*Room 104/).locator('..').getByRole('button',{name:'Check out',exact:true}).click();
 await expect(page.getByRole('heading',{name:'Legacy guest checkout',exact:true})).toBeVisible();await expect(page.locator('#room-key-scan')).toHaveCount(0);await page.getByRole('button',{name:'Confirm check-out',exact:true}).click();await expect(page.getByRole('dialog')).toHaveCount(0);
 const legacy=withDb(db=>db.prepare('SELECT consumed_at,consumed_by_user_id FROM room_key_legacy_checkouts WHERE booking_id=20').get());expect(legacy.consumed_at).toBeTruthy();expect(legacy.consumed_by_user_id).toBe(2);
 expect((await api(page,'/bookings/20/check-out',{legacy:true})).status).toBe(400);expect(withDb(db=>db.prepare('SELECT status,is_clean FROM rooms WHERE id=4').get())).toEqual({status:'cleaning',is_clean:0});
});

test('physical USB scanner on an isolated paid booking', async ({page}, info) => {
  test.skip(process.env.YWCA_PHYSICAL_SCAN !== '1', 'Requires a person with a USB scanner');
  test.setTimeout(600_000);
  await login(page);
  let barcode = process.env.YWCA_PRINTED_TEST_BARCODE;
  const printed = barcode !== undefined;
  let artwork = null;
  if (printed) {
    expect(barcode).toMatch(/^9\d{39}$/);
    expect(withDb(db => db.prepare('SELECT count(*) n FROM room_key_barcodes WHERE barcode=?').get(barcode)).n).toBe(0);
  } else {
    await manage(page);
    await page.locator('#key-room').selectOption('2');
    await page.getByRole('button', {name:'Generate and assign barcode', exact:true}).click();
    const label = page.getByRole('img', {name:'Code 128 key barcode for room 102'});
    await expect(label.locator('rect').first()).toBeAttached();
    artwork = await label.evaluate(svg => svg.outerHTML);
    ({barcode} = await key(page, 2));
  }
  const booking = await api(page, '/bookings', {roomId:2, guestName:'USB Scanner Test', source:'manual', expectedNights:1});
  expect(booking.status).toBe(201);
  const id = booking.body.bookingId;
  const payment = await api(page, '/payments', {bookingId:id, amount:80, method:'cash'});
  expect((await api(page, `/payments/${payment.body.paymentId}/verify`, {status:'verified'})).status).toBe(200);
  await switchTo(page, 'matron');
  await page.locator('#payment-booking').selectOption(String(id));
  await page.getByRole('button', {name:'Check in selected booking', exact:true}).click();
  const scan = page.getByLabel('Room key barcode');
  await expect(scan).toBeFocused();
  const before = withDb(db => db.prepare('SELECT * FROM bookings WHERE id=?').get(id));
  await page.evaluate(({artwork, barcode}) => {
    const field = document.querySelector('#room-key-scan');
    const panel = document.createElement('div');
    panel.style.cssText = 'background:white;color:black;padding:8px;overflow:auto';
    panel.textContent = artwork ? 'TEST ONLY · Aim the scanner at this Code 128 C label' : 'TEST ONLY · Scan the printed YWCA test sheet';
    if (artwork) {
      const svg = new DOMParser().parseFromString(artwork, 'image/svg+xml').documentElement;
      svg.style.cssText += ';display:block;width:100%;height:auto';
      panel.append(svg);
    }
    field.before(panel);
    window.scanEvidence = {exactValue:false, digitCount:0, enter:false};
    field.addEventListener('input', event => {
      if (event.isTrusted) {
        window.scanEvidence.exactValue ||= field.value === barcode;
        window.scanEvidence.digitCount = field.value.length;
      }
    });
    field.addEventListener('keydown', event => {
      if (event.isTrusted && event.key === 'Enter') window.scanEvidence.enter = true;
    });
  }, {artwork, barcode});
  let checkInRequests = 0;
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().endsWith(`/api/bookings/${id}/check-in`)) checkInRequests++;
  });
  await page.bringToFront();
  if (artwork) await page.getByRole('img', {name:'Code 128 key barcode for room 102'}).screenshot({path:info.outputPath('physical-test-label.png')});
  console.log('PHYSICAL_SCAN_READY: isolated Chromium window, room 102, barcode field focused.');
  await page.waitForFunction(() => window.scanEvidence.exactValue, null, {timeout:540_000});
  // Allow an Enter suffix to arrive before classifying the physical scan.
  const suffix = await page.waitForFunction(() => window.scanEvidence.enter, null, {timeout:1800}).then(() => true, () => false);
  if (!suffix) await scan.press('Enter');
  if (printed) {
    await expect(page.getByRole('alert')).toContainText('Wrong, unknown or inactive room key');
    expect(withDb(db => db.prepare('SELECT * FROM bookings WHERE id=?').get(id))).toEqual(before);
  } else {
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(withDb(db => db.prepare('SELECT status FROM bookings WHERE id=?').get(id)).status).toBe('checked-in');
  }
  expect(checkInRequests).toBe(1);
  const result = {digits:40, exactMatch:true, automaticEnter:suffix, checkInRequests, outcome:printed?'unassigned key rejected; booking unchanged':'isolated check-in passed'};
  await info.attach('physical-scanner-result', {body:JSON.stringify(result), contentType:'application/json'});
  console.log('PHYSICAL_SCAN_RESULT '+JSON.stringify(result));
});
