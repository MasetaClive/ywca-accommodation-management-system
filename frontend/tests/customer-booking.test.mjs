import {installAsyncContext} from './helpers/async-harness.mjs'; import {createRequestScope,staleRequest} from '../src/requestScope.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { parse } from '@babel/parser';

// Execute the actual App handlers with isolated state and API responses; no database.
const source = readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8');
const ast = parse(source, { sourceType: 'module', plugins: ['jsx'] });
const handlers = [];
let apiRequestSource;
function visit(node) {
  if (!node || typeof node !== 'object') return;
  if (node.type === 'FunctionDeclaration' && node.id.name === 'apiRequest') apiRequestSource = source.slice(node.start, node.end);
  if (node.type === 'FunctionDeclaration' &&
      ['handleCreateClient', 'triggerBookingForClient', 'createBooking', 'changeInterval', 'addPayment', 'verifyPayment', 'markCheckedIn', 'registerCompany','openAcknowledgment'].includes(node.id.name)) {
    handlers.push(source.slice(node.start, node.end));
  }
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === 'object') visit(value);
  }
}
visit(ast);
assert.equal(handlers.length, 9);

function setup({ mode = 'new', clientId = '', guestName = '', failRegistration = false } = {}) {
  const requests = [];
  const context = vm.createContext({
    receiptRequests:{current:{sequence:0}},staleRequest,customerTypesEnabled:false,customerType:'individual',companyId:'',companyForm:{company_name:'Test Company',contact_number:'000',vat_number:'VAT',tin_number:'TIN',physical_address:'Test address'},
    setCompanyId(v){context.companyId=v;},setCustomerType(v){context.customerType=v;},
    bookingMode: mode,
    bookingForm: { roomId: '7', clientId, guestName, expectedNights: 1, source: 'manual' },
    newClientForm: { first_name: 'Isolated', surname: 'Customer', national_id: 'ISOLATED-ID', contact_number: '000', nok_name: 'Test Kin', nok_contact: '001' },
    clients: [],
    registeringCustomer: false, creatingBooking: false, checkingIn: false, recordingPayment: false,
    selectedRoom: { id: 7 }, availabilityLoading: false, availabilityError: '',
    availQuery: { start: '2030-01-01T14:30', end: '2030-01-02T16:00' },
    paymentForm: { bookingId: '', amount: '', method: 'cash', reference: '' },
    paymentAttempt: { current: null },
    crypto: { randomUUID: () => 'isolated-key' },
    error: '',
    setError(value) { context.error = value; },
    setInfo(value) { context.info = typeof value==='function'?value(context.info):value; },
    setRegisteringCustomer(value) { context.registeringCustomer = value; },
    setCreatingBooking(value) { context.creatingBooking = value; },
    setCheckingIn(value) { context.checkingIn = value; },
    setRecordingPayment(value) { context.recordingPayment = value; },
    setAvailabilityRevision() {},
    setAvailabilityLoading(value) { context.availabilityLoading = value; },
    setAvailRooms(value) { context.availRooms = value; },
    setAvailQuery(value) { context.availQuery = value(context.availQuery); },
    setPaymentForm(value) { context.paymentForm = value(context.paymentForm); },
    setExceptionForm() {},
    setReceiptView() {},
    setReceiptPrintView(value) { context.printView = value; },
    lookupReceipt: async key => { context.receiptKey = key; },
    setBookingMode(value) { context.bookingMode = value; },
    setBookingForm(value) {
      context.bookingForm = typeof value === 'function' ? value(context.bookingForm) : value;
    },
    setNewClientForm(value) { context.newClientForm = value; },
    setShowNewClientModal() {},
    setActiveTab() {},
    loadClients: async () => {},
    loadDashboard: async () => {},
    loadConfirmation: async () => {},
    apiRequest: async (url, options) => {
      requests.push({ url, body: options?.body ? JSON.parse(options.body) : undefined });
      if (url === '/clients') {
        if (failRegistration) throw new Error('Registration failed');
        return { clientId: 42 };
      }
      if (url === '/payments') return { paymentId: 12, status:'pending' };
      if (url.endsWith('/verify')) return { receiptNumber: 'RCP-2030-000012' };
      if (url.endsWith('/acknowledgment')) return { kind: 'acknowledgment', receipt: { paymentStatus: 'pending' } };
      return { bookingId: 9 };
    },
  });
  installAsyncContext(context);vm.runInContext(handlers.join('\n'), context);
  return { context, requests };
}

test('registered customer switches mode and books with the returned ID', async () => {
  const { context, requests } = setup();
  await context.handleCreateClient();
  assert.equal(context.bookingMode, 'existing');
  assert.equal(context.bookingForm.clientId, 42);
  assert.equal(context.newClientForm.first_name, '');
  await context.createBooking();
  assert.equal(requests[1].body.clientId, 42);
  assert.equal(requests[1].body.guestName, undefined);
  assert.equal(requests.filter(r => r.url === '/clients').length, 1);
  assert.equal(context.paymentForm.bookingId, '9');
  assert.equal(requests[1].body.checkInExpectedAt, new Date(context.availQuery.start).toISOString());
  assert.equal(requests[1].body.checkOutExpectedAt, new Date(context.availQuery.end).toISOString());
});

test('existing member selection books with that member ID', async () => {
  const { context, requests } = setup();
  context.triggerBookingForClient({ id: 81, name: 'Existing Customer' });
  assert.equal(context.bookingMode, 'existing');
  context.bookingForm.roomId = '7';
  await context.createBooking();
  assert.equal(requests[0].body.clientId, 81);
  assert.equal(requests[0].body.guestName, undefined);
  assert.equal(requests.length, 1);
});

test('attached customer ID takes precedence over stale new mode', async () => {
  const { context, requests } = setup({ clientId: '42', guestName: 'Customer' });
  await context.createBooking();
  assert.equal(requests[0].body.clientId, 42);
  assert.equal(requests[0].body.guestName, undefined);
});

test('missing or invalid customers are rejected without API calls', async () => {
  for (const options of [{}, { mode: 'existing' }, { clientId: 'invalid', guestName: 'Customer' }, { clientId: -1 }]) {
    const { context, requests } = setup(options);
    await context.createBooking();
    assert.match(context.error, /Register a customer or select an existing member/);
    assert.equal(requests.length, 0);
  }
});

test('landing workflow requires a registered customer rather than name-only booking', async () => {
  const { context, requests } = setup({ guestName: ' Isolated Guest ' });
  await context.createBooking();
  assert.equal(requests.length, 0);
  const invalid = setup({ guestName: 'A' });
  await invalid.context.createBooking();
  assert.equal(invalid.requests.length, 0);
});

test('changing the interval clears old rooms and selection immediately', () => {
  const { context } = setup();
  context.changeInterval('end', '2030-01-04T10:00');
  assert.equal(context.bookingForm.roomId, '');
  assert.equal(context.availRooms.length, 0);
  assert.equal(context.availabilityLoading, true);
  assert.equal(context.availQuery.end, '2030-01-04T10:00');
});

test('registration reuses known National ID without POST', async () => {
  const { context, requests } = setup();
  context.clients = [{ id: 99, name: 'Existing Customer', nationalId: 'ISOLATED-ID' }];
  await context.handleCreateClient();
  assert.equal(context.bookingForm.clientId, 99);
  assert.equal(requests.length, 0);
});

test('payment reference is enforced and acknowledgment opens after recording', async () => {
  const { context, requests } = setup();
  context.paymentForm = { bookingId: '9', amount: '12.50', method: 'zipit', reference: '' };
  await context.addPayment();
  assert.equal(requests.length, 0);
  assert.match(context.error, /payment reference/);
  context.paymentForm.reference = 'ISOLATED-POP';
  await context.addPayment();
  assert.equal(requests[0].body.bookingId, 9);
  assert.equal(context.paymentForm.bookingId, '9');
  assert.equal(context.printView.kind, 'acknowledgment');
  assert.equal(context.printView.receipt.paymentStatus, 'pending');
});

test('verification connects official receipt and check-in targets selected booking ID', async () => {
  const { context, requests } = setup();
  context.paymentForm.bookingId = '81';
  await context.verifyPayment(12, 'verified');
  assert.equal(context.receiptKey, 'RCP-2030-000012');
  await context.markCheckedIn(81, '0123456789012345678901234567890123456789');
  assert.equal(requests[1].url, '/bookings/81/check-in');
  assert.equal(requests[1].body.barcode, '0123456789012345678901234567890123456789');
});

test('failed registration does not select a customer or allow an empty booking', async () => {
  const { context, requests } = setup({ failRegistration: true });
  await context.handleCreateClient();
  assert.equal(context.bookingForm.clientId, '');
  await context.createBooking();
  assert.equal(requests.length, 1);
  assert.match(context.error, /No customer selected or registered/);
});

test('saved payment remains successful when an outdated backend cannot load acknowledgment', async () => {
  const { context, requests } = setup();
  context.paymentForm = { bookingId: '9', amount: '12.50', method: 'cash', reference: '' };
  const originalRequest = context.apiRequest;
  context.apiRequest = async (url, options) => {
    if (url.endsWith('/acknowledgment')) throw new Error('The requested service is unavailable. The backend may need to be updated. (HTTP 404)');
    return originalRequest(url, options);
  };
  context.loadDashboard = async () => { context.error = ''; };
  await context.addPayment();
  assert.match(context.info, /Payment #12 recorded as pending/);
  assert.match(context.error, /Payment #12 was saved as pending\. Do not record it again/);
  assert.match(context.error, /HTTP 404/);
  assert.equal(context.paymentForm.amount, '');
  assert.equal(context.paymentForm.bookingId, '9');
  assert.equal(context.paymentAttempt.current, null);
  await context.addPayment();
  assert.equal(requests.filter(r => r.url === '/payments').length, 1);
});

test('payment submission failure retains the same idempotency key for unchanged retry', async () => {
  const { context, requests } = setup();
  context.paymentForm = { bookingId: '9', amount: '12.50', method: 'cash', reference: '' };
  const originalRequest = context.apiRequest;
  let first = true, failedKey;
  context.apiRequest = async (url, options) => {
    if (url === '/payments' && first) { first = false; failedKey = JSON.parse(options.body).idempotencyKey; throw new Error('Connection interrupted'); }
    return originalRequest(url, options);
  };
  await context.addPayment();
  assert.equal(context.paymentForm.amount, '12.50');
  assert.equal(context.paymentAttempt.current.key, failedKey);
  await context.addPayment();
  assert.equal(requests[0].body.idempotencyKey, failedKey);
});

test('invalid booking IDs cannot be submitted by the landing payment handler', async () => {
  for (const bookingId of ['', 'invalid', '-1', '1.5']) {
    const { context, requests } = setup();
    context.paymentForm = { bookingId, amount: '12.50', method: 'cash', reference: '' };
    await context.addPayment();
    assert.equal(requests.length, 0);
    assert.match(context.error, /Select a valid booking/);
  }
});

test('non-JSON HTTP failures show safe useful messages and status, never HTML', async () => {
  assert.ok(apiRequestSource);
  for (const status of [400, 401, 403, 404, 409, 429, 500]) {
    const context = vm.createContext({ API_BASE_URL: 'http://isolated.test/api', token: 'isolated-token',sessionRequests:{current:createRequestScope()},AbortController,staleRequest,clearSession(){},
      fetch: async () => new Response('<html>Internal stack trace</html>', { status }),
    });
    installAsyncContext(context);vm.runInContext(apiRequestSource, context);
    await assert.rejects(context.apiRequest('/payments/12/acknowledgment'), error => {
      assert.equal(error.status, status);
      assert.match(error.message, new RegExp('HTTP ' + status));
      assert.doesNotMatch(error.message, /<html>|stack trace|Request failed\./);
      if (status === 404) assert.match(error.message, /backend may need to be updated/);
      return true;
    });
  }
});

test('JSON backend errors are preserved with HTTP status', async () => {
  const context = vm.createContext({ API_BASE_URL: 'http://isolated.test/api', token: 'isolated-token',sessionRequests:{current:createRequestScope()},AbortController,staleRequest,clearSession(){},
    fetch: async () => new Response(JSON.stringify({ message: 'Booking not found.' }), { status: 404 }),
  });
  installAsyncContext(context);vm.runInContext(apiRequestSource, context);
  await assert.rejects(context.apiRequest('/payments'), /Booking not found\. \(HTTP 404\)/);
});

test('company registration selects payer without replacing the occupying guest',async()=>{const {context,requests}=setup({clientId:'7',guestName:'Existing Guest'});await context.registerCompany();assert.equal(context.companyId,'42');assert.equal(context.customerType,'company');assert.equal(context.bookingForm.clientId,'7');assert.equal(requests[0].body.customer_type,'company');});
test('company booking includes both guest and payer IDs',async()=>{const {context,requests}=setup({clientId:'7'});context.customerType='company';context.companyId='88';await context.createBooking();assert.equal(requests[0].body.clientId,7);assert.equal(requests[0].body.companyId,88);});
test('company booking missing payer fails before API request',async()=>{const {context,requests}=setup({clientId:'7'});context.customerType='company';await context.createBooking();assert.match(context.error,/paying company/);assert.equal(requests.length,0);});
test('selecting an existing company never sets it as occupying guest',()=>{const {context}=setup({clientId:'7'});context.triggerBookingForClient({id:88,name:'Test Co',customerType:'company'});assert.equal(context.bookingForm.clientId,'7');assert.equal(context.companyId,'88');});
