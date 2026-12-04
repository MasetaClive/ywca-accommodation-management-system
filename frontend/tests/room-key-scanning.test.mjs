import { test } from 'node:test';
import assert from 'node:assert/strict';
import JsBarcode from 'jsbarcode';
import { createScanSubmission, requireRoomKeyScanning, requireRoomKeyCheckout, trapDialogFocus } from '../src/roomKeyScan.js';

test('checkout follows positive server legacy evidence without requiring barcode activation',async()=>{
  const calls=[];
  await requireRoomKeyCheckout(async path=>{calls.push(path);return {legacyCheckoutAllowed:true,preBarcodeCheckoutAllowed:true};},20);
  assert.deepEqual(calls,['/bookings/20/checkout-requirements']);
});
test('unknown or barcode-required checkout never bypasses disabled scanning',async()=>{
  await assert.rejects(requireRoomKeyCheckout(async()=>({}),20),/approved backend activation/);
  await assert.rejects(requireRoomKeyCheckout(async()=>{throw new Error('Ambiguous eligibility');},20),/Ambiguous/);
});

test('an old or unactivated backend cannot receive a scan operation', async () => {
  let operations = 0;
  for (const request of [async () => { throw Object.assign(new Error('Not found'), { status: 404 }); }, async () => ({ enabled: false })]) {
    const submit = createScanSubmission(async () => { await requireRoomKeyScanning(request); operations++; });
    await assert.rejects(submit('barcode'), /approved backend activation/);
  }
  assert.equal(operations, 0);
  await requireRoomKeyScanning(async () => ({ enabled: true }));
});

test('Tab and Shift+Tab stay inside scan and print dialogs', () => {
  let focused, prevented = 0;
  const first = { focus: () => { focused = 'first'; } }, last = { focus: () => { focused = 'last'; } };
  const event = { key: 'Tab', currentTarget: { querySelectorAll: () => [first, last] }, target: last, preventDefault: () => prevented++ };
  trapDialogFocus(event); assert.equal(focused, 'first');
  trapDialogFocus({ ...event, target: first, shiftKey: true }); assert.equal(focused, 'last'); assert.equal(prevented, 2);
});

test('Enter repeats and scans after success cannot submit an operation twice', async () => {
  let release, calls = 0;
  const gate = new Promise(resolve => { release = resolve; });
  const submit = createScanSubmission(async barcode => { calls++; assert.equal(barcode, '000123'); await gate; });
  const first = submit(' 000123 ');
  assert.equal(await submit('000123'), false); release();
  assert.equal(await first, true); assert.equal(await submit('000123'), false); assert.equal(calls, 1);
});
test('failed scans surface backend feedback and allow corrected key retry', async () => {
  let calls = 0;
  const submit = createScanSubmission(async barcode => { calls++; if (barcode === 'wrong') throw new Error('Wrong room key'); });
  await assert.rejects(submit('wrong'), /Wrong room key/);
  assert.equal(await submit('correct'), true); assert.equal(calls, 2);
});
test('40 numeric digits encode as dense Code 128 C with start, checksum and stop', () => {
  const barcode = '0001234567890123456789012345678901234567';
  const output = {}; JsBarcode(output, barcode, { format: 'CODE128C' });
  const data = output.encodings[0].data;
  assert.equal(data.length, 255); // Start + 20 data pairs + checksum (11 modules each), stop (13).
  assert.ok(data.startsWith('11010011100')); assert.ok(data.endsWith('1100011101011'));
  assert.match(data, /^[01]+$/);
});

test('manual scanner input requires exactly forty numeric digits without discarding leading zeroes',async()=>{
 const {validRoomKeyFormat}=await import('../src/roomKeyScan.js');
 for(const value of ['', '1'.repeat(39),'1'.repeat(41),'A'.repeat(40),123])assert.equal(validRoomKeyFormat(value),false);
 assert.equal(validRoomKeyFormat('0'.repeat(40)),true);assert.equal(validRoomKeyFormat(' '+ '0'.repeat(39)+'1'+' '),true);
});

test('a busy modal with no enabled controls retains Tab focus',()=>{
 let prevented=0;trapDialogFocus({key:'Tab',currentTarget:{querySelectorAll:()=>[]},preventDefault:()=>prevented++});assert.equal(prevented,1);
});
