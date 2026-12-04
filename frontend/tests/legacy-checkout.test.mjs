import {validRoomKeyFormat} from '../src/roomKeyScan.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from '@babel/parser';
import vm from 'node:vm';

const source = readFileSync(new URL('../src/RoomKeyScanDialog.jsx', import.meta.url), 'utf8');
const ast = parse(source, { sourceType: 'module', plugins: ['jsx'] });
let handler;
function visit(node) {
  if (!node || typeof node !== 'object') return;
  if (node.type === 'FunctionDeclaration' && node.id?.name === 'scan') handler = source.slice(node.start, node.end);
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === 'object') visit(value);
  }
}
visit(ast); assert.ok(handler);
function setup(values = {}) {
  const sent = [];
  const context = vm.createContext({ validRoomKeyFormat, barcode: '', legacy: false, rulePending: false, pending: { current: false },
    input: { current: { focus() {}, select() {} } }, setBusy() {}, setError(e) { context.error = e; },
    submit: async value => sent.push(value), ...values });
  vm.runInContext(handler, context);
  return { context, sent, submit: () => context.scan({ preventDefault() {} }) };
}
test('confirmed server legacy rule permits empty scan without inventing eligibility flags', async () => {
  const { context, sent, submit } = setup({ legacy: true });
  await submit(); assert.deepEqual(sent, ['']); assert.equal(context.error, '');
});
test('normal checkouts and check-ins still reject an empty key; pending eligibility fails closed', async () => {
  for (const values of [{ legacy: false }, { rulePending: true }]) {
    const { sent, submit } = setup(values); await submit(); assert.deepEqual(sent, []);
  }
  const { sent, submit } = setup({ barcode: '0'.repeat(40) }); await submit(); assert.deepEqual(sent, ['0'.repeat(40)]);
});
test('duplicate legacy checkout events cannot start concurrent submissions', async () => {
  let release, calls = 0;
  const gate = new Promise(resolve => { release = resolve; });
  const { submit } = setup({ legacy: true, submit: async () => { calls++; await gate; } });
  const first = submit(); await submit(); assert.equal(calls, 1); release(); await first;
});
