import {createReconciliation} from '../reconciliation.js';
import {createCustomerReports} from '../customer-reports.js';
import express from 'express';
import { accountingSchemaReady } from './schema.js';
import { adapters, createAccountingService } from './service.js';
import { requireRole } from '../auth.js';
import { createJournalService } from './journals.js';

export function accountingRouter(db, transaction) {
  const router = express.Router(), service = createAccountingService(db,transaction);
  const customerReports=createCustomerReports(db,transaction);
  const reconciliation=createReconciliation(db,transaction);
  const journals = createJournalService(db,transaction,service);
  router.use(requireRole(['manager','matron']));
  router.use((_req,res,next) => accountingSchemaReady(db) ? next() : res.status(503).json({ message: 'End of Shift requires an approved additive schema activation. The live database has not been migrated for this page.' }));
  const id = value => { const n=Number(value); if (!Number.isSafeInteger(n) || n<=0) throw Object.assign(new Error('Invalid shift or batch ID.'),{status:400}); return n; };
  const handle = action => async (req,res) => { try { res.json(await action(req)); } catch (error) { res.status(error.status || 500).json({message: error.status ? error.message : 'End-of-shift operation failed. Contact the administrator.'}); } };
  function audit(user, action, shiftId) {
    db.prepare('INSERT INTO audit_logs (actor_user_id,action,entity_type,entity_id,details,created_at) VALUES (?,?,?,?,?,?)').run(user.sub,action,'shift',shiftId,'{}',new Date().toISOString());
  }
  router.get('/',handle(req => ({
    shifts: db.prepare('SELECT * FROM staff_shifts WHERE staff_user_id=? ORDER BY id DESC').all(req.user.sub),
    adapters: Object.values(adapters).map(a => ({id:a.id,name:a.name,enabled:a.enabled,requirements:a.requirements})),
    journalEnabled: journals.ready(),
    customerReportsEnabled: customerReports.ready(),
    customerReportShifts: req.user.role==='manager' && customerReports.ready() ? db.prepare(`SELECT s.id,s.started_at,s.ended_at,u.name AS staffName,r.created_at AS prepared_at FROM staff_shifts s JOIN users u ON u.id=s.staff_user_id LEFT JOIN customer_shift_reports r ON r.shift_id=s.id WHERE s.ended_at IS NOT NULL ORDER BY s.id DESC`).all() : [],
    journals: journals.ready() ? db.prepare(`SELECT j.shift_id,j.reference,j.batch_id,j.status,j.error,j.approved_at,j.updated_at,u.name AS staffName
      FROM accounting_shift_journals j JOIN staff_shifts s ON s.id=j.shift_id JOIN users u ON u.id=s.staff_user_id
      WHERE (?='manager' OR s.staff_user_id=?) ORDER BY j.shift_id DESC`).all(req.user.role,req.user.sub) : [],
    batches: db.prepare(`SELECT b.*,u.name AS staffName FROM accounting_batches b JOIN staff_shifts s ON s.id=b.shift_id
      JOIN users u ON u.id=s.staff_user_id WHERE (?='manager' OR s.staff_user_id=?) ORDER BY b.id DESC`).all(req.user.role,req.user.sub),
  })));
  router.post('/shifts/start',handle(req => transaction(() => {
    if (db.prepare('SELECT id FROM staff_shifts WHERE staff_user_id=? AND ended_at IS NULL').get(req.user.sub)) throw Object.assign(new Error('You already have an active shift.'),{status:409});
    const shiftId=Number(db.prepare('INSERT INTO staff_shifts (staff_user_id,started_at) VALUES (?,?)').run(req.user.sub,new Date().toISOString()).lastInsertRowid);
    audit(req.user,'shift-started',shiftId);
    return {shift:service.summary(shiftId,req.user).shift};
  })));
  router.post('/shifts/:id/end',handle(req => {
    const result = transaction(() => {
    const shift=service.summary(id(req.params.id),req.user).shift;
    if (shift.ended_at) {
      if (customerReports.ready()) {customerReports.prepare(shift.id,req.user); return {shift};}
      if (!journals.ready()) throw Object.assign(new Error('Shift is already ended.'),{status:409});
      // Do not retroactively invent journals for historical shifts on a repeated request.
      journals.detail(shift.id,req.user);
      return {shift};
    }
    const end=new Date().toISOString();
    if(end<=shift.started_at) throw Object.assign(new Error('Please wait a moment before ending the shift.'),{status:409});
    db.prepare('UPDATE staff_shifts SET ended_at=? WHERE id=?').run(end,shift.id);
    audit(req.user,'shift-ended',shift.id);
    if (customerReports.ready()) customerReports.prepare(shift.id,req.user);
    if (journals.ready()) journals.queue(shift.id);
    return {shift:service.summary(shift.id,req.user).shift};
    });
    if (journals.ready()) {
      result.journal = journals.prepare(result.shift.id,req.user);
      result.journalMessage = result.journal.error || 'Journal automatically prepared. Manager approval is required for download.';
    } else result.journalMessage = 'Shift saved. Individual and company customer reports are prepared when their schema is active. Manager downloads do not post to accounting.';
    return result;
  }));
  router.get('/shifts/:id',handle(req => service.summary(id(req.params.id),req.user)));
  router.post('/batches',handle(req => service.prepare(id(req.body.shiftId),req.body.product,req.user)));
  router.get('/batches/:id',handle(req => ({batch:service.batchFor(id(req.params.id),req.user),
    payments:db.prepare('SELECT * FROM accounting_payment_postings WHERE batch_id=?').all(id(req.params.id)),
    events:db.prepare('SELECT * FROM accounting_batch_events WHERE batch_id=? ORDER BY id').all(id(req.params.id))})));
  router.post('/batches/:id/authorize',handle(req => ({batch:service.authorize(id(req.params.id),req.user)})));
  router.post('/batches/:id/submit',handle(async req => ({batch:await service.submit(id(req.params.id),req.user)})));
  router.post('/precision-corrections',requireRole(['manager']),handle(req=>reconciliation.correctPrecision(req.body,req.user)));
  router.get('/reconciliation',requireRole(['manager']),handle(req=>reconciliation.queue(req.user)));
  router.post('/reconciliation',requireRole(['manager']),handle(req=>reconciliation.approve(req.body,req.user)));
  router.get('/reconciliation/:id',requireRole(['manager']),handle(req=>reconciliation.detail(id(req.params.id),req.user)));
  router.get('/reconciliation/:id/download',requireRole(['manager']),handle(req=>reconciliation.download(id(req.params.id),req.user)));
  router.get('/customer-report-history',requireRole(['manager']),handle(req=>({history:reconciliation.history(req.user)})));
  router.get('/customer-reports/:id',requireRole(['manager']),handle(req=>customerReports.detail(id(req.params.id),req.user)));
  router.get('/customer-reports/:id/download',requireRole(['manager']),handle(req=>customerReports.download(id(req.params.id),req.query.type,req.user)));
  router.use('/journals',(_req,res,next)=>journals.ready()?next():res.status(503).json({message:'Automatic shift journals require approved additive schema activation.'}));
  router.get('/journals/:id',handle(req=>journals.detail(id(req.params.id),req.user)));
  router.post('/journals/:id/refresh',requireRole(['manager']),handle(req=>({journal:journals.prepare(id(req.params.id),req.user,true)})));
  router.post('/journals/:id/approve',requireRole(['manager']),handle(req=>journals.approve(id(req.params.id),req.user)));
  router.get('/journals/:id/download',requireRole(['manager']),handle(req=>journals.download(id(req.params.id),req.user,req.query.format || 'internal')));
  return router;
}
