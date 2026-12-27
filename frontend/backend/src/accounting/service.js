import {safeCents,decimalCents} from '../money.js';
import { sage50 } from './adapters/sage50.js';
import { sage200 } from './adapters/sage200.js';
export const adapters = { sage50, sage200 };
const cents = safeCents;
const fail = (message, status = 409) => { throw Object.assign(new Error(message), { status }); };

export function createAccountingService(db, transaction) {
  function event(batchId, userId, status, details) {
    const now = new Date().toISOString();
    db.prepare('INSERT INTO accounting_batch_events (batch_id, actor_user_id, status, details, created_at) VALUES (?,?,?,?,?)').run(batchId, userId, status, JSON.stringify(details), now);
    db.prepare('INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, details, created_at) VALUES (?,?,?,?,?,?)').run(userId, 'accounting-' + status, 'accounting-batch', batchId, JSON.stringify(details), now);
  }
  function shiftFor(id, user, allowManager = false) {
    const shift = db.prepare('SELECT s.*, u.name AS staffName FROM staff_shifts s JOIN users u ON u.id=s.staff_user_id WHERE s.id=?').get(id);
    if (!shift) fail('Shift not found.', 404);
    if (shift.staff_user_id !== user.sub && !(allowManager && user.role === 'manager')) fail('This shift belongs to another staff member.', 403);
    return shift;
  }
  function paymentsFor(shift) {
    const end = shift.ended_at || new Date().toISOString();
    return db.prepare(`SELECT p.id, p.booking_id AS bookingId, p.amount, p.method, p.reference,
      p.status, EXISTS(SELECT 1 FROM payment_voids v WHERE v.payment_id=p.id) AS reversed, p.voided_at AS voidedAt, p.paid_at AS paidAt, r.receipt_number AS receiptNumber,
      x.batch_id AS batchId, x.status AS postingStatus
      FROM payments p LEFT JOIN receipts r ON r.payment_id=p.id
      LEFT JOIN accounting_payment_postings x ON x.payment_id=p.id
      WHERE p.created_by_user_id=? AND julianday(p.paid_at)>=julianday(?) AND julianday(p.paid_at)<julianday(?) ORDER BY julianday(p.paid_at),p.id`).all(shift.staff_user_id, shift.started_at, end);
  }
  function total(payments) {
    const value = { cash: 0n, zipit: 0n, bank_transfer: 0n, other: 0n, grand: 0n };
    for (const p of payments) {
      const method = p.method === 'transfer' ? 'bank_transfer' : p.method;
      const key = ['cash','zipit','bank_transfer'].includes(method) ? method : 'other';
      const amount = p.amount_cents != null ? BigInt(p.amount_cents) : decimalCents(p.amount);
      value[key] += amount; value.grand += amount;
    }
    if(value.grand>BigInt(Number.MAX_SAFE_INTEGER)) fail('Shift total exceeds supported monetary range.');
    return Object.fromEntries(Object.entries(value).map(([key, amount]) => [key, Number(amount) / 100]));
  }
  function summary(id, user) {
    const shift = shiftFor(id, user), payments = paymentsFor(shift);
    const verified = payments.filter(p => p.status === 'verified' && !p.voidedAt && !p.reversed);
    return { shift, payments, pending: payments.filter(p => p.status === 'pending' && !p.voidedAt && !p.reversed),
      totals: total(verified.filter(p => !p.batchId)), verifiedTotals: total(verified) };
  }
  function batchFor(id, user) {
    const batch = db.prepare(`SELECT b.*, s.staff_user_id, u.name AS staffName FROM accounting_batches b
      JOIN staff_shifts s ON s.id=b.shift_id JOIN users u ON u.id=s.staff_user_id WHERE b.id=?`).get(id);
    if (!batch) fail('Batch not found.', 404);
    if (batch.staff_user_id !== user.sub && user.role !== 'manager') fail('Not authorized to view this batch.', 403);
    return batch;
  }
  function validatePayments(id) {
    const items = db.prepare(`SELECT x.*, p.status AS payment_status, p.voided_at, p.amount AS current_amount,
      p.method AS current_method, p.reference AS current_reference, EXISTS(SELECT 1 FROM payment_voids v WHERE v.payment_id=p.id) AS reversed FROM accounting_payment_postings x
      JOIN payments p ON p.id=x.payment_id WHERE x.batch_id=?`).all(id);
    if (!items.length || items.some(p => p.payment_status !== 'verified' || p.voided_at || p.reversed ||
      cents(p.current_amount) !== p.amount_cents || p.current_method !== p.method || (p.current_reference || null) !== p.payment_reference)) {
      fail('A reserved payment changed or was voided. Review this batch; it cannot be submitted.');
    }
    return items;
  }
  function prepare(id, product, user) {
    return transaction(() => reserve(id, product, user));
  }
  // Internal journal preparation shares its transaction with batch reservations.
  function reserve(id, product, user, allowManager = false) {
    if (typeof product !== 'string' || !Object.hasOwn(adapters, product)) fail('Select Sage 50 Pastel or Sage 200 Evolution.', 400);
      const shift = shiftFor(id, user, allowManager);
      if (!shift.ended_at) fail('End the shift before preparing an accounting batch.');
      const eligible = paymentsFor(shift).filter(p => p.status === 'verified' && !p.voidedAt && !p.reversed && !p.batchId);
      if (!eligible.length) fail('No verified, unreserved payments are available for this shift.');
      const now = new Date().toISOString(), amountBig = eligible.reduce((sum,p)=>sum+decimalCents(p.amount),0n);
      if(amountBig>BigInt(Number.MAX_SAFE_INTEGER)) fail('Batch total exceeds supported monetary range.');
      const amount=Number(amountBig);
      const batchId = Number(db.prepare(`INSERT INTO accounting_batches (shift_id,product,status,total_cents,created_by_user_id,created_at,updated_at)
        VALUES (?,?,'prepared',?,?,?,?)`).run(id,product,amount,user.sub,now,now).lastInsertRowid);
      const insert = db.prepare("INSERT INTO accounting_payment_postings (payment_id,batch_id,amount_cents,method,payment_reference,status) VALUES (?,?,?,?,?,'reserved')");
      for (const p of eligible) insert.run(p.id,batchId,cents(p.amount),p.method,p.reference || null);
      event(batchId,user.sub,'prepared',{ paymentIds: eligible.map(p => p.id), totalCents: amount, product });
      const batch = batchFor(batchId,user);
      return { batch, preparation: adapters[product].prepare(batch) };
  }
  function authorize(id, user) {
    if (user.role !== 'manager') fail('Manager authorization is required.', 403);
    return transaction(() => {
      const batch = batchFor(id,user);
      if (batch.status !== 'prepared') fail('Only a prepared batch can be authorized.');
      validatePayments(id);
      const now = new Date().toISOString();
      db.prepare("UPDATE accounting_batches SET status='authorized', authorized_by_user_id=?, authorized_at=?, updated_at=? WHERE id=?").run(user.sub,now,now,id);
      event(id,user.sub,'authorized',{});
      return batchFor(id,user);
    });
  }
  // Production routes always use disabled adapters. Tests may inject a simulated adapter.
  // A crash after 'submitting' leaves durable reservations; it never triggers an automatic retry.
  async function submit(id, user, adapterOverride) {
    if (user.role !== 'manager') fail('Manager authorization is required.', 403);
    let adapter, items;
    transaction(() => {
      const batch = batchFor(id,user);
      if (batch.status !== 'authorized') fail('Batch cannot be resent. Failed, uncertain or submitting results require accounting reconciliation.');
      adapter = adapterOverride || adapters[batch.product];
      if (!adapter.enabled) fail(adapter.requirements, 503);
      items = validatePayments(id);
      db.prepare("UPDATE accounting_batches SET status='submitting', updated_at=? WHERE id=?").run(new Date().toISOString(),id);
      db.prepare("UPDATE accounting_payment_postings SET status='submitting' WHERE batch_id=?").run(id);
      event(id,user.sub,'submitting',{});
    });
    let outcome;
    try {
      outcome = await adapter.post({ batchId: id, idempotencyKey: 'YWCA-BATCH-' + id, items });
      if (!['posted','failed','uncertain'].includes(outcome?.status) || (outcome.status === 'posted' && !outcome.reference)) outcome = { status: 'uncertain', error: 'Integration returned an incomplete result. Reconcile externally before further action.' };
    } catch {
      outcome = { status: 'uncertain', error: 'External result is unknown. Reconcile with accounting; do not resend.' };
    }
    return transaction(() => {
      db.prepare('UPDATE accounting_batches SET status=?, accounting_reference=?, error=?, updated_at=? WHERE id=?').run(outcome.status,outcome.reference || null,outcome.error || null,new Date().toISOString(),id);
      db.prepare('UPDATE accounting_payment_postings SET status=?, accounting_reference=? WHERE batch_id=?').run(outcome.status,outcome.reference || null,id);
      event(id,user.sub,outcome.status,{ reference: outcome.reference || null, error: outcome.error || null });
      return batchFor(id,user);
    });
  }
  return { summary, prepare, authorize, submit, batchFor, total, paymentsFor, validatePayments,
    reserveJournal: (id,user) => reserve(id,'sage50',user,true), event };
}
