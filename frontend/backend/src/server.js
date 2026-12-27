import {summaryFinancials} from './financial-summary.js';
import {verifiedCentsForBooking,monetaryAmount} from './financial-ledger.js';
import {createPastelRouter} from './pastel-export.js';
import {reportRange,financialReport,incomeReport,methodReport,outstandingReport} from './financial-reports.js';
import {validStaffPassword} from './staff-password.js';
import {decimalCents} from './money.js';
import {initializeReconciliation} from './reconciliation.js';
import {createAdmissionPolicy} from './admission-policy.js';
import {initializeCustomerTypes,customerTypesReady,registerTypedCustomer,validateBookingParties} from './customer-types.js';
import fs from "node:fs";
import path from "node:path";
import https from "node:https";
import {randomUUID} from "node:crypto";
import {lan,host,port,tls,frontendDir,backupDir,stopFile,log} from "./deployment.js";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { createToken, requireAuth, requireRole, initializeStaffAudit, staffAuditReady, saveSession, revokeSessions, endSession, expireSessions } from "./auth.js";
import { db, initializeDatabase, runInTransaction, backupDatabase, closeDatabase } from "./db.js";
import { resolveBackupDirectory } from "./backup-destination.js";
import { initializeAccountingSchema, initializeJournalSchema } from "./accounting/schema.js";
import { accountingRouter } from "./accounting/router.js";
import { initializeRoomKeySchema, roomKeySchemaReady, roomKeyRouter, validateRoomKey, legacyCheckoutEligibility } from "./room-keys.js";
import { createPreBarcodeCheckoutPolicy } from "./pre-barcode-checkout.js";

const env = {
  PORT: port,
  JWT_SECRET: process.env.JWT_SECRET || "dev-secret-change-me",
  ADMIN_EMAIL: process.env.ADMIN_EMAIL || "manager@accommo.local",
  ADMIN_PASSWORD: process.env.ADMIN_PASSWORD || "ChangeMe123!",
  MATRON_EMAIL: process.env.MATRON_EMAIL || "matron@accommo.local",
  MATRON_PASSWORD: process.env.MATRON_PASSWORD || "ChangeMe123!",
};

initializeDatabase(env);
if (process.env.ACCOMMO_ENABLE_STAFF_AUDIT_SCHEMA === "1") runInTransaction(() => initializeStaffAudit(db));
expireSessions(db,runInTransaction);
const sessionSweep = setInterval(() => {
  try { expireSessions(db,runInTransaction); } catch { console.error("Session expiry audit sweep failed."); }
}, 60000);
sessionSweep.unref();
if (process.env.ACCOMMO_ENABLE_ROOM_KEYS_SCHEMA === "1") {
  runInTransaction(() => initializeRoomKeySchema(db));
}
if (process.env.ACCOMMO_ENABLE_SHIFT_POSTING_SCHEMA === "1") {
  runInTransaction(() => initializeAccountingSchema(db));
}
if (process.env.ACCOMMO_ENABLE_SHIFT_JOURNAL_SCHEMA === "1") {
  runInTransaction(() => initializeJournalSchema(db));
}
if (process.env.ACCOMMO_ENABLE_CUSTOMER_TYPES_SCHEMA === "1") runInTransaction(() => initializeCustomerTypes(db));
if(process.env.ACCOMMO_ENABLE_CUSTOMER_RECONCILIATION_SCHEMA==='1') runInTransaction(()=>initializeReconciliation(db));
const admissionPolicy=createAdmissionPolicy();
const preBarcodeCheckout = createPreBarcodeCheckoutPolicy(db, process.env.ACCOMMO_ENABLE_ROOM_KEYS_SCHEMA === "1");


const app = express();
app.disable("x-powered-by");
if (!lan) app.use(cors({ origin: [process.env.ACCOMMO_DEV_ORIGIN || "http://localhost:5173"], credentials:false }));
app.use(helmet(tls ? {} : {strictTransportSecurity:false,contentSecurityPolicy:{directives:{upgradeInsecureRequests:null}}}));
if (lan) app.use((req,res,next)=>{
  const id=randomUUID(), start=Date.now();
  req.requestId=id;
  res.setHeader("X-Request-Id",id);
  if(req.path.startsWith("/api")) res.setHeader("Cache-Control","no-store");
  res.once("finish",()=>log("request",{id,method:req.method,status:res.statusCode,elapsedMs:Date.now()-start}));
  next();
});
app.use(express.json({ limit: "1mb" }));
app.use("/api",rateLimit({ windowMs: 60 * 1000, limit: 120, standardHeaders: true, legacyHeaders: false }));

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(6),
});

const bookingSchema = z.object({
  bedNumber: z.number().int().min(1).max(100).optional(),
  roomId: z.number().int().positive(),
  guestName: z.string().trim().min(2).max(120).optional(),
  clientId: z.number().int().positive().optional(),
  companyId: z.number().int().positive().optional(),
  source: z.enum(["manual", "online"]),
  expectedNights: z.number().int().min(1).max(365).optional(),
  checkInExpectedAt: z.iso.datetime({ offset: true }).optional(),
  checkOutExpectedAt: z.iso.datetime({ offset: true }).optional(),
});

const paymentSchema = z.object({
  bookingId: z.number().int().positive(),
  amount: z.number().positive().refine(value=>{try {decimalCents(value);return true;}catch{return false;}},{message:'Enter a positive amount with at most two decimal places within the supported range.'}),
  method: z.string().trim().min(2).max(30),
  reference: z.string().trim().max(80).optional(),
  idempotencyKey: z.string().trim().max(80).optional(),
});

const verifyPaymentSchema = z.object({
  status: z.enum(["verified", "rejected"]),
});

const exceptionSchema = z.object({
  reason: z.string().trim().min(5).max(500),
});

const policySchema = z.object({
  mode: z.enum(["full", "deposit"]),
  deposit_percent: z.number().min(1).max(100).optional(),
  deposit_fixed: z.number().min(0).optional(),
  accepted_methods: z.array(z.string().trim().min(2).max(30)).min(1).max(20).optional(),
});

const staffPassword = z.string().min(12).refine(value => validStaffPassword(value));
const createUserSchema = z.object({
  name: z.string().trim().min(2).max(100),
  email: z.string().email(),
  password: staffPassword,
  role: z.enum(["manager", "matron"]),
});

const updateUserSchema = z.object({
  name: z.string().trim().min(2).max(100),
  email: z.string().email(),
  role: z.enum(["manager", "matron"]),
});

const resetPasswordSchema = z.object({
  password: staffPassword,
});

const roomTypeSchema = z.object({
  name: z.string().trim().min(2).max(50),
  price: z.number().min(0),
});

const roomSchema = z.object({
  number: z.string().trim().min(1).max(20),
  bedType: z.string().trim().min(1),
  status: z.enum(["vacant", "occupied", "check-in expected", "cleaning"]).optional(),
  is_under_maintenance: z.number().int().min(0).max(1).optional(),
  maintenance_note: z.string().trim().max(300).optional(),
  bedCount: z.number().int().min(1).max(100).optional(),
  bedPrice: z.number().min(0).max(1000000).optional(),
});

const settingsSchema = z.record(z.string(), z.string());

const ACCEPTED_METHODS_FALLBACK = ["cash", "card", "bank_transfer", "mobile_money"];
// Legacy alias: old UI/rows used "transfer"; canonical method is "bank_transfer".
// Display preserves legacy label, new payments must use canonical value.
const LEGACY_METHOD_ALIASES = { transfer: "bank_transfer" };
function canonicalMethod(m) {
  const v = String(m || "").trim();
  return LEGACY_METHOD_ALIASES[v] || v;
}
function displayMethod(m) {
  const v = String(m || "");
  for (const [legacy, canon] of Object.entries(LEGACY_METHOD_ALIASES)) {
    if (v === canon) return `${canon} (legacy: ${legacy})`;
  }
  return v;
}
function getAcceptedMethods() {
  try {
    const row = db.prepare("SELECT value FROM settings WHERE key = 'accepted_methods'").get();
    if (!row?.value) return ACCEPTED_METHODS_FALLBACK;
    const parsed = JSON.parse(row.value);
    if (Array.isArray(parsed) && parsed.length > 0) return parsed.map(String);
    return ACCEPTED_METHODS_FALLBACK;
  } catch { return ACCEPTED_METHODS_FALLBACK; }
}
function getPaymentPolicy() {
  const get = (k, fb) => { try { const r = db.prepare("SELECT value FROM settings WHERE key = ?").get(k); return r ? r.value : fb; } catch { return fb; } };
  return {
    mode: get("payment_policy_mode", "full"), // full | deposit
    deposit_percent: Number(get("payment_deposit_percent", "50")),
    deposit_fixed: Number(get("payment_deposit_fixed", "0")),
  };
}
function roundedMoney(value,multiplier=1,divisor=1) {
  const rational=x=>{const m=String(x).match(/^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i);if(!m)throw Object.assign(new Error('Invalid pricing amount.'),{status:409});const scale=(m[2]||'').length-Number(m[3]||0);if(Math.abs(scale)>100)throw Object.assign(new Error('Pricing amount is outside supported precision.'),{status:409});return scale>=0?[BigInt(m[1]+(m[2]||'')),10n**BigInt(scale)]:[BigInt(m[1]+(m[2]||''))*10n**BigInt(-scale),1n];};
  const [n,d]=rational(value),[mn,md]=rational(multiplier),den=d*md*BigInt(divisor),num=n*mn*100n;return monetaryAmount((num+den/2n)/den);
}
function bookingTotals(roomPrice,nights){return roundedMoney(roomPrice,nights);}
function requiredFor(policy,total){
  if(policy.mode==='deposit'){if(policy.deposit_fixed>0)return Math.min(total,roundedMoney(policy.deposit_fixed));return roundedMoney(total,Math.min(100,Math.max(1,policy.deposit_percent||50)),100);}
  return total;
}
function verifiedPaid(bookingId) { return monetaryAmount(verifiedCentsForBooking(db,bookingId)); }
function clientDisplayName(c) {
  if (!c) return "";
  if (c.first_name || c.surname) return `${c.first_name || ""} ${c.surname || ""}`.trim();
  return c.name || "";
}
function normalizeClientInput(d) {
  const first = (d.first_name || "").trim();
  const sur = (d.surname || "").trim();
  const name = (d.name || "").trim() || `${first} ${sur}`.trim();
  return {
    name,
    first_name: first || null,
    surname: sur || null,
    national_id: (d.national_id || "").trim() || null,
    contact_number: (d.contact_number || d.phone || "").trim() || null,
    nok_name: (d.nok_name || "").trim() || null,
    nok_contact: (d.nok_contact || "").trim() || null,
    email: (d.email || "").trim() || null,
    phone: (d.phone || d.contact_number || "").trim() || null,
    notes: (d.notes || "").trim() || null,
  };
}
function snapshotReceiptBooking(receiptId,bookingId) {
  const booking=db.prepare(`SELECT b.booking_number AS bookingNumber,b.guest_name AS guestName,b.expected_nights AS nights,b.total_amount AS total,b.required_amount AS required,b.check_in_expected_at AS checkInExpectedAt,b.check_out_expected_at AS checkOutExpectedAt,r.number AS roomNumber,b.bed_number AS bedNumber FROM bookings b JOIN rooms r ON r.id=b.room_id WHERE b.id=?`).get(bookingId);
  if(!booking)throw Error('Receipt booking not found.');
  db.prepare('INSERT OR IGNORE INTO receipt_booking_snapshots(receipt_id,booking_snapshot,created_at) VALUES(?,?,?)').run(receiptId,JSON.stringify(booking),new Date().toISOString());
}
function ensureReceipt(paymentId, bookingId, userId) {
  const existing = db.prepare("SELECT id, receipt_number FROM receipts WHERE payment_id = ?").get(paymentId);
  if (existing) return existing;
  const now = new Date().toISOString();
  const yr = now.slice(0, 4);
  const ins = db.prepare("INSERT INTO receipts (receipt_number, payment_id, booking_id, created_at, created_by_user_id) VALUES (?, ?, ?, ?, ?)")
    .run(`TMP-${Date.now()}-${paymentId}`, paymentId, bookingId, now, userId);
  const num = `RCP-${yr}-${String(Number(ins.lastInsertRowid)).padStart(6, "0")}`;
  db.prepare("UPDATE receipts SET receipt_number = ? WHERE id = ?").run(num, Number(ins.lastInsertRowid));
  snapshotReceiptBooking(Number(ins.lastInsertRowid),bookingId);
  audit(userId,"issue-receipt","receipt",Number(ins.lastInsertRowid),{paymentId,bookingId});
  return { id: Number(ins.lastInsertRowid), receipt_number: num };
}
function stayWindow(checkInExpectedAt, nights, checkOutExpectedAt = null) {
  const start = new Date(checkInExpectedAt).getTime();
  const end = checkOutExpectedAt ? new Date(checkOutExpectedAt).getTime() : start + nights * 86400000;
  return { start, end };
}
function bookingInterval(startValue, endValue, nightsValue) {
  if (endValue && !startValue) throw Object.assign(new Error("Check-in is required with check-out."), { status: 400 });
  const start = startValue ? new Date(startValue).getTime() : Date.now();
  const nights = Number(nightsValue);
  const end = endValue ? new Date(endValue).getTime() : start + nights * 86400000;
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || end - start > 365 * 86400000 ||
      (!endValue && (!Number.isInteger(nights) || nights < 1 || nights > 365))) {
    throw Object.assign(new Error("Select a valid check-in and later check-out, no more than 365 days apart."), { status: 400 });
  }
  return { start, end, nights: Math.ceil((end - start) / 86400000),
    checkIn: new Date(start).toISOString(), checkOut: new Date(end).toISOString() };
}
function isDormitory(type) {
  return ["dormitory","dorm","students"].includes(type.trim().toLowerCase());
}
function dormitoryCapacity(room) {
  return isDormitory(room.bed_type) ? room.dormitory_bed_count : null;
}
function assertRoomReady(roomId, bedNumber = null, excludeId = null) {
  const room = db.prepare("SELECT id, bed_type, status, is_clean, is_under_maintenance, dormitory_bed_count, dormitory_bed_price FROM rooms WHERE id = ?").get(roomId);
  if (!room) throw Object.assign(new Error("Room not found."), { status: 404 });
  const capacity = dormitoryCapacity(room);
  if (bedNumber !== null && (!capacity || !Number.isInteger(bedNumber) || bedNumber < 1 || bedNumber > capacity))
    throw Object.assign(new Error("Select a valid bed in this dormitory."), {status:400});
  if (bedNumber === null && capacity && !excludeId)
    throw Object.assign(new Error("Select an individual dormitory bed."), {status:400});
  const stays = activeRoomBookings(roomId).filter(b => b.status === "checked-in" && b.id !== excludeId);
  if ((room.status === "occupied" && !stays.length) || stays.some(b => bedNumber === null || b.bedNumber === null || b.bedNumber === bedNumber))
    throw Object.assign(new Error("Room or bed is currently occupied."), {status:409});
  if (bedNumber !== null && db.prepare("SELECT 1 FROM dormitory_bed_cleaning WHERE room_id=? AND bed_number=?").get(roomId,bedNumber))
    throw Object.assign(new Error("Bed is awaiting cleaning."), {status:409});
  if (room.is_clean === 0 || room.status === "cleaning") throw Object.assign(new Error("Room is awaiting cleaning."), { status: 409 });
  if (Number(room.is_under_maintenance || 0) === 1) throw Object.assign(new Error("Room is under maintenance."), { status: 409 });
  return room;
}
function activeRoomBookings(roomId) {
  return db.prepare(`SELECT id,status,bed_number AS bedNumber FROM bookings WHERE room_id=? AND cancelled_at IS NULL
    AND status IN ('expected','checked-in') ORDER BY check_in_expected_at,id`).all(roomId);
}
function roomState(roomId) {
  const room = db.prepare("SELECT status,is_clean,current_booking_id,is_under_maintenance FROM rooms WHERE id=?").get(roomId);
  const active = activeRoomBookings(roomId);
  const stay = active.find(b => b.status === "checked-in");
  const reserved = active.find(b => b.status === "expected");
  const status = stay ? "occupied" : room.status === "occupied" ? "occupied"
    : !room.is_clean || room.status === "cleaning" ? "cleaning" : reserved ? "check-in expected" : "vacant";
  return { status, currentBookingId: stay?.id ?? (status === "check-in expected" ? reserved.id : status === "occupied" ? room.current_booking_id : null),
    isClean: Boolean(room.is_clean), maintenance: Boolean(room.is_under_maintenance), activeBookingCount: active.length };
}
function syncRoomState(roomId) {
  const state = roomState(roomId);
  db.prepare("UPDATE rooms SET status=?,current_booking_id=? WHERE id=?").run(state.status,state.currentBookingId,roomId);
  return state;
}
function bedStatuses(room) {
  const capacity = dormitoryCapacity(room);
  if (!capacity) return [];
  const bookings = activeRoomBookings(room.id);
  const cleaning = new Set(db.prepare("SELECT bed_number FROM dormitory_bed_cleaning WHERE room_id=?").all(room.id).map(row => row.bed_number));
  return Array.from({length:capacity}, (_, index) => {
    const number = index + 1;
    const matches = bookings.filter(b => b.bedNumber === null || b.bedNumber === number);
    const occupied = matches.some(b => b.status === "checked-in") || (room.status === "occupied" && !bookings.some(b => b.status === "checked-in"));
    const status = occupied ? "occupied" : !room.is_clean || cleaning.has(number) ? "cleaning"
      : matches.some(b => b.status === "expected") ? "reserved" : room.is_under_maintenance ? "maintenance" : "available";
    return {number,status};
  });
}
function overlappingBookings(roomId, startMs, endMs, excludeId = null) {
  const rows = db.prepare("SELECT id, check_in_expected_at, check_out_expected_at, expected_nights, bed_number FROM bookings WHERE room_id = ? AND cancelled_at IS NULL AND status IN ('expected','checked-in')").all(roomId);
  return rows.filter(b => {
    if (b.id === excludeId) return false;
    const w = stayWindow(b.check_in_expected_at, b.expected_nights, b.check_out_expected_at);
    return !b.check_in_expected_at || !Number.isFinite(w.start) || !Number.isFinite(w.end) || w.end <= w.start ||
      (startMs < w.end && w.start < endMs); // checkout-day reuse allowed (end == start OK)
  });
}
function hasOverlap(roomId, startMs, endMs, excludeId = null, bedNumber = null) {
  return overlappingBookings(roomId,startMs,endMs,excludeId).some(b => bedNumber === null || b.bed_number === null || b.bed_number === bedNumber);
}
function audit(userId, action, entity, entityId, details) {
  db.prepare("INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, details, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(userId, action, entity, entityId, typeof details === "string" ? details : JSON.stringify(details), new Date().toISOString());
}


const clientFields = z.object({
  reuseExisting: z.boolean().optional(),
  name: z.string().trim().min(2).max(100).optional(),
  first_name: z.string().trim().min(1).max(60).optional(),
  surname: z.string().trim().min(1).max(60).optional(),
  national_id: z.string().trim().max(40).optional(),
  contact_number: z.string().trim().max(30).optional(),
  nok_name: z.string().trim().max(100).optional(),
  nok_contact: z.string().trim().max(30).optional(),
  email: z.string().email().optional().or(z.literal("")),
  phone: z.string().trim().optional(),
  notes: z.string().trim().optional(),
  physical_address: z.string().trim().max(300).optional(),
});
const clientSchema = clientFields.refine((v) => v.name || (v.first_name && v.surname), { message: "Provide full name or first name + surname." });
const clientUpdateSchema = clientFields.omit({reuseExisting:true}).partial().refine(v=>Object.keys(v).length>0,{message:"Provide a customer field to update."});

app.get("/api/health", (_req, res) => {
  try { db.prepare("SELECT 1 FROM rooms LIMIT 1").get(); res.json({status:"ok"}); }
  catch {res.status(503).json({status:"unavailable"});}
});

app.post("/api/auth/login", (req, res) => {
  const parsed=loginSchema.safeParse(req.body);
  const {user,valid,success,token}=runInTransaction(()=>{
    const matches=parsed.success ? db.prepare("SELECT * FROM users WHERE lower(email)=lower(?) LIMIT 2").all(parsed.data.email) : [];
    const user=matches.length===1 ? matches[0] : null;
    const valid=Boolean(user && bcrypt.compareSync(parsed.data.password,user.password_hash));
    const success=valid && !user.is_disabled;
    const token=success ? createToken(user,env.JWT_SECRET) : null;
    db.prepare("INSERT INTO login_events (user_id,email,success,created_at) VALUES (?,?,?,?)")
      .run(user?.id ?? null,user?.email ?? "[unknown]",Number(success),new Date().toISOString());
    if (success) saveSession(db,user.id,token);
    return {user,valid,success,token};
  });
  if (!parsed.success) return res.status(400).json({message:"Invalid login payload."});
  if (!valid) return res.status(401).json({message:"Invalid email or password."});
  if (!success) return res.status(403).json({message:"Account is disabled."});
  res.json({token,user:{id:user.id,name:user.name,email:user.email,role:user.role}});
});

app.use("/api",requireAuth(env.JWT_SECRET,db,runInTransaction));
app.post("/api/auth/logout",(req,res)=>{
  if (!staffAuditReady(db)) return res.json({message:"Signed out locally; server session revocation requires staff audit activation."});
  runInTransaction(()=>{
    if (endSession(db,req)) audit(req.user.sub,"logout","user",req.user.sub,{});
  });
  res.json({message:"Signed out."});
});
app.put("/api/auth/password",(req,res)=>{
  if (!staffAuditReady(db)) return res.status(503).json({message:"Staff audit activation required."});
  const parsed=z.object({currentPassword:z.string(),password:staffPassword}).safeParse(req.body);
  if (!parsed.success || Buffer.byteLength(parsed.data.password)>72) return res.status(400).json({message:"Use a password of at least 12 characters and at most 72 bytes."});
  const changed=runInTransaction(()=>{
    const user=db.prepare("SELECT password_hash FROM users WHERE id=?").get(req.user.sub);
    if (!user || !bcrypt.compareSync(parsed.data.currentPassword,user.password_hash)) return false;
    if (bcrypt.compareSync(parsed.data.password,user.password_hash)) return false;
    db.prepare("UPDATE users SET password_hash=? WHERE id=?").run(bcrypt.hashSync(parsed.data.password,10),req.user.sub);
    revokeSessions(db,req.user.sub);
    audit(req.user.sub,"change-password","user",req.user.sub,{});
    return true;
  });
  if (!changed) return res.status(400).json({message:"Check the current password and choose a different new password."});
  res.json({message:"Password changed. Sign in again."});
});
app.use("/api/end-of-shift", accountingRouter(db, runInTransaction));
app.use("/api/admin/room-key-barcodes", roomKeyRouter(db, runInTransaction));
app.get("/api/room-key-scanning", requireRole(["manager", "matron"]), (_req, res) => {
  res.json({ enabled: roomKeySchemaReady(db), format: "CODE128C" });
});

function getNotifications() {
  const calendar=new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Harare',year:'numeric',month:'2-digit',day:'2-digit'});
  const businessDay=value=>{const date=new Date(value);if(!Number.isFinite(date.getTime()))return null;const p=Object.fromEntries(calendar.formatToParts(date).map(x=>[x.type,x.value]));return `${p.year}-${p.month}-${p.day}`;};
  const todayStr = businessDay(new Date());
  
  // 1. Today's Arrivals
  const todayArrivals = db.prepare(`
    SELECT b.id, b.guest_name AS guestName, b.check_in_expected_at AS checkInExpectedAt, r.number AS roomNumber
    FROM bookings b
    JOIN rooms r ON b.room_id = r.id
    WHERE b.status = 'expected' AND b.cancelled_at IS NULL 
  `).all().filter(b=>businessDay(b.checkInExpectedAt)===todayStr);

  // Expected checkout date calculation helper
  function getExpectedCheckoutDate(checkedInAt, expectedNights) {
    return businessDay(new Date(Date.parse(checkedInAt)+expectedNights*86400000));
  }

  // Get all checked-in bookings for departures and late check-outs
  const checkedInBookings = db.prepare(`
    SELECT b.id, b.guest_name AS guestName, b.checked_in_at AS checkedInAt, b.check_in_expected_at AS plannedStart, b.check_out_expected_at AS plannedEnd, b.expected_nights AS expectedNights, r.number AS roomNumber
    FROM bookings b
    JOIN rooms r ON b.room_id = r.id
    WHERE b.status = 'checked-in'
  `).all();

  // 2. Today's Departures
  const todayDepartures = checkedInBookings.filter(b => {
    const expectedCheckout = (b.plannedEnd ? businessDay(b.plannedEnd) : getExpectedCheckoutDate(b.plannedStart || b.checkedInAt, b.expectedNights));
    return expectedCheckout === todayStr;
  }).map(b => ({
    id: b.id,
    guestName: b.guestName,
    roomNumber: b.roomNumber,
    expectedCheckout: (b.plannedEnd ? businessDay(b.plannedEnd) : getExpectedCheckoutDate(b.plannedStart || b.checkedInAt, b.expectedNights))
  }));

  // 3. Late Check-outs
  const lateCheckouts = checkedInBookings.filter(b => {
    const expectedCheckout = (b.plannedEnd ? businessDay(b.plannedEnd) : getExpectedCheckoutDate(b.plannedStart || b.checkedInAt, b.expectedNights));
    return expectedCheckout && expectedCheckout < todayStr;
  }).map(b => ({
    id: b.id,
    guestName: b.guestName,
    roomNumber: b.roomNumber,
    expectedCheckout: (b.plannedEnd ? businessDay(b.plannedEnd) : getExpectedCheckoutDate(b.plannedStart || b.checkedInAt, b.expectedNights))
  }));

  // 4. Outstanding Payments (verified only, per-booking snapshot)
  const bookingsWithPayments = db.prepare(`
    SELECT b.id, b.guest_name AS guestName, b.expected_nights AS expectedNights, b.status, r.number AS roomNumber,
           rt.price AS roomPrice, b.total_amount AS totalAmount, b.required_amount AS requiredAmount,
           COALESCE((SELECT SUM(amount) FROM payments WHERE booking_id = b.id AND status = 'verified' AND voided_at IS NULL AND NOT EXISTS(SELECT 1 FROM payment_voids pv WHERE pv.payment_id=payments.id)), 0) AS paidAmount,
           (SELECT json_group_array(amount) FROM payments WHERE booking_id=b.id AND status='verified' AND voided_at IS NULL AND NOT EXISTS(SELECT 1 FROM payment_voids pv WHERE pv.payment_id=payments.id)) AS verifiedAmounts
    FROM bookings b
    JOIN rooms r ON b.room_id = r.id
    LEFT JOIN room_types rt ON r.bed_type = rt.name
    WHERE b.cancelled_at IS NULL AND b.status IN ('expected','checked-in')
  `).all();

  const outstandingPayments = bookingsWithPayments.map(b => {
    const expectedTotal = Number(b.totalAmount ?? (b.expectedNights * (b.roomPrice || 0)));
    let paidAmount=b.paidAmount, balance=expectedTotal-paidAmount;
    try {
      const totalCents=expectedTotal===0?0n:decimalCents(expectedTotal);
      const paidCents=JSON.parse(b.verifiedAmounts||'[]').reduce((sum,value)=>sum+decimalCents(value),0n);
      paidAmount=Number(paidCents)/100;balance=Number(totalCents-paidCents)/100;
    } catch { /* Preserve existing unrounded legacy values; no historical correction. */ }
    return {
      id: b.id,
      guestName: b.guestName,
      roomNumber: b.roomNumber,
      expectedTotal,
      paidAmount,
      balance
    };
  }).filter(b => b.balance > 0);

  // 5. Rooms Awaiting Cleaning
  const roomsAwaitingCleaning = db.prepare(`
    SELECT id, number, bed_type AS bedType, status
    FROM rooms
    WHERE is_clean = 0 OR status = 'cleaning'
    ORDER BY number
  `).all();

  // 6. Upcoming Reservations (starting tomorrow onwards)

  const upcomingReservations = db.prepare(`
    SELECT b.id, b.guest_name AS guestName, b.check_in_expected_at AS checkInExpectedAt, r.number AS roomNumber
    FROM bookings b
    JOIN rooms r ON b.room_id = r.id
    WHERE b.status = 'expected' AND b.cancelled_at IS NULL 
    ORDER BY b.check_in_expected_at ASC
  `).all().filter(b=>{const day=businessDay(b.checkInExpectedAt);return day && day>todayStr;});

  const totalCount = todayArrivals.length + todayDepartures.length + lateCheckouts.length + outstandingPayments.length + roomsAwaitingCleaning.length + upcomingReservations.length;

  return {
    todayArrivals,
    todayDepartures,
    lateCheckouts,
    outstandingPayments,
    roomsAwaitingCleaning,
    upcomingReservations,
    totalCount
  };
}

app.get("/api/notifications", (req, res) => {
  return res.json({ notifications: getNotifications() });
});

app.get("/api/dashboard", (req, res) => {
  const rooms = db
    .prepare(
      `SELECT r.id, r.number, r.bed_type AS bedType, r.status, r.is_clean AS isClean, r.current_booking_id AS currentBookingId,
              r.is_under_maintenance AS maintenance, r.maintenance_note AS maintenanceNote, r.dormitory_bed_count AS bedCount, r.dormitory_bed_price AS bedPrice, rt.price
      FROM rooms r
      LEFT JOIN room_types rt ON r.bed_type = rt.name
      ORDER BY r.number`
    )
    .all()
    .map(room => ({
      ...room, ...roomState(room.id),
      beds: bedStatuses({id:room.id,bed_type:room.bedType,dormitory_bed_count:room.bedCount,
        status:room.status,is_clean:room.isClean,is_under_maintenance:room.maintenance}),
    }));

  const bookings = db
    .prepare(
      `SELECT b.id, b.booking_number AS bookingNumber, b.room_id AS roomId, b.bed_number AS bedNumber, b.guest_name AS guestName, b.source,
       b.expected_nights AS expectedNights, CASE WHEN b.cancelled_at IS NOT NULL THEN 'cancelled' ELSE b.status END AS status, b.total_amount AS totalAmount, b.required_amount AS requiredAmount,
       b.check_in_expected_at AS checkInExpectedAt, b.check_out_expected_at AS checkOutExpectedAt, b.checked_in_at AS checkedInAt, b.checked_out_at AS checkedOutAt, b.created_at AS createdAt,
       COALESCE((SELECT SUM(amount) FROM payments WHERE booking_id = b.id AND status = 'verified' AND voided_at IS NULL AND NOT EXISTS(SELECT 1 FROM payment_voids pv WHERE pv.payment_id=payments.id)), 0) AS verifiedPaid,
       (SELECT COUNT(*) FROM credit_exceptions WHERE booking_id = b.id AND revoked_at IS NULL) AS hasException
      FROM bookings b ORDER BY b.id DESC`
    )
    .all()
    .map((b) => ({ ...b, hasException: Number(b.hasException) > 0 }));

  const payments = db
    .prepare(
      `SELECT id, booking_id AS bookingId, amount, method, status, reference, COALESCE(voided_at,(SELECT created_at FROM payment_voids pv WHERE pv.payment_id=payments.id LIMIT 1)) AS voidedAt, paid_at AS paidAt
      FROM payments ORDER BY id DESC`
    )
    .all();

  const roomTypes = db.prepare("SELECT id, name, price FROM room_types ORDER BY name").all();

  const settings = {};
  db.prepare("SELECT key, value FROM settings WHERE key NOT LIKE 'pastel_export_%'").all().forEach((s) => {
    settings[s.key] = s.value;
  });

  const now = new Date();
  const monthPrefix = now.toISOString().slice(0, 7);
  const monthBookings = bookings.filter((booking) => booking.createdAt.startsWith(monthPrefix));
  const monthPayments = payments.filter((payment) => payment.paidAt.startsWith(monthPrefix));
  const monthlySummary = {
    bookingsMade: monthBookings.length,
    bookedNights: monthBookings.filter(b => b.status !== "cancelled").reduce((sum, booking) => sum + Number(booking.expectedNights), 0),
    paymentsTotal: monthPayments.reduce((sum, payment) => sum + Number(payment.amount), 0),
  };

  const notifications = getNotifications();
  const clients = db.prepare("SELECT id, name FROM clients ORDER BY name").all();

  return res.json({ serverTime:new Date(admissionPolicy.now()).toISOString(), rooms, bookings, payments, monthlySummary, role: req.user.role, roomTypes, settings, notifications, clients, bookingManagementReady:true });
});

app.post("/api/bookings", requireRole(["manager", "matron"]), (req, res) => {
  const parsed = bookingSchema.safeParse(req.body);
  if (!parsed.success) {
      const details = parsed.error.issues.map((issue) => ({
        field: (issue.path || []).join(".") || "booking",
        message: issue.message,
      }));
      return res.status(400).json({ message: "Invalid booking payload.", details });
    }

  const bedNumber = parsed.data.bedNumber ?? null;
  let win;
  try { win = bookingInterval(parsed.data.checkInExpectedAt, parsed.data.checkOutExpectedAt, parsed.data.expectedNights); assertRoomReady(parsed.data.roomId, bedNumber); }
  catch (err) { return res.status(err.status || 400).json({ message: err.message }); }
  const now = new Date().toISOString();
  const checkInAt = win.checkIn;
  if (hasOverlap(parsed.data.roomId, win.start, win.end, null, bedNumber)) {
    audit(req.user.sub, "booking-blocked-overlap", "room", parsed.data.roomId, {outcome:"blocked"});
    return res.status(409).json({ message: "Room already has an overlapping active booking for these dates." });
  }

  let clientId = parsed.data.clientId;
  let guestName = parsed.data.guestName ? parsed.data.guestName.trim() : "";

  if (!clientId && !guestName) {
    return res.status(400).json({ message: "Must provide guestName or clientId." });
  }

  try {
    const bookingId = runInTransaction(() => {
      // BEGIN IMMEDIATE serializes concurrent writers; re-check readiness and overlap under the lock.
      const room = assertRoomReady(parsed.data.roomId, bedNumber);
      if (hasOverlap(parsed.data.roomId, win.start, win.end, null, bedNumber)) {
        throw Object.assign(new Error("Room already has an overlapping active booking for these dates."), { status: 409 });
      }
      validateBookingParties(db,clientId,parsed.data.companyId);
      if (clientId) {
        const client = db.prepare("SELECT id, name, first_name, surname FROM clients WHERE id = ?").get(clientId);
        if (!client) throw new Error("Selected client does not exist.");
        guestName = clientDisplayName(client) || client.name;
      } else {
        const existingClient = db.prepare("SELECT id, name FROM clients WHERE UPPER(name) = UPPER(?)").get(guestName);
        if (existingClient) {
          clientId = existingClient.id;
          guestName = existingClient.name;
        } else {
          const clientResult = db
            .prepare("INSERT INTO clients (name, created_at) VALUES (?, ?)")
            .run(guestName, now);
          clientId = Number(clientResult.lastInsertRowid);
        }
      }

      validateBookingParties(db,clientId,parsed.data.companyId);
      const bookingResult = (() => {
        const rt = db.prepare("SELECT price FROM room_types WHERE name = (SELECT bed_type FROM rooms WHERE id = ?)").get(parsed.data.roomId);
        const rate = bedNumber === null ? Number(rt?.price || 0) : room.dormitory_bed_price;
        const policy = getPaymentPolicy();
        const total = bookingTotals(rate, win.nights);
        const required = requiredFor(policy, total);
        const snapshot = JSON.stringify({ mode: policy.mode, deposit_percent: policy.deposit_percent, deposit_fixed: policy.deposit_fixed, total, required, roomPrice: rate });
        const ins = db
          .prepare(
            `INSERT INTO bookings (room_id, client_id, guest_name, source, expected_nights, status, check_in_expected_at, check_out_expected_at, created_by_user_id, created_at, total_amount, required_amount, policy_snapshot, bed_number)
             VALUES (?, ?, ?, ?, ?, 'expected', ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(parsed.data.roomId, clientId, guestName, parsed.data.source, win.nights, checkInAt, win.checkOut, req.user.sub, now, total, required, snapshot, bedNumber);
        const bid = Number(ins.lastInsertRowid);
        if (parsed.data.companyId) db.prepare("UPDATE bookings SET company_id=? WHERE id=?").run(parsed.data.companyId,bid);
        const yr = now.slice(0, 4);
        const bno = `BKG-${yr}-${String(bid).padStart(6, "0")}`;
        db.prepare("UPDATE bookings SET booking_number = ? WHERE id = ?").run(bno, bid);
        return { lastInsertRowid: bid, bookingNumber: bno };
      })();

      syncRoomState(parsed.data.roomId);

      db.prepare(
        "INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, details, created_at) VALUES (?, ?, ?, ?, ?, ?)"
      ).run(req.user.sub, "create-booking", "booking", bookingResult.lastInsertRowid, JSON.stringify({ roomId:parsed.data.roomId,bedNumber,clientId,source:parsed.data.source }), now);

      return Number(bookingResult.lastInsertRowid);
    });
    const created = db.prepare("SELECT booking_number FROM bookings WHERE id = ?").get(bookingId);
    return res.status(201).json({ bookingId, bookingNumber: created?.booking_number });
  } catch (err) {
    return res.status(err.status || 500).json({ message: err.message || "Failed to create booking." });
  }
});

const bookingRevision = z.number().int().nonnegative();
const centAmount = z.number().nonnegative().refine(value=>{try{return value===0 || Boolean(decimalCents(value));}catch{return false;}});
const amendmentSchema = z.object({
  revision: bookingRevision,
  roomId: z.number().int().positive(),
  bedNumber: z.number().int().min(1).max(100).nullable().optional(),
  checkInExpectedAt: z.iso.datetime({offset:true}),
  checkOutExpectedAt: z.iso.datetime({offset:true}),
  correctedTotal: centAmount.optional(),
  priceCorrectionReason: z.string().trim().min(5).max(500).optional(),
  useCurrentPolicy: z.boolean().optional(),
}).strict();
const amendCommitSchema = amendmentSchema.extend({ quotedTotal: centAmount });
const cancelBookingSchema = z.object({revision:bookingRevision,reason:z.string().trim().min(5).max(500)}).strict();

function managementBooking(id) {
  if (!Number.isSafeInteger(id) || id <= 0) throw Object.assign(new Error("Invalid booking."), {status:400});
  const booking = db.prepare(`SELECT id, booking_number AS bookingNumber, status, cancelled_at AS cancelledAt,
    room_id AS roomId, bed_number AS bedNumber, expected_nights AS nights, check_in_expected_at AS checkInExpectedAt,
    check_out_expected_at AS checkOutExpectedAt, total_amount AS total, required_amount AS required,
    policy_snapshot AS policySnapshot, booking_revision AS revision FROM bookings WHERE id=?`).get(id);
  if (!booking) throw Object.assign(new Error("Booking not found."), {status:404});
  if (booking.cancelledAt) booking.status = "cancelled";
  const rows=db.prepare(`SELECT p.amount,p.status,p.voided_at,
    EXISTS(SELECT 1 FROM payment_voids v WHERE v.payment_id=p.id) AS reversed FROM payments p WHERE p.booking_id=?`).all(id);
  const payment={records:rows.length,verified:monetaryAmount(verifiedCentsForBooking(db,id)),pending:0,activeRecords:0};
  let pending=0n;
  for(const p of rows)if(!p.voided_at&&!p.reversed&&['verified','pending'].includes(p.status)){payment.activeRecords++;if(p.status==='pending')pending+=decimalCents(p.amount);}
  payment.pending=monetaryAmount(pending);
  const creditException=db.prepare("SELECT id,reason FROM credit_exceptions WHERE booking_id=? AND revoked_at IS NULL").get(id) || null;
  const lifecycle=booking.status!=="expected"?"Only bookings awaiting check-in can be changed.":null;
  const exceptionRestriction=creditException?"An active credit exception exists. A Manager must revoke it with a reason before changing this booking.":null;
  const restriction=lifecycle || exceptionRestriction;
  const cancelRestriction=lifecycle || (payment.activeRecords?"Active pending or verified payments must first be rejected or voided through the authorized financial controls. No automatic refund is made.":null) || exceptionRestriction;
  return {booking,payment,creditException,restriction,cancelRestriction};
}
function validateManagementEdit(current,revision,operation='amend') {
  const restriction=operation==='cancel'?current.cancelRestriction:current.restriction;
  if(restriction)throw Object.assign(new Error(restriction),{status:409});
  if(current.booking.revision!==revision)throw Object.assign(new Error("This booking changed. Reload before trying again."),{status:409});
}
function quoteBookingAmendment(current,input) {
  if(current.booking.status!=="expected" || current.booking.revision!==input.revision)
    throw Object.assign(new Error("This booking is no longer editable or has changed. Reload before trying again."),{status:409});
  if((input.correctedTotal!==undefined || input.useCurrentPolicy)&&!input.priceCorrectionReason)
    throw Object.assign(new Error("A correction reason of at least 5 characters is required for a manual price or payment-policy correction."),{status:400});
  const win=bookingInterval(input.checkInExpectedAt,input.checkOutExpectedAt);
  const sameRoom=input.roomId===current.booking.roomId;
  const bedNumber=input.bedNumber!==undefined?input.bedNumber:(sameRoom?current.booking.bedNumber:null);
  const room=assertRoomReady(input.roomId,bedNumber,sameRoom?current.booking.id:null);
  if(hasOverlap(input.roomId,win.start,win.end,current.booking.id,bedNumber))
    throw Object.assign(new Error("Room already has an overlapping active booking for these dates."),{status:409});
  let saved,policy;
  try{saved=JSON.parse(current.booking.policySnapshot);policy=policySchema.parse(saved);}
  catch{if(!input.useCurrentPolicy)throw Object.assign(new Error("Saved pricing policy is unavailable. Explicitly select the current configured payment policy and provide a correction reason."),{status:409});}
  if(input.useCurrentPolicy)policy=policySchema.parse(getPaymentPolicy());
  const rate=bedNumber!==null?room.dormitory_bed_price:db.prepare("SELECT price FROM room_types WHERE name=?").get(room.bed_type)?.price;
  if(!Number.isFinite(rate)||rate<0)throw Object.assign(new Error("Room pricing is unavailable."),{status:409});
  const sameAllocation=sameRoom&&bedNumber===current.booking.bedNumber;
  let total=bookingTotals(rate,win.nights),pricingSource='room-catalog';
  if(sameAllocation && !input.useCurrentPolicy && input.correctedTotal===undefined){
    const oldTotal=current.booking.total===0?0n:decimalCents(current.booking.total);
    if(saved?.priceCorrection){if(!Number.isInteger(current.booking.nights)||current.booking.nights<=0)throw Object.assign(new Error('Saved corrected-rate duration is invalid. Explicitly correct the price or payment policy.'),{status:409});const n=oldTotal*BigInt(win.nights),d=BigInt(current.booking.nights);total=monetaryAmount((n+d/2n)/d);pricingSource='saved-corrected-rate';}
    else if(Number.isFinite(saved?.roomPrice)){total=bookingTotals(saved.roomPrice,win.nights);pricingSource='saved-booking-rate';}
  }
  if(input.correctedTotal!==undefined){total=input.correctedTotal;pricingSource='explicit-price-correction';}
  const required=requiredFor(policy,total),totalCents=total===0?0n:decimalCents(total),paid=verifiedCentsForBooking(db,current.booking.id);
  const previousTotal=current.booking.total===0?0n:decimalCents(current.booking.total);
  const policySnapshot={...policy,total,required,roomPrice:pricingSource==='saved-booking-rate'?saved.roomPrice:rate,pricingSource,
    ...(pricingSource==='explicit-price-correction'||pricingSource==='saved-corrected-rate'?{priceCorrection:{total,nights:win.nights,reason:input.priceCorrectionReason||saved.priceCorrection.reason}}:{}),
    ...(input.useCurrentPolicy?{policyCorrection:{source:'explicit-current-configured-policy',reason:input.priceCorrectionReason}}:{})};
  return {roomId:input.roomId,bedNumber,checkInExpectedAt:win.checkIn,checkOutExpectedAt:win.checkOut,nights:win.nights,total,required,
    policySnapshot:JSON.stringify(policySnapshot),pricingSource,difference:monetaryAmount(totalCents-previousTotal),
    outstanding:monetaryAmount(totalCents>paid?totalCents-paid:0n),overpayment:monetaryAmount(paid>totalCents?paid-totalCents:0n)};
}
function bookingManagementRoute(schema,work){
  return(req,res)=>{const input=schema?.safeParse(req.body);if(input&&!input.success)return res.status(400).json({message:"Enter valid booking dates, room, cent-precision total, or correction/cancellation reason."});
    try{return res.json(work(Number(req.params.id),input?.data,req.user.sub));}catch(err){return res.status(err.status||500).json({message:err.status?err.message:"Booking management operation failed."});}};
}
const receptionRoles=requireRole(["manager","matron"]);
app.get("/api/bookings/:id/manage",receptionRoles,bookingManagementRoute(null,id=>managementBooking(id)));
app.post("/api/bookings/:id/amendment-quote",receptionRoles,bookingManagementRoute(amendmentSchema,(id,input)=>{const current=managementBooking(id);return {...quoteBookingAmendment(current,input),restriction:current.restriction};}));
app.post("/api/bookings/:id/amend",receptionRoles,bookingManagementRoute(amendCommitSchema,(id,input,actor)=>runInTransaction(()=>{
  const current=managementBooking(id);validateManagementEdit(current,input.revision);const next=quoteBookingAmendment(current,input);
  if(input.quotedTotal!==next.total)throw Object.assign(new Error("Price changed. Review a new quote before saving."),{status:409});
  const ids=[...new Set([current.booking.roomId,next.roomId])],before=ids.map(roomId=>({roomId,...roomState(roomId)}));
  for(const receipt of db.prepare('SELECT id FROM receipts WHERE booking_id=?').all(id))snapshotReceiptBooking(receipt.id,id);
  db.prepare(`UPDATE bookings SET room_id=?,bed_number=?,check_in_expected_at=?,check_out_expected_at=?,expected_nights=?,
    total_amount=?,required_amount=?,policy_snapshot=?,booking_revision=booking_revision+1 WHERE id=?`)
    .run(next.roomId,next.bedNumber,next.checkInExpectedAt,next.checkOutExpectedAt,next.nights,next.total,next.required,next.policySnapshot,id);
  const after=ids.map(roomId=>({roomId,...syncRoomState(roomId)}));
  audit(actor,"amend-booking","booking",id,{before:current.booking,after:managementBooking(id).booking,rooms:{before,after},
    reason:input.priceCorrectionReason||null,financialDecision:"Payment and receipt records retained; authoritative verified balance recalculated.",pricingSource:next.pricingSource});
  return{message:"Booking amended."};
})));
app.post("/api/bookings/:id/cancel",receptionRoles,bookingManagementRoute(cancelBookingSchema,(id,input,actor)=>runInTransaction(()=>{
  const current=managementBooking(id);validateManagementEdit(current,input.revision,'cancel');const roomId=current.booking.roomId,before=roomState(roomId);
  db.prepare("UPDATE bookings SET cancelled_at=?,booking_revision=booking_revision+1 WHERE id=?").run(new Date().toISOString(),id);
  const after=syncRoomState(roomId);audit(actor,"cancel-booking","booking",id,{reason:input.reason,before:current.booking,after:managementBooking(id).booking,rooms:{before,after},financialDecision:"No active funds or credit exception; reversed/rejected history retained. No automatic refund."});
  return{message:"Booking cancelled. No payment or refund was changed."};
})));
app.post('/api/bookings/:id/credit-exception/revoke',requireRole(['manager']),bookingManagementRoute(cancelBookingSchema,(id,input,actor)=>runInTransaction(()=>{
  const current=managementBooking(id);if(current.booking.status!=='expected'||current.booking.revision!==input.revision)throw Object.assign(new Error('Booking changed or is not awaiting check-in.'),{status:409});
  const old=db.prepare('SELECT * FROM credit_exceptions WHERE booking_id=? AND revoked_at IS NULL').get(id);if(!old)throw Object.assign(new Error('No active credit exception exists.'),{status:409});
  db.prepare('UPDATE credit_exceptions SET revoked_at=?,revoked_by_user_id=?,revocation_reason=? WHERE id=?').run(new Date().toISOString(),actor,input.reason,old.id);
  db.prepare('UPDATE bookings SET booking_revision=booking_revision+1 WHERE id=?').run(id);
  audit(actor,'credit-exception-revoked','booking',id,{reason:input.reason,before:old,after:db.prepare('SELECT * FROM credit_exceptions WHERE id=?').get(old.id)});
  return{message:'Credit exception revoked. Original approval and revocation history retained.'};
})));

function auditBarcodeRejection(req,bookingId,roomId,direction,error) {
  const reason=error.rejectionReason || (error.status===402?'payment-requirement-not-met':error.status===404?'booking-not-found':'operation-not-eligible');
  try {
    runInTransaction(()=>{
      audit(req.user.sub,`barcode-${direction}-rejected`,'booking',Number.isSafeInteger(bookingId)?bookingId:null,{roomId:roomId??null,attemptedAction:direction,outcome:'rejected',reason});
      if(direction==='check-in' && error.status===402) audit(req.user.sub,'check-in-blocked-payment','booking',bookingId,{});
    });
    return true;
  } catch {
    // Fallback is intentionally generic: no raw key, guest, SQL error or token.
    try {log('barcode-rejection-audit-failed',{actorUserId:req.user.sub,bookingId:Number.isSafeInteger(bookingId)?bookingId:null,roomId:roomId??null,action:direction,reason});} catch {}
    return false;
  }
}
function rejectBarcodeOperation(req,res,bookingId,roomId,direction,error) {
  const recorded=auditBarcodeRejection(req,bookingId,roomId,direction,error);
  const original=error.status?error.message:`${direction==='check-in'?'Check-in':'Check-out'} failed.`;
  return res.status(error.status||500).json({message:original+(recorded?'':' Audit logging is temporarily unavailable; notify a manager.'),auditRecorded:recorded});
}

app.post("/api/bookings/:id/check-in", requireRole(["manager", "matron"]), (req, res) => {
  const bookingId = Number(req.params.id);
  const booking = db.prepare("SELECT id, room_id AS roomId, status, cancelled_at FROM bookings WHERE id = ?").get(bookingId);
  if (!booking) return rejectBarcodeOperation(req,res,bookingId,null,'check-in',{status:404,message:'Booking not found.'});
  if (booking.status !== 'expected' || booking.cancelled_at) return rejectBarcodeOperation(req,res,bookingId,booking.roomId,'check-in',{status:400,message:'Booking is not awaiting check-in.'});

  let attemptedRoomId=booking.roomId;
  try {
    runInTransaction(() => {
      const booking = db.prepare("SELECT status, cancelled_at, room_id AS roomId, bed_number AS bedNumber, total_amount AS total, required_amount AS required FROM bookings WHERE id = ?").get(bookingId);
      attemptedRoomId=booking.roomId;
      if (booking.status !== "expected" || booking.cancelled_at) throw Object.assign(new Error("Booking is not awaiting check-in."), { status: 409 });
      assertRoomReady(booking.roomId, booking.bedNumber, bookingId);
      const self = db.prepare("SELECT check_in_expected_at, check_out_expected_at, expected_nights FROM bookings WHERE id = ?").get(bookingId);
      const w = stayWindow(self.check_in_expected_at, self.expected_nights, self.check_out_expected_at);
      if (!self.check_in_expected_at || !Number.isFinite(w.start) || !Number.isFinite(w.end) || w.end <= w.start) {
        throw Object.assign(new Error("Booking dates require review before check-in."),{status:409});
      }
      admissionPolicy.assert(w);
      if (hasOverlap(booking.roomId, w.start, w.end, bookingId, booking.bedNumber)) {
        throw Object.assign(new Error("Conflicting active booking exists for this room/dates."), { status: 409 });
      }
      const paid = verifiedPaid(bookingId);
      const required = Number(booking.required ?? booking.total ?? 0);
      const exc = db.prepare("SELECT id FROM credit_exceptions WHERE booking_id = ? AND revoked_at IS NULL").get(bookingId);
      if (!exc && paid < required - 0.009) {
        throw Object.assign(new Error(`Payment requirement not met. Verified ${paid.toFixed(2)} of required ${required.toFixed(2)}.`), { status: 402 });
      }
      const roomKeyId = validateRoomKey(db, booking.roomId, req.body?.barcode);
      const admittedAt=admissionPolicy.assert(w);
      const now = new Date(admittedAt).toISOString();
      const before = roomState(booking.roomId);
      db.prepare("UPDATE bookings SET status = 'checked-in', checked_in_at = ? WHERE id = ?").run(now, bookingId);
      syncRoomState(booking.roomId);
      audit(req.user.sub, "check-in", "booking", bookingId, { paid, required, exception: Boolean(exc), roomKeyId, bedNumber:booking.bedNumber, rooms:{before,after:roomState(booking.roomId)} });
    });
  } catch (err) {
    return rejectBarcodeOperation(req,res,bookingId,attemptedRoomId,'check-in',err);
  }
  return res.json({ message: "Guest checked in." });
});

app.get("/api/bookings/:id/checkout-requirements", requireRole(["manager", "matron"]), (req, res) => {
  const bookingId = Number(req.params.id);
  const booking = db.prepare('SELECT status FROM bookings WHERE id=?').get(bookingId);
  if (!booking) return res.status(404).json({ message: 'Booking not found.' });
  if (booking.status !== 'checked-in') return res.status(409).json({ message: 'Booking is not currently checked in.' });
  try {
    if (!roomKeySchemaReady(db)) {
      preBarcodeCheckout.requireEligible(bookingId);
      return res.json({legacyCheckoutAllowed:true,preBarcodeCheckoutAllowed:true});
    }
    return res.json({ legacyCheckoutAllowed: Boolean(legacyCheckoutEligibility(db, bookingId)),preBarcodeCheckoutAllowed:false });
  } catch (err) { return res.status(err.status || 500).json({message:err.status ? err.message : 'Checkout requirements could not be established.'}); }
});

app.post("/api/bookings/:id/check-out", requireRole(["manager", "matron"]), (req, res) => {
  const bookingId = Number(req.params.id);
  const booking = db.prepare("SELECT id, room_id AS roomId, status FROM bookings WHERE id = ?").get(bookingId);
  if (!booking) return rejectBarcodeOperation(req,res,bookingId,null,'check-out',{status:404,message:'Booking not found.'});
  if (booking.status !== 'checked-in') return rejectBarcodeOperation(req,res,bookingId,booking.roomId,'check-out',{status:400,message:'Booking is not currently checked in.'});

  try {
    runInTransaction(() => {
      const current = db.prepare("SELECT status,bed_number AS bedNumber FROM bookings WHERE id=?").get(bookingId);
      const room = db.prepare("SELECT status,current_booking_id FROM rooms WHERE id=?").get(booking.roomId);
      if (current.status !== 'checked-in') throw Object.assign(new Error('Booking is not currently checked in.'),{status:409});
      if (!room || room.status !== 'occupied' || (current.bedNumber === null && room.current_booking_id !== bookingId)) throw Object.assign(new Error('Room occupancy does not match the selected booking. Ask a manager to review it.'),{status:409});
      if (roomKeySchemaReady(db)) {
        const financial=db.prepare('SELECT total_amount,required_amount FROM bookings WHERE id=?').get(bookingId);
        const due=Math.max(Number(financial.total_amount),Number(financial.required_amount));
        if(financial.total_amount===null||financial.required_amount===null||!Number.isFinite(due)||due<0)
          throw Object.assign(new Error('Saved checkout payment requirements are unavailable. Manager review is required.'),{status:503});
        const credit=db.prepare('SELECT id FROM credit_exceptions WHERE booking_id=? AND revoked_at IS NULL').get(bookingId);
        if(!credit&&verifiedPaid(bookingId)<due-0.009)
          throw Object.assign(new Error('Verified payment and balance requirements are not met for checkout.'),{status:402});
      }
      const legacy = legacyCheckoutEligibility(db, bookingId);
      const preBarcode = !roomKeySchemaReady(db) ? preBarcodeCheckout.requireEligible(bookingId) : null;
      const hasBarcode = typeof req.body?.barcode === 'string' && req.body.barcode.trim().length > 0;
      if (preBarcode && hasBarcode) throw Object.assign(new Error('A barcode cannot be validated before activation. Eligible pre-barcode checkout must use the existing confirmation without a scan.'),{status:503});
      const roomKeyId = (legacy || preBarcode) && !hasBarcode ? null : validateRoomKey(db,booking.roomId,req.body?.barcode);
      const before = roomState(booking.roomId);
      const now = new Date().toISOString();
      if (legacy) {
        const consumed = db.prepare('UPDATE room_key_legacy_checkouts SET consumed_at=?,consumed_by_user_id=? WHERE booking_id=? AND consumed_at IS NULL').run(now, req.user.sub, bookingId);
        if (consumed.changes !== 1) throw Object.assign(new Error('Legacy checkout eligibility has already been used.'), { status: 409 });
      }
      db.prepare("UPDATE bookings SET status = 'checked-out', checked_out_at = ? WHERE id = ?").run(now, bookingId);
      if (current.bedNumber === null) {
        db.prepare("UPDATE rooms SET status='cleaning',is_clean=0,current_booking_id=NULL WHERE id=?").run(booking.roomId);
      } else {
        db.prepare("INSERT INTO dormitory_bed_cleaning (room_id,bed_number) VALUES (?,?)").run(booking.roomId,current.bedNumber);
        db.prepare("UPDATE rooms SET status='vacant' WHERE id=?").run(booking.roomId);
        syncRoomState(booking.roomId);
      }
      audit(req.user.sub,'check-out','booking',bookingId,{roomKeyId,bedNumber:current.bedNumber,legacyCheckout:Boolean((legacy || preBarcode) && !roomKeyId),rooms:{before,after:roomState(booking.roomId)},
        ...(preBarcode ? {preBarcodeCheckout:true,barcodeVerified:false,checkInAuditId:preBarcode.checkInAuditId,paid:preBarcode.paid,required:preBarcode.required,exception:preBarcode.exception} : {})});
    });
  } catch (err) {
    return rejectBarcodeOperation(req,res,bookingId,booking.roomId,'check-out',err);
  }
  return res.json({ message: "Guest checked out." });
});

app.post("/api/rooms/:id/mark-cleaned", requireRole(["manager", "matron"]), (req, res) => {
  const roomId = Number(req.params.id);
  try {
    runInTransaction(() => {
      const room = db.prepare("SELECT * FROM rooms WHERE id=?").get(roomId);
      if (!room) roomConflict("Room not found.",404);
      const bedNumber = req.body?.bedNumber;
      if (bedNumber !== undefined) {
        if (!Number.isInteger(bedNumber) || bedNumber < 1 || bedNumber > (dormitoryCapacity(room) ?? 0))
          roomConflict("Select a valid bed in this dormitory.",400);
        if (activeRoomBookings(roomId).some(b => b.status === "checked-in" && (b.bedNumber === null || b.bedNumber === bedNumber)))
          roomConflict("An occupied bed cannot be released by housekeeping.");
        const result = db.prepare("DELETE FROM dormitory_bed_cleaning WHERE room_id=? AND bed_number=?").run(roomId,bedNumber);
        if (!result.changes) roomConflict("This bed is not awaiting cleaning.");
        audit(req.user.sub,"mark-cleaned","room",roomId,{bedNumber});
        return;
      }
      const before = roomState(roomId);
      if (before.status === "occupied") throw Object.assign(new Error("An occupied room cannot be released by housekeeping."),{status:409});
      db.prepare("UPDATE rooms SET is_clean=1,status='vacant' WHERE id=?").run(roomId);
      audit(req.user.sub,"mark-cleaned","room",roomId,{before,after:syncRoomState(roomId)});
    });
  } catch (err) { return res.status(err.status || 500).json({message:err.status ? err.message : "Room cleaning update failed."}); }
  return res.json({ message: "Room marked as cleaned." });
});

app.post("/api/payments", requireRole(["manager", "matron"]), (req, res) => {
  const parsed = paymentSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: "Invalid payment payload. Select a booking and enter a positive payment amount with at most two decimal places within the supported range." });
  const booking = db.prepare("SELECT id, status, cancelled_at FROM bookings WHERE id = ?").get(parsed.data.bookingId);
  if (!booking) return res.status(404).json({ message: "Booking not found." });
  if (booking.status === "checked-out" || booking.cancelled_at) return res.status(400).json({ message: "Cannot take payment for a closed or cancelled stay." });
  const methods = getAcceptedMethods();
  const canon = canonicalMethod(parsed.data.method);
  if (!["cash", "zipit", "bank_transfer"].includes(canon) && !methods.includes(canon)) return res.status(400).json({ message: `Method must be one of: ${methods.join(", ")}` });

  if (["zipit", "bank_transfer"].includes(canon) && !parsed.data.reference?.trim()) {
    return res.status(400).json({ message: "ZIPIT and bank transfer require a payment reference / POP (text)." });
  }
  const now = new Date().toISOString();
  try {
    const payment = runInTransaction(() => {
      const current = db.prepare("SELECT status,cancelled_at FROM bookings WHERE id=?").get(parsed.data.bookingId);
      if (!current || current.status === "checked-out" || current.cancelled_at) throw Object.assign(new Error("Cannot take payment for a closed or cancelled stay."),{status:409});
      if (parsed.data.idempotencyKey) {
        const dup = db.prepare("SELECT * FROM payments WHERE idempotency_key = ?").get(parsed.data.idempotencyKey);
        if (dup) {
          if(dup.booking_id!==parsed.data.bookingId || decimalCents(dup.amount)!==decimalCents(parsed.data.amount) || canonicalMethod(dup.method)!==canon || (dup.reference||'').trim()!==(parsed.data.reference||'').trim() || dup.created_by_user_id!==req.user.sub)
            throw Object.assign(new Error('This payment request key was already used for different details. Reload and review before recording another payment.'),{status:409});
          return {paymentId:Number(dup.id),status:dup.status,voidedAt:dup.voided_at||null,duplicate:true,message:"Existing payment returned; no new payment recorded."};
        }
      }
      const result = db
        .prepare("INSERT INTO payments (booking_id, amount, method, paid_at, created_by_user_id, status, reference, idempotency_key) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)")
        .run(parsed.data.bookingId, parsed.data.amount, canon, now, req.user.sub, parsed.data.reference || null, parsed.data.idempotencyKey || null);
      audit(req.user.sub, "record-payment", "payment", Number(result.lastInsertRowid), { bookingId:parsed.data.bookingId,method:parsed.data.method,status:"pending" });
      return {paymentId:Number(result.lastInsertRowid),status:"pending",duplicate:false,message:"Payment recorded as pending verification."};
    });
    return res.status(201).json(payment);
  } catch (err) {
    if (err.status) return res.status(err.status).json({message:err.message});
    const msg = String(err.message || "");
    if (msg.includes("UNIQUE") || msg.includes("database is locked") || msg.includes("busy")) {
      return res.status(409).json({ message: "Duplicate or concurrent payment submission blocked. Retry with the same idempotency key." });
    }
    return res.status(500).json({ message: "Failed to record payment." });
  }
});

// Authorized staff verification: recording a payment never self-verifies it.
app.post("/api/payments/:id/verify", requireRole(["manager", "matron"]), (req, res) => {
  const parsed = verifyPaymentSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: "Invalid verification payload." });
  const pid = Number(req.params.id);
  const pay = db.prepare("SELECT id, booking_id, status, voided_at, EXISTS(SELECT 1 FROM payment_voids v WHERE v.payment_id=payments.id) AS reversed FROM payments WHERE id = ?").get(pid);
  if (!pay) return res.status(404).json({ message: "Payment not found." });
  if (pay.voided_at || pay.reversed) return res.status(400).json({ message: "Voided payments cannot be verified." });
  if (pay.status !== "pending") return res.status(400).json({ message: `Payment already ${pay.status}.` });
  const now = new Date().toISOString();
  let receiptNumber = null;
  try { runInTransaction(() => {
    const current = db.prepare("SELECT status, voided_at, EXISTS(SELECT 1 FROM payment_voids v WHERE v.payment_id=payments.id) AS reversed FROM payments WHERE id = ?").get(pid);
    if (current.status !== "pending" || current.voided_at || current.reversed) throw Object.assign(new Error("Payment is no longer pending."), { status: 409 });
    db.prepare("UPDATE payments SET status = ?, verified_by_user_id = ?, verified_at = ? WHERE id = ?").run(parsed.data.status, req.user.sub, now, pid);
    if (parsed.data.status === "verified") receiptNumber = ensureReceipt(pid, pay.booking_id, req.user.sub).receipt_number;
    audit(req.user.sub, `payment-${parsed.data.status}`, "payment", pid, { bookingId: pay.booking_id, approvingRole: req.user.role, approvedAt: now });
  });
  } catch (err) { return res.status(err.status || 500).json({ message: err.message }); }
  return res.json({ message: `Payment ${parsed.data.status}.`, receiptNumber });
});

// Manager-only void (no silent delete; history retained)
const voidSchema = z.object({ reason: z.string().trim().min(5).max(500) });
app.post("/api/payments/:id/void", requireRole(["manager"]), (req, res) => {
  const parsed = voidSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: "A void reason (5-500 chars) is required." });
  const pid = Number(req.params.id);
  const now = new Date().toISOString();
  runInTransaction(() => {
    const pay = db.prepare("SELECT id, booking_id, voided_at, EXISTS(SELECT 1 FROM payment_voids v WHERE v.payment_id=payments.id) AS reversed FROM payments WHERE id=?").get(pid);
    if (!pay) throw Object.assign(new Error("Payment not found."), {status:404});
    if (pay.voided_at || pay.reversed) throw Object.assign(new Error("Payment already voided."), {status:400});
    db.prepare("UPDATE payments SET status = 'rejected', void_reason = ?, voided_at = ?, voided_by_user_id = ? WHERE id = ?")
      .run(parsed.data.reason, now, req.user.sub, pid);
    db.prepare("INSERT INTO payment_voids (payment_id, reason, voided_by_user_id, created_at) VALUES (?, ?, ?, ?)")
      .run(pid, parsed.data.reason, req.user.sub, now);
    audit(req.user.sub, "payment-voided", "payment", pid, { bookingId: pay.booking_id });
  });
  return res.json({ message: "Payment voided. History retained." });
});

// Manager-only credit exception (never a fake payment)
app.post("/api/bookings/:id/credit-exception", requireRole(["manager"]), (req, res) => {
  const parsed = exceptionSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: "A reason (5-500 chars) is required." });
  const bookingId = Number(req.params.id);
  const booking = db.prepare("SELECT id, client_id, status, cancelled_at, total_amount, required_amount, policy_snapshot, booking_revision FROM bookings WHERE id = ?").get(bookingId);
  if (!booking) return res.status(404).json({ message: "Booking not found." });
  if (booking.status !== "expected" || booking.cancelled_at) return res.status(400).json({ message: "Only bookings awaiting check-in can receive an exception." });
  if (db.prepare("SELECT id FROM credit_exceptions WHERE booking_id = ? AND revoked_at IS NULL").get(bookingId)) {
    return res.status(400).json({ message: "Credit exception already exists for this booking." });
  }
  const required = Number(booking.required_amount ?? booking.total_amount ?? 0);
  const now = new Date().toISOString();
  const snapshot = booking.policy_snapshot || JSON.stringify({ required });
  try { runInTransaction(() => {
    const current = db.prepare("SELECT status,cancelled_at,booking_revision FROM bookings WHERE id=?").get(bookingId);
    if (!current || current.status !== "expected" || current.cancelled_at || current.booking_revision !== booking.booking_revision)
      throw Object.assign(new Error("Booking changed. Reload before approving an exception."),{status:409});
    if (db.prepare("SELECT 1 FROM credit_exceptions WHERE booking_id=? AND revoked_at IS NULL").get(bookingId))
      throw Object.assign(new Error("Credit exception already exists for this booking."),{status:409});
    const paid = verifiedPaid(bookingId);
    const previous=db.prepare('SELECT * FROM credit_exceptions WHERE booking_id=?').get(bookingId);
    if(previous){
      db.prepare('UPDATE credit_exceptions SET client_id=?,approved_by_user_id=?,reason=?,amount_paid=?,outstanding_balance=?,requirement_snapshot=?,created_at=?,revoked_at=NULL,revoked_by_user_id=NULL,revocation_reason=NULL WHERE id=?').run(booking.client_id,req.user.sub,parsed.data.reason,paid,Number((required-paid).toFixed(2)),snapshot,now,previous.id);
    }else db.prepare(`INSERT INTO credit_exceptions (booking_id,client_id,approved_by_user_id,reason,amount_paid,outstanding_balance,requirement_snapshot,created_at) VALUES(?,?,?,?,?,?,?,?)`).run(bookingId,booking.client_id,req.user.sub,parsed.data.reason,paid,Number((required-paid).toFixed(2)),snapshot,now);
    audit(req.user.sub,'credit-exception-approved','booking',bookingId,{paid,required,before:previous||null,after:db.prepare('SELECT * FROM credit_exceptions WHERE booking_id=?').get(bookingId)});
  }); } catch (err) {return res.status(err.status || 500).json({message:err.status ? err.message : "Credit exception could not be recorded."});}
  return res.status(201).json({ message: "Credit exception approved." });
});

// Receipt retrieval / reprint (never creates a new payment or receipt row)
app.get("/api/receipts/:idOrNumber", requireRole(["manager", "matron"]), (req, res) => {
  res.set("Cache-Control","no-store");
  const key = String(req.params.idOrNumber || "").trim();
  const sysRow = db.prepare("SELECT value FROM settings WHERE key = 'system_name'").get();
  const receipt = db.prepare(`
    SELECT r.receipt_number AS receiptNumber, r.created_at AS issuedAt, r.payment_id AS paymentId, r.booking_id AS bookingId,
           p.amount, p.method, p.status AS paymentStatus, p.reference, p.paid_at AS paidAt, COALESCE(p.voided_at,(SELECT created_at FROM payment_voids pv WHERE pv.payment_id=p.id LIMIT 1)) AS voidedAt,
           (SELECT booking_snapshot FROM receipt_booking_snapshots WHERE receipt_id=r.id) AS bookingSnapshot, u.name AS cashier,
           b.booking_number AS bookingNumber, b.guest_name AS guestName, b.expected_nights AS nights,
           b.total_amount AS total, b.required_amount AS required,
           b.check_in_expected_at AS checkInExpectedAt, b.check_out_expected_at AS checkOutExpectedAt,
           (SELECT COALESCE(SUM(amount), 0) FROM payments WHERE booking_id = b.id AND status = 'verified' AND voided_at IS NULL AND NOT EXISTS(SELECT 1 FROM payment_voids pv WHERE pv.payment_id=payments.id)) AS verifiedPaid,
           rm.number AS roomNumber,
           c.first_name AS firstName, c.surname, c.name AS clientName, c.national_id AS nationalId,
           c.contact_number AS contactNumber, c.nok_name AS nokName, c.nok_contact AS nokContact
    FROM receipts r
    JOIN payments p ON p.id = r.payment_id
    JOIN bookings b ON b.id = r.booking_id
    LEFT JOIN rooms rm ON rm.id = b.room_id
    LEFT JOIN clients c ON c.id = b.client_id
    LEFT JOIN users u ON u.id = r.created_by_user_id
    WHERE r.receipt_number = ? OR CAST(r.payment_id AS TEXT) = ?
  `).get(key, key);
  if (!receipt) return res.status(404).json({ message: "Receipt not found. Enter receipt number (RCP-...) or payment ID." });
  if(receipt.bookingSnapshot){try{const snapshot=JSON.parse(receipt.bookingSnapshot);Object.assign(receipt,snapshot);}catch{return res.status(409).json({message:"Historical receipt details require reconciliation."});}}
  delete receipt.bookingSnapshot;
  receipt.checkOutExpectedAt ||= new Date(stayWindow(receipt.checkInExpectedAt, receipt.nights).end).toISOString();
  return res.json({ system: sysRow?.value || "YWCA", receipt });
});

// Pending acknowledgment has no official receipt number and creates no rows.
app.get("/api/payments/:id/acknowledgment", requireRole(["manager", "matron"]), (req, res) => {
  const payment = db.prepare(`SELECT p.id AS paymentId, p.booking_id AS bookingId, p.amount, p.method,
    p.status AS paymentStatus, p.reference, p.paid_at AS paidAt, COALESCE(p.voided_at,(SELECT created_at FROM payment_voids pv WHERE pv.payment_id=p.id LIMIT 1)) AS voidedAt,
    b.booking_number AS bookingNumber, b.expected_nights AS nights, b.total_amount AS total,
    b.check_in_expected_at AS checkInExpectedAt, b.check_out_expected_at AS checkOutExpectedAt,
    c.name AS clientName, c.first_name AS firstName, c.surname, c.national_id AS nationalId,
    c.contact_number AS contactNumber, c.nok_name AS nokName, c.nok_contact AS nokContact,
    rm.number AS roomNumber, u.name AS cashier
    FROM payments p JOIN bookings b ON b.id = p.booking_id LEFT JOIN clients c ON c.id = b.client_id
    LEFT JOIN rooms rm ON rm.id = b.room_id LEFT JOIN users u ON u.id = p.created_by_user_id WHERE p.id = ?`).get(Number(req.params.id));
  if (!payment) return res.status(404).json({ message: "Payment not found." });
  payment.checkOutExpectedAt ||= new Date(stayWindow(payment.checkInExpectedAt, payment.nights).end).toISOString();
  return res.json({ kind: "acknowledgment", system: db.prepare("SELECT value FROM settings WHERE key = 'system_name'").get()?.value || "YWCA", receipt: payment });
});

// Guided availability: rooms free for [start, nights), clean, not maintenance/occupied
app.get("/api/availability", requireRole(["manager", "matron"]), (req, res) => {
  let interval;
  try { interval = bookingInterval(req.query.start, req.query.end, req.query.nights || 1); }
  catch (err) { return res.status(400).json({ message: err.message }); }
  const { start: startMs, end: endMs, nights } = interval;
  const rooms = db.prepare(`
    SELECT r.id, r.number, r.bed_type AS bedType, r.status, r.is_clean AS isClean,
           r.is_under_maintenance AS maintenance, rt.price, r.dormitory_bed_count AS bedCount, r.dormitory_bed_price AS bedPrice
    FROM rooms r LEFT JOIN room_types rt ON r.bed_type = rt.name ORDER BY r.number`).all();
  const avail = rooms.flatMap(({bedCount,bedPrice,...room}) => {
    if (room.status === "cleaning" || room.isClean !== 1 || room.maintenance) return [];
    if (!bedCount || !isDormitory(room.bedType))
      return roomState(room.id).status !== "occupied" && !hasOverlap(room.id,startMs,endMs) ? [room] : [];
    const beds = bedStatuses({id:room.id,bed_type:room.bedType,dormitory_bed_count:bedCount,
      status:room.status,is_clean:room.isClean,is_under_maintenance:room.maintenance});
    const overlaps = new Set(overlappingBookings(room.id,startMs,endMs).map(b => b.bed_number));
    if (overlaps.has(null)) return [];
    return beds.filter(b => b.status !== "occupied" && b.status !== "cleaning" && !overlaps.has(b.number))
      .map(b => ({...room,bedNumber:b.number,price:bedPrice}));
  });
  return res.json({ start: interval.checkIn, end: interval.checkOut, nights, rooms: avail.map(r => ({ ...r, total: bookingTotals(Number(r.price || 0), nights) })) });
});

// Booking confirmation card (member + booking + paid/balance + status)
app.get("/api/bookings/:id/confirmation", requireRole(["manager", "matron"]), (req, res) => {
  const bid = Number(req.params.id);
  const b = db.prepare(`
    SELECT b.id, b.booking_number AS bookingNumber, CASE WHEN b.cancelled_at IS NOT NULL THEN 'cancelled' ELSE b.status END AS status, b.expected_nights AS nights,
           b.check_in_expected_at AS start, b.check_out_expected_at AS end, b.total_amount AS total, b.required_amount AS required,
           r.number AS roomNumber, c.first_name AS firstName, c.surname, c.name AS clientName,
    c.national_id AS nationalId, c.contact_number AS contactNumber, c.nok_name AS nokName,
           c.nok_contact AS nokContact, r.bed_type AS roomType,
           (SELECT receipt_number FROM receipts WHERE payment_id IN (SELECT id FROM payments WHERE booking_id = b.id AND status = 'verified' AND voided_at IS NULL AND NOT EXISTS(SELECT 1 FROM payment_voids pv WHERE pv.payment_id=payments.id)) LIMIT 1) AS receiptNumber
     FROM bookings b LEFT JOIN rooms r ON r.id = b.room_id LEFT JOIN clients c ON c.id = b.client_id
     WHERE b.id = ?`).get(bid);
   if (!b) return res.status(404).json({ message: "Booking not found." });
   const paid = verifiedPaid(bid);
   const checkoutAt = b.end ? new Date(b.end) : b.start ? new Date(new Date(b.start).getTime() + Number(b.nights || 0) * 86400000) : null;
   return res.json({ ...b, paid, balance: b.status === "cancelled" ? 0 : Number((Number(b.total || 0) - paid).toFixed(2)),
     paymentStatus: b.status === "cancelled" ? "cancelled" : paid >= Number(b.required || 0) - 0.009 ? "requirement-met" : "pending-balance",
     checkoutDate: checkoutAt ? checkoutAt.toISOString() : null });
});

// Super-admin summary: exact recognized income and payment-recorder attribution.
app.get("/api/admin/summary", requireRole(["manager"]), (req,res) => {
  try {
    const staffId=req.query.staffId===undefined||req.query.staffId===''?null:Number(req.query.staffId),offset=req.query.offset===undefined?0:Number(req.query.offset);
    const byStatus=new Map();for(const {id} of db.prepare('SELECT id FROM rooms').all()){const {status}=roomState(id);byStatus.set(status,(byStatus.get(status)||0)+1);}
    const financial=summaryFinancials(db,{staffId,offset});
    const staff=db.prepare('SELECT id,name,email,role,is_disabled AS isDisabled,created_at AS createdAt FROM users ORDER BY role,name').all();
    const logins=db.prepare("SELECT id,user_id AS userId,CASE WHEN user_id IS NULL THEN '[unknown]' ELSE email END AS email,success,created_at AS createdAt FROM login_events ORDER BY id DESC LIMIT 100").all();
    return res.json({occupancy:[...byStatus].map(([status,c])=>({status,c})),...financial,staff,logins});
  } catch(error) {return res.status(error.status||500).json({message:error.status?error.message:'Summary could not be reconciled.'});}
});

// Manager-only payment policy config
app.get("/api/payment-policy", requireRole(["manager", "matron"]), (_req, res) => {
  return res.json({ policy: getPaymentPolicy(), acceptedMethods: getAcceptedMethods(), receptionMethods: ["cash", "zipit", "bank_transfer"] });
});
app.put("/api/payment-policy", requireRole(["manager"]), (req, res) => {
  const parsed = policySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: "Invalid policy payload." });
  const up = db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
  runInTransaction(() => {
    up.run("payment_policy_mode", parsed.data.mode);
    if (parsed.data.deposit_percent !== undefined) up.run("payment_deposit_percent", String(parsed.data.deposit_percent));
    if (parsed.data.deposit_fixed !== undefined) up.run("payment_deposit_fixed", String(parsed.data.deposit_fixed));
    if (parsed.data.accepted_methods !== undefined) up.run("accepted_methods", JSON.stringify(parsed.data.accepted_methods));
    audit(req.user.sub, "payment-policy-changed", "settings", null, parsed.data);
  });
  return res.json({ message: "Payment policy updated.", policy: getPaymentPolicy() });
});

function protectedBackupStatus() {
  try {
    return { ready: true, directory: resolveBackupDirectory(backupDir) };
  } catch {
    return { ready: false };
  }
}

app.post("/api/backups/run", requireRole(["manager"]), async (req, res) => {
  if (Object.keys(req.query).length ||
      (req.body !== undefined && !z.object({}).strict().safeParse(req.body).success)) {
    return res.status(400).json({message:"Backup requests do not accept destination options."});
  }
  const storage = protectedBackupStatus();
  if (!storage.ready) {
    return res.status(503).json({message:"Protected backup storage is not configured or unavailable. Contact the administrator."});
  }
  try {
    const filename = await backupDatabase(storage.directory);
    runInTransaction(()=>{
      db.prepare("INSERT INTO backup_runs (filename, created_at, created_by_user_id) VALUES (?, ?, ?)")
        .run(filename,new Date().toISOString(),req.user.sub);
      audit(req.user.sub,"backup-created","backup",null,{filename});
    });
    return res.status(201).json({message:"Verified backup completed.",filename});
  } catch {
    log("backup-failed", {actor: req.user.sub});
    return res.status(500).json({message:"Backup could not be confirmed. Contact the administrator."});
  }
});

app.get("/api/backups", requireRole(["manager"]), (_req, res) => {
  const backups = db
    .prepare("SELECT id, filename, created_at AS createdAt, created_by_user_id AS createdByUserId FROM backup_runs ORDER BY id DESC")
    .all();
  res.json({ backups, protectedStorageReady: protectedBackupStatus().ready });
});

// ==========================================
// ADMINISTRATION MODULE ROUTER (Managers Only)
// ==========================================
const adminRouter = express.Router();
adminRouter.use(requireRole(["manager"]));
adminRouter.use('/pastel-export',createPastelRouter(db,runInTransaction));

function staffWrite(handler) {
  return (req,res) => {
    let response, status=200;
    const reply={status(code){status=code;return this;},json(value){response=value;return this;}};
    try { runInTransaction(()=>handler(req,reply)); }
    catch(error) {
      if (error.message.includes("Keep at least one active manager")) return res.status(409).json({message:"Keep at least one active manager."});
      return res.status(500).json({message:"Staff update was not saved."});
    }
    return res.status(status).json(response);
  };
}
// USERS MANAGEMENT
adminRouter.get("/users", (req, res) => {
  const users = db
    .prepare("SELECT id, name, email, role, is_disabled AS isDisabled, disabled_at AS disabledAt, created_at AS createdAt, (SELECT max(created_at) FROM login_events WHERE user_id=users.id AND success=1) AS lastLogin FROM users ORDER BY name")
    .all();
  return res.json({ users });
});

adminRouter.post("/users", staffWrite((req, res) => {
  const parsed = createUserSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: "Invalid user payload.", errors: parsed.error.format() });
  }

  const existing = db.prepare("SELECT id FROM users WHERE lower(email) = lower(?)").get(parsed.data.email);
  if (existing) {
    return res.status(400).json({ message: "User with this email already exists.", errors: {email:{_errors:["User with this email already exists."]}} });
  }

  const now = new Date().toISOString();
  const hash = bcrypt.hashSync(parsed.data.password, 10);
  const result = db
    .prepare("INSERT INTO users (name, email, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)")
    .run(parsed.data.name, parsed.data.email, hash, parsed.data.role, now);

  db.prepare(
    "INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, details, created_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).run(req.user.sub, "create-user", "user", result.lastInsertRowid, JSON.stringify({ role: parsed.data.role }), now);

  return res.status(201).json({ id: Number(result.lastInsertRowid), message: "User created." });
}));

adminRouter.put("/users/:id", staffWrite((req, res) => {
  const userId = Number(req.params.id);
  const parsed = updateUserSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: "Invalid user update payload." });
  }

  const user = db.prepare("SELECT id, email, role, is_disabled FROM users WHERE id = ?").get(userId);
  if (!user) {
    return res.status(404).json({ message: "User not found." });
  }

  const existing = db.prepare("SELECT id FROM users WHERE lower(email) = lower(?) AND id != ?").get(parsed.data.email, userId);
  if (existing) {
    return res.status(400).json({ message: "Email is already taken by another user." });
  }

  if (user.role === "manager" && !user.is_disabled && parsed.data.role !== "manager" &&
      !db.prepare("SELECT 1 FROM users WHERE id<>? AND role='manager' AND is_disabled=0").get(userId))
    return res.status(409).json({message:"Keep at least one active manager."});
  const now = new Date().toISOString();
  db.prepare("UPDATE users SET name = ?, email = ?, role = ? WHERE id = ?")
    .run(parsed.data.name, parsed.data.email, parsed.data.role, userId);

  db.prepare(
    "INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, details, created_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).run(req.user.sub, user.role === parsed.data.role ? "update-user" : "change-role", "user", userId, JSON.stringify({ oldRole:user.role, role: parsed.data.role }), now);
  if (user.role !== parsed.data.role) revokeSessions(db,userId);

  return res.json({ message: "User updated." });
}));

adminRouter.put("/users/:id/reset-password", staffWrite((req, res) => {
  const userId = Number(req.params.id);
  const parsed = resetPasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: "Use a non-default password of at least 12 characters and at most 72 bytes.",errors:parsed.error.format() });
  }

  const user = db.prepare("SELECT id, email, role, is_disabled FROM users WHERE id = ?").get(userId);
  if (!user) {
    return res.status(404).json({ message: "User not found." });
  }

  const now = new Date().toISOString();
  const hash = bcrypt.hashSync(parsed.data.password, 10);
  db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(hash, userId);
  revokeSessions(db,userId);

  db.prepare(
    "INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, details, created_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).run(req.user.sub, "reset-password", "user", userId, "{}", now);

  return res.json({ message: "Password reset successful." });
}));

adminRouter.delete("/users/:id", staffWrite((req, res) => {
  const userId = Number(req.params.id);
  if (userId === req.user.sub) {
    return res.status(400).json({ message: "Cannot delete yourself." });
  }

  const user = db.prepare("SELECT id, email, role, is_disabled FROM users WHERE id = ?").get(userId);
  if (!user) {
    return res.status(404).json({ message: "User not found." });
  }

  const now = new Date().toISOString();
  db.prepare("UPDATE users SET is_disabled=1, disabled_at=?, disabled_by_user_id=? WHERE id=?").run(now,req.user.sub,userId);
  revokeSessions(db,userId);

  db.prepare(
    "INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, details, created_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).run(req.user.sub, "archive-user", "user", userId, "{}", now);

  return res.json({ message: "User deactivated; history retained." });
}));

const disableUserSchema = z.object({
  reason: z.string().trim().min(5).max(500).optional(),
});
adminRouter.put("/users/:id/disable", staffWrite((req, res) => {
  const userId = Number(req.params.id);
  if (userId === req.user.sub) {
    return res.status(400).json({ message: "Cannot disable your own account." });
  }
  if (!disableUserSchema.safeParse(req.body).success) return res.status(400).json({message:"Invalid deactivation request."});
  const user = db.prepare("SELECT id, name, email, is_disabled FROM users WHERE id = ?").get(userId);
  if (!user) return res.status(404).json({ message: "User not found." });
  if (Number(user.is_disabled || 0) === 1) {
    return res.status(400).json({ message: "User is already disabled." });
  }
  const now = new Date().toISOString();
  db.prepare("UPDATE users SET is_disabled = 1, disabled_at = ?, disabled_by_user_id = ? WHERE id = ?")
    .run(now, req.user.sub, userId);
  revokeSessions(db,userId);
  db.prepare(
    "INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, details, created_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).run(req.user.sub, "disable-user", "user", userId, "{}", now);
  return res.json({ message: "User account disabled." });
}));

adminRouter.put("/users/:id/enable", staffWrite((req, res) => {
  const userId = Number(req.params.id);
  const user = db.prepare("SELECT id, name, email, is_disabled FROM users WHERE id = ?").get(userId);
  if (!user) return res.status(404).json({ message: "User not found." });
  if (Number(user.is_disabled || 0) === 0) {
    return res.status(400).json({ message: "User is already enabled." });
  }
  const now = new Date().toISOString();
  db.prepare("UPDATE users SET is_disabled = 0, disabled_at = NULL, disabled_by_user_id = NULL WHERE id = ?").run(userId);
  db.prepare(
    "INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, details, created_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).run(req.user.sub, "enable-user", "user", userId, "{}", now);
  return res.json({ message: "User account enabled." });
}));

// FINANCIAL REPORTS
for(const [route,report] of [['financial',financialReport],['income-by-period',incomeReport],['payments-by-method',methodReport]]) {
 adminRouter.get('/reports/'+route,(req,res)=>{
  const range=reportRange(req.query);
  if(!range)return res.status(400).json({message:'Select valid From and To dates (YYYY-MM-DD), with From no later than To.'});
  const groupBy=req.query.groupBy||'day';
  if(route==='income-by-period'&&!['day','week','month'].includes(groupBy))return res.status(400).json({message:'Invalid report grouping.'});
  return res.json(report(db,range,groupBy));
 });
}

adminRouter.get('/reports/outstanding-balances',(req,res)=>{
 const page=z.object({offset:z.coerce.number().int().nonnegative().default(0),limit:z.coerce.number().int().min(1).max(100).default(100)}).safeParse(req.query);
 if(!page.success)return res.status(400).json({message:'Invalid outstanding-balance page.'});
 return res.json(outstandingReport(db,page.data));
});

// ROOM TYPES & PRICING
adminRouter.get("/room-types", (req, res) => {
  const roomTypes = db.prepare(`
    SELECT rt.id, rt.name, rt.price, COUNT(r.id) AS roomCount
    FROM room_types rt
    LEFT JOIN rooms r ON rt.name = r.bed_type
    GROUP BY rt.id
    ORDER BY rt.name
  `).all();
  return res.json({ roomTypes });
});

adminRouter.post("/room-types", (req, res) => {
  const parsed = roomTypeSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: "Invalid room type payload.",errors:parsed.error.format() });
  }

  const existing = db.prepare("SELECT id FROM room_types WHERE name = ?").get(parsed.data.name);
  if (existing) {
    return res.status(400).json({ message: "Room type name already exists.",errors:{name:{_errors:["Room type name already exists."]}} });
  }

  const now = new Date().toISOString();
  const result = runInTransaction(() => {
  const inserted = db.prepare("INSERT INTO room_types (name, price) VALUES (?, ?)").run(parsed.data.name, parsed.data.price);

  db.prepare(
    "INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, details, created_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).run(req.user.sub, "create-room-type", "room_type", inserted.lastInsertRowid, JSON.stringify(parsed.data), now);
  return inserted;
  });

  return res.status(201).json({ id: Number(result.lastInsertRowid), message: "Room type created." });
});

adminRouter.put("/room-types/:id", (req, res) => {
  const roomTypeId = Number(req.params.id);
  const parsed = roomTypeSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: "Invalid room type update payload.",errors:parsed.error.format() });
  }

  const result = runInTransaction(() => {
    const roomType = db.prepare("SELECT id, name FROM room_types WHERE id = ?").get(roomTypeId);
    if (!roomType) {
      return { status: 404, body: { message: "Room type not found." } };
    }

    const existing = db.prepare("SELECT id FROM room_types WHERE name = ? AND id != ?").get(parsed.data.name, roomTypeId);
    if (existing) {
      return { status: 400, body: { message: "Room type name already exists.",errors:{name:{_errors:["Room type name already exists."]}} } };
    }

    if (isDormitory(roomType.name) && !isDormitory(parsed.data.name) &&
        db.prepare("SELECT 1 FROM rooms WHERE bed_type=? AND dormitory_bed_count IS NOT NULL").get(roomType.name))
      return { status: 409, body: {message:"Configured dormitory rooms must retain the Dormitory type."} };
    const now = new Date().toISOString();
    if (roomType.name !== parsed.data.name) {
      db.prepare("UPDATE rooms SET bed_type = ? WHERE bed_type = ?").run(parsed.data.name, roomType.name);
    }
    db.prepare("UPDATE room_types SET name = ?, price = ? WHERE id = ?").run(parsed.data.name, parsed.data.price, roomTypeId);

    db.prepare(
      "INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, details, created_at) VALUES (?, ?, ?, ?, ?, ?)"
    ).run(req.user.sub, "update-room-type", "room_type", roomTypeId, JSON.stringify({ old: roomType, new: parsed.data }), now);
    return { status: 200, body: { message: "Room type updated." } };
  });

  return res.status(result.status).json(result.body);
});

adminRouter.delete("/room-types/:id", (req, res) => {
  const roomTypeId = Number(req.params.id);
  const roomType = db.prepare("SELECT id, name FROM room_types WHERE id = ?").get(roomTypeId);
  if (!roomType) {
    return res.status(404).json({ message: "Room type not found." });
  }

  const count = db.prepare("SELECT COUNT(*) AS count FROM rooms WHERE bed_type = ?").get(roomType.name).count;
  if (count > 0) {
    return res.status(400).json({ message: "Cannot delete room type because physical rooms are currently assigned to it." });
  }

  const now = new Date().toISOString();
  runInTransaction(() => {
  db.prepare("DELETE FROM room_types WHERE id = ?").run(roomTypeId);

  db.prepare(
    "INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, details, created_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).run(req.user.sub, "delete-room-type", "room_type", roomTypeId, `Deleted room type: ${roomType.name}`, now);
  });

  return res.json({ message: "Room type deleted." });
});

// PHYSICAL ROOMS
function roomAdminMutation(work) {
  return (req,res) => {
    try {
      const result = runInTransaction(() => work(req));
      return res.status(result.id ? 201 : 200).json(result);
    } catch (err) {
      return res.status(err.status || 500).json({message:err.status ? err.message : "Room operation failed.",...(err.errors?{errors:err.errors}:{})});
    }
  };
}

function roomConflict(message, status = 409) {
  throw Object.assign(new Error(message),{status});
}

function roomProfile(body, id = 0) {
  const parsed = roomSchema.safeParse(body);
  if (!parsed.success) throw Object.assign(new Error("Invalid room payload."),{status:400,errors:parsed.error.format()});
  const input = parsed.data;
  if (db.prepare("SELECT id FROM rooms WHERE number=? AND id<>?").get(input.number,id)) throw Object.assign(new Error("Room number already exists."),{status:400,errors:{number:{_errors:["Room number already exists."]}}});
  if (!db.prepare("SELECT id FROM room_types WHERE name=?").get(input.bedType)) throw Object.assign(new Error("Selected room type does not exist."),{status:400,errors:{bedType:{_errors:["Selected room type does not exist."]}}});
  if ((input.bedCount === undefined) !== (input.bedPrice === undefined) ||
      (!isDormitory(input.bedType) && input.bedCount !== undefined))
    roomConflict("Enter both a bed count and a nightly bed price for a Dormitory room.",400);
  return input;
}

adminRouter.post("/rooms", roomAdminMutation(req => {
  const input = roomProfile(req.body);
  if (input.status && input.status !== "vacant") roomConflict("A new room starts vacant. Occupancy and cleaning are set by their workflows.");
  const result = db.prepare("INSERT INTO rooms (number,bed_type,status,is_clean,is_under_maintenance,maintenance_note,dormitory_bed_count,dormitory_bed_price) VALUES (?,?,'vacant',1,?,?,?,?)")
    .run(input.number,input.bedType,input.is_under_maintenance ?? 0,input.maintenance_note || null,input.bedCount ?? null,input.bedPrice ?? null);
  const id = Number(result.lastInsertRowid);
  audit(req.user.sub,"create-room","room",id,{after:{...roomState(id),bedCount:input.bedCount,bedPrice:input.bedPrice}});
  return {id,message:"Room created."};
}));

adminRouter.put("/rooms/:id", roomAdminMutation(req => {
  const id = Number(req.params.id);
  const room = db.prepare("SELECT number,bed_type,maintenance_note,dormitory_bed_count AS bedCount,dormitory_bed_price AS bedPrice FROM rooms WHERE id=?").get(id);
  if (!room) roomConflict("Room not found.",404);
  const before = roomState(id);
  const input = roomProfile(req.body,id);
  if (input.status && input.status !== before.status) roomConflict("Room occupancy and cleaning are changed by booking and housekeeping actions.");
  const maintenance = input.is_under_maintenance ?? Number(before.maintenance);
  if ((before.activeBookingCount || before.status === "occupied") &&
      (input.number !== room.number || input.bedType !== room.bed_type || (maintenance && !before.maintenance))) {
    roomConflict("Room number, profile and new maintenance restrictions cannot change while the room has an active booking or stay.");
  }
  const bedCount = isDormitory(input.bedType) ? input.bedCount ?? room.bedCount : null;
  const bedPrice = isDormitory(input.bedType) ? input.bedPrice ?? room.bedPrice : null;
  if ((before.activeBookingCount || before.status === "occupied") && room.bedCount !== null && bedCount !== room.bedCount)
    roomConflict("Dormitory capacity cannot change while the room has an active booking or stay.");
  if (db.prepare("SELECT 1 FROM dormitory_bed_cleaning WHERE room_id=? AND bed_number>?").get(id,bedCount ?? 0))
    roomConflict("Clean affected beds before reducing capacity or changing the room type.");
  db.prepare("UPDATE rooms SET number=?,bed_type=?,is_under_maintenance=?,maintenance_note=?,dormitory_bed_count=?,dormitory_bed_price=? WHERE id=?")
    .run(input.number,input.bedType,maintenance,input.maintenance_note === undefined ? room.maintenance_note : input.maintenance_note || null,bedCount,bedPrice,id);
  audit(req.user.sub,"update-room","room",id,{before:{...before,number:room.number,bedType:room.bed_type,bedCount:room.bedCount,bedPrice:room.bedPrice},
    after:{...roomState(id),number:input.number,bedType:input.bedType,bedCount,bedPrice}});
  return {message:"Room updated."};
}));

adminRouter.delete("/rooms/:id", roomAdminMutation(req => {
  const id = Number(req.params.id);
  if (!db.prepare("SELECT 1 FROM rooms WHERE id=?").get(id)) roomConflict("Room not found.",404);
  const before = roomState(id);
  if (before.activeBookingCount || before.status === "occupied") roomConflict("Cannot delete a room with active bookings or guests.");
  if (roomKeySchemaReady(db) && db.prepare("SELECT 1 FROM room_key_barcodes WHERE room_id=?").get(id)) {
    roomConflict("Cannot delete a room with room key history. Revoke its active key if it is no longer in use.");
  }
  if (db.prepare("SELECT 1 FROM bookings WHERE room_id=?").get(id)) roomConflict("Cannot delete a room with booking history.");
  db.prepare("DELETE FROM rooms WHERE id=?").run(id);
  audit(req.user.sub,"delete-room","room",id,{before,after:null});
  return {message:"Room deleted."};
}));

// SYSTEM SETTINGS
adminRouter.get("/settings", (req, res) => {
  const settings = db.prepare("SELECT key, value FROM settings WHERE key NOT LIKE 'pastel_export_%'").all();
  const settingsMap = {};
  settings.forEach((s) => {
    settingsMap[s.key] = s.value;
  });
  return res.json({ settings: settingsMap });
});

adminRouter.post("/settings", (req, res) => {
  const parsed = settingsSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: "Invalid settings payload." });
  }

  if (Object.keys(parsed.data).some(key => key.toLowerCase().startsWith("pastel_export_"))) {
    return res.status(400).json({ message: "Use the validated Pastel accounting configuration endpoints for these reserved settings." });
  }

  const now = new Date().toISOString();
  runInTransaction(() => {
    const insert = db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)");
    for (const [key, value] of Object.entries(parsed.data)) {
      insert.run(key, value);
    }

  db.prepare(
    "INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, details, created_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).run(req.user.sub, "update-settings", "settings", null, JSON.stringify(parsed.data), now);
  });

  return res.json({ message: "Settings updated successfully." });
});

// BACKUP RESTORE
adminRouter.post("/backups/restore", (_req, res) => {
  return res.status(409).json({message:"Restore requires the approved offline recovery procedure."});
});

// Unified manager-only history. Deliberately omit legacy details payloads (which
// may contain guest information) and never include supplied login identifiers.
function activity(req,res,exportCsv=false) {
  const schema=z.object({
    from:z.iso.date().optional(),to:z.iso.date().optional(),
    employee:z.coerce.number().int().positive().optional(),
    action:z.string().regex(/^[a-z0-9-]{1,80}$/).optional(),
    entityType:z.string().regex(/^[a-z0-9-]{1,80}$/).optional(),
    entityId:z.coerce.number().int().positive().optional(),
    limit:z.coerce.number().int().min(1).max(500).default(100),
    offset:z.coerce.number().int().min(0).default(0)
  });
  const result=schema.safeParse(req.query);
  if (!result.success) return res.status(400).json({message:"Invalid activity filter."});
  const f=result.data, conditions=[], params=[];
  if(f.from && f.to && f.from>f.to) return res.status(400).json({message:"Invalid activity date range."});
  const boundary=(day,next=false)=>new Date(Date.parse(day+"T00:00:00+02:00")+(next?86400000:0)).toISOString();
  for(const [value,column,op] of [[f.from&&boundary(f.from),"createdAt",">="],[f.to&&boundary(f.to,true),"createdAt","<"],
    [f.employee,"actorUserId","="],[f.action,"action","="],[f.entityType,"entityType","="],[f.entityId,"entityId","="]]) {
    if(value!==undefined) {conditions.push(column+" "+op+" ?");params.push(value);}
  }
  const sql=`WITH activity AS (
    SELECT 'audit-'||id AS id,actor_user_id AS actorUserId,action,entity_type AS entityType,entity_id AS entityId,
      created_at AS createdAt,CASE WHEN action LIKE '%blocked%' OR action IN ('payment-rejected','accounting-failed','journal-preparation-error','barcode-check-in-rejected','barcode-check-out-rejected') THEN 'rejected'
      WHEN action IN ('accounting-uncertain','accounting-submitting') THEN 'unconfirmed' ELSE 'success' END AS outcome FROM audit_logs
    UNION ALL
    SELECT 'login-'||id,user_id,CASE success WHEN 1 THEN 'login-success' ELSE 'login-failed' END,'user',user_id,created_at,
      CASE success WHEN 1 THEN 'success' ELSE 'rejected' END FROM login_events
  ) SELECT a.*,u.name AS actorName FROM activity a LEFT JOIN users u ON u.id=a.actorUserId
    ${conditions.length?"WHERE "+conditions.join(" AND "):""} ORDER BY createdAt DESC,a.id DESC LIMIT ? OFFSET ?`;
  const cap=exportCsv?10000:f.limit;
  const rows=db.prepare(sql).all(...params,cap+1,exportCsv?0:f.offset);
  const hasMore=rows.length>cap; if(hasMore) rows.pop();
  if(!exportCsv) return res.json({logs:rows,hasMore});
  if(hasMore) return res.status(400).json({message:"More than 10,000 matches; narrow the export date range."});
  const time=new Intl.DateTimeFormat("en-GB",{timeZone:"Africa/Harare",dateStyle:"short",timeStyle:"medium"});
  const cell=value=>{
    let safe=String(value??"");
    if (/^[\s]*[=+@-]|^[\t\r\n]/.test(safe)) safe="'"+safe;
    return '"'+safe.replaceAll('"','""')+'"';
  };
  const data=[["Time (Africa/Harare)","UTC","Employee ID","Employee","Action","Record type","Record ID","Outcome"],
    ...rows.map(r=>[time.format(new Date(r.createdAt)),r.createdAt,r.actorUserId,r.actorName,r.action,r.entityType,r.entityId,r.outcome])];
  return res.json({filename:"ywca-activity-"+new Date().toISOString().slice(0,10)+".csv",mediaType:"text/csv;charset=utf-8",
    content:data.map(row=>row.map(cell).join(",")).join("\r\n")+"\r\n"});
}
adminRouter.get("/audit-logs",(req,res)=>activity(req,res));
adminRouter.get("/audit-logs/export",(req,res)=>activity(req,res,true));

// LOGIN HISTORY (with date filtering and pagination)
adminRouter.get("/reports/login-history", (req, res) => {
  const from = String(req.query.from || "");
  const to = String(req.query.to || "");
  const limit = Math.min(500, Math.max(1, Number(req.query.limit || 100)));
  const offset = Math.max(0, Number(req.query.offset || 0));
  const whereClause = (from && to) ? "WHERE created_at >= ? AND created_at < ?" : "";
  const dbParams = (from && to) ? [from + "T00:00:00.000Z", (new Date(to + "T00:00:00.000Z").getTime() + 86400000).toString()] : [];

  const rows = db.prepare(
    `SELECT id, user_id AS userId, CASE WHEN user_id IS NULL THEN '[unknown]' ELSE email END AS email, success, created_at AS createdAt, u.name AS userName
     FROM login_events le LEFT JOIN users u ON le.user_id = u.id
     ${whereClause} ORDER BY id DESC LIMIT ? OFFSET ?`
  ).all(...dbParams, limit, offset);
  const total = db.prepare(`SELECT COUNT(*) AS c FROM login_events ${whereClause}`).get(...dbParams);
  return res.json({ logins: rows, total: Number(total.c || 0) });
});

// BOOKINGS REPORT (with date filtering)
adminRouter.get("/reports/bookings", (req,res)=>{
  const hasDates=req.query.from!==undefined||req.query.to!==undefined,range=hasDates?reportRange(req.query):null;
  if(hasDates&&!range)return res.status(400).json({message:'Select valid ordered From and To reporting dates.'});
  const limit=Number(req.query.limit??250),offset=Number(req.query.offset??0);
  if(!Number.isSafeInteger(limit)||limit<1||limit>500||!Number.isSafeInteger(offset)||offset<0)return res.status(400).json({message:'Invalid booking report page.'});
  const where=range?'WHERE julianday(b.created_at)>=julianday(?) AND julianday(b.created_at)<julianday(?)':'',params=range?[range.start,range.end]:[];
  const rows=db.prepare(`SELECT b.id,b.booking_number AS bookingNumber,CASE WHEN b.cancelled_at IS NOT NULL THEN 'cancelled' ELSE b.status END AS status,
    b.total_amount AS totalAmount,b.required_amount AS requiredAmount,b.check_in_expected_at AS checkInExpectedAt,b.checked_in_at AS checkedInAt,b.checked_out_at AS checkedOutAt,b.created_at AS createdAt,
    c.name AS clientName,c.national_id AS nationalId,r.number AS roomNumber FROM bookings b LEFT JOIN clients c ON c.id=b.client_id LEFT JOIN rooms r ON r.id=b.room_id ${where} ORDER BY b.id DESC LIMIT ? OFFSET ?`).all(...params,limit,offset);
  for(const booking of rows)booking.verifiedPaid=Number(verifiedCentsForBooking(db,booking.id))/100;
  const total=db.prepare(`SELECT count(*) AS c FROM bookings b ${where}`).get(...params).c;
  return res.json({bookings:rows,total});
});

// ==========================================
// CLIENT PROFILES ROUTER (Managers & Matrons)
// ==========================================
const clientRouter = express.Router();
clientRouter.use(requireRole(["manager", "matron"]));

// List clients with basic visit count & last visit date
clientRouter.get("/", (req, res) => {
  const clients = db.prepare(`
    SELECT c.id, c.name, c.first_name AS firstName, c.surname, c.national_id AS nationalId,
           c.contact_number AS contactNumber, c.nok_name AS nokName, c.nok_contact AS nokContact,
           c.email, c.phone, c.notes, c.created_at AS createdAt,
           (SELECT COUNT(*) FROM bookings WHERE client_id = c.id AND status IN ('checked-in', 'checked-out')) AS visitsCount,
           (SELECT MAX(COALESCE(checked_in_at, check_in_expected_at)) FROM bookings WHERE client_id = c.id) AS lastVisit
    FROM clients c
    ORDER BY c.name
  `).all();
  if(customerTypesReady(db)) for(const c of clients) Object.assign(c,db.prepare("SELECT customer_type AS customerType,company_name AS companyName,vat_number AS vatNumber,tin_number AS tinNumber,physical_address AS physicalAddress FROM clients WHERE id=?").get(c.id));
  return res.json({ clients, customerTypesEnabled:customerTypesReady(db) });
});

// Create new client profile
clientRouter.post("/", (req,res,next)=>{
  if(req.body.customer_type===undefined) return next();
  try {const result=runInTransaction(()=>registerTypedCustomer(db,req.body,req.user));return res.status(result.reused?200:201).json(result);}
  catch(error) {return res.status(error.status||500).json({message:error.status?error.message:'Customer registration failed.'});}
});
clientRouter.post("/", (req, res) => {
  const parsed = clientSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: parsed.error.issues?.[0]?.message || "Invalid client payload.",errors:parsed.error.format() });

  const norm = normalizeClientInput(parsed.data);
  try { return runInTransaction(() => {
  const existing = db.prepare("SELECT id, name, national_id FROM clients WHERE UPPER(name) = UPPER(?)").get(norm.name);
  if (existing) {
    if (parsed.data.reuseExisting) {
      if (norm.national_id && existing.national_id && norm.national_id !== existing.national_id) return res.status(409).json({ message: "This name belongs to a customer with a different National ID. Review the existing customer record before booking." });
      return res.json({ id: existing.id, clientId: existing.id, reused: true, name: existing.name });
    }
    return res.status(400).json({ message: "Client name already exists." });
  }

  let duplicateWarning = null;
  if (norm.national_id) {
    const dup = db.prepare("SELECT id, name, first_name, surname FROM clients WHERE national_id = ?").get(norm.national_id);
    if (dup && parsed.data.reuseExisting) return res.json({ id: dup.id, clientId: dup.id, name: clientDisplayName(dup), reused: true });
    if (dup) {
      duplicateWarning = `A member with this National ID already exists: ${clientDisplayName(dup) || dup.name}. Review before proceeding.`;
    }
  }
  // National ID duplicates warn but do not block (existing records may share/omit IDs)

  const now = new Date().toISOString();
  const result = db.prepare("INSERT INTO clients (name, first_name, surname, national_id, contact_number, nok_name, nok_contact, email, phone, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run(norm.name, norm.first_name, norm.surname, norm.national_id, norm.contact_number, norm.nok_name, norm.nok_contact, norm.email, norm.phone, norm.notes, now);
  db.prepare(
    "INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, details, created_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).run(req.user.sub, "create-client", "client", result.lastInsertRowid, "{}", now);

   return res.status(201).json({ id: Number(result.lastInsertRowid), clientId: Number(result.lastInsertRowid), message: "Client profile created.", duplicateWarning });
  }); } catch (err) { return res.status(500).json({ message: err.message || "Customer registration failed." }); }
});

// Get detailed client profile (Visits, stays, payment receipts, invoices)
clientRouter.get("/:id", (req, res) => {
  const clientId = Number(req.params.id);
  const client = db.prepare("SELECT id, name, first_name, surname, national_id, contact_number, nok_name, nok_contact, email, phone, notes, created_at AS createdAt FROM clients WHERE id = ?").get(clientId);
  if (!client) return res.status(404).json({ message: "Client profile not found." });
  if(customerTypesReady(db)) Object.assign(client,db.prepare("SELECT customer_type,company_name,vat_number,tin_number,physical_address FROM clients WHERE id=?").get(clientId));

  const bookings = db.prepare(`
    SELECT b.id, b.room_id AS roomId, b.expected_nights AS expectedNights, CASE WHEN b.cancelled_at IS NOT NULL THEN 'cancelled' ELSE b.status END AS status, b.total_amount AS totalAmount,
           b.check_in_expected_at AS checkInExpectedAt, b.check_out_expected_at AS checkOutExpectedAt, b.checked_in_at AS checkedInAt, b.checked_out_at AS checkedOutAt,
           b.created_at AS createdAt, r.number AS roomNumber, rt.price AS roomPrice, rt.name AS roomType
    FROM bookings b
    JOIN rooms r ON b.room_id = r.id
    LEFT JOIN room_types rt ON r.bed_type = rt.name
    WHERE ${customerTypesReady(db)?'b.client_id = ? OR b.company_id = ?':'b.client_id = ?'}
    ORDER BY b.id DESC
  `).all(...(customerTypesReady(db)?[clientId,clientId]:[clientId]));

  const paymentsStmt = db.prepare(`
    SELECT p.id,p.amount,p.method,p.status,p.paid_at AS paidAt,COALESCE(p.voided_at,(SELECT created_at FROM payment_voids pv WHERE pv.payment_id=p.id LIMIT 1)) AS voidedAt,
      EXISTS(SELECT 1 FROM payment_voids pv WHERE pv.payment_id=p.id) AS reversed,
      p.created_by_user_id AS recordedByUserId,recorder.name AS recordedBy,
      p.verified_by_user_id AS verifiedByUserId,verifier.name AS verifiedBy,
      p.voided_by_user_id AS voidedByUserId,voider.name AS voidedBy,r.receipt_number AS receiptNumber
    FROM payments p LEFT JOIN receipts r ON r.payment_id=p.id LEFT JOIN users recorder ON recorder.id=p.created_by_user_id
    LEFT JOIN users verifier ON verifier.id=p.verified_by_user_id LEFT JOIN users voider ON voider.id=p.voided_by_user_id
    WHERE p.booking_id=? ORDER BY p.id DESC`);
  const invoices=bookings.map(b=>{
    const bPayments=paymentsStmt.all(b.id),paidCents=verifiedCentsForBooking(db,b.id);
    const totalCost=Number(b.totalAmount??(b.expectedNights*(b.roomPrice||0))),totalCents=totalCost===0?0n:decimalCents(totalCost),rawBalance=totalCents-paidCents;
    const category=p=>p.voidedAt||p.reversed?'voided':p.status;
    const totals=Object.fromEntries(['verified','pending','rejected','voided'].map(status=>{const rows=bPayments.filter(p=>category(p)===status);return [status,{count:rows.length,amount:Number(rows.reduce((n,p)=>n+decimalCents(p.amount),0n))/100}];}));
    return {id:b.id,roomNumber:b.roomNumber,roomType:b.roomType,expectedNights:b.expectedNights,roomPrice:b.roomPrice,
      totalCost,totalPaid:Number(paidCents)/100,balance:b.status==='cancelled'?0:Number(rawBalance)/100,
      outstanding:b.status==='cancelled'?0:Number(rawBalance>0n?rawBalance:0n)/100,overpayment:Number(rawBalance<0n?-rawBalance:0n)/100,
      status:b.status,checkInExpectedAt:b.checkInExpectedAt,checkedInAt:b.checkedInAt,checkedOutAt:b.checkedOutAt,
      paymentTotals:totals,payments:bPayments.map(p=>({...p,category:category(p)}))};
  });
  const outstandingBalance=Number(invoices.filter(inv=>['expected','checked-in'].includes(inv.status)).reduce((n,inv)=>n+BigInt(Math.round(inv.outstanding*100)),0n))/100;
  const closedOutstandingBalance=Number(invoices.filter(inv=>inv.status==='checked-out').reduce((n,inv)=>n+BigInt(Math.round(inv.outstanding*100)),0n))/100;
  const stays = bookings.filter(b => b.status === "checked-in" || b.status === "checked-out");
  const roomsStayed = [...new Set(stays.map(b => b.roomNumber))];
  const visitsCount = stays.length;
  
  // Receipts list (flattened payments across stays)
  const receipts = [];
  invoices.forEach(inv => {
    inv.payments.forEach(p => {
      receipts.push({
        id: p.id,
        status: p.status, receiptNumber: p.receiptNumber, voidedAt: p.voidedAt,
        amount: p.amount,
        method: p.method,
        paidAt: p.paidAt,
        bookingId: inv.id,
        roomNumber: inv.roomNumber
      });
    });
  });

  return res.json({
    client,
    stats: {
      visitsCount,
      roomsStayed,
      outstandingBalance,closedOutstandingBalance,outstandingScope:"active-bookings"
    },
    bookings,
    invoices,
    receipts
  });
});

// Update client details
clientRouter.put("/:id", (req,res,next)=>{
  if(customerTypesReady(db) && db.prepare("SELECT customer_type FROM clients WHERE id=?").get(Number(req.params.id))?.customer_type==='company') return res.status(409).json({message:'Company details are preserved. Select the existing company when booking additional guests.'});
  return next();
});
clientRouter.put("/:id", (req, res) => {
  const clientId = Number(req.params.id);
  const parsed = clientUpdateSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: parsed.error.issues?.[0]?.message || "Invalid client payload.",errors:parsed.error.format() });
  try { runInTransaction(() => {
    const client = db.prepare("SELECT * FROM clients WHERE id=?").get(clientId);
    if (!client) throw Object.assign(new Error("Client profile not found."),{status:404});
    if (client.customer_type==='company') throw Object.assign(new Error('Company details are preserved. Select the existing company when booking additional guests.'),{status:409});
    const data=parsed.data, has=key=>Object.hasOwn(data,key), patch={};
    // Only supplied fields can change; notes-only requests never rewrite identity.
    for(const key of Object.keys(data)) patch[key]=data[key] || null;
    if(!has('name') && (has('first_name') || has('surname'))) patch.name=`${data.first_name ?? client.first_name ?? ''} ${data.surname ?? client.surname ?? ''}`.trim() || client.name;
    if(has('contact_number') && !has('phone')) patch.phone=patch.contact_number;
    if(has('phone') && !has('contact_number')) patch.contact_number=patch.phone;
    if(has('physical_address') && !Object.hasOwn(client,'physical_address')) throw Object.assign(new Error('Customer address updates require approved customer schema activation.'),{status:503});
    if(patch.name && db.prepare("SELECT id FROM clients WHERE UPPER(name)=UPPER(?) AND id!=?").get(patch.name,clientId)) throw Object.assign(new Error("Client name already exists."),{status:400,errors:{first_name:{_errors:["Client name already exists."]},surname:{_errors:["Client name already exists."]}}});
    if(patch.name && patch.name!==client.name) {
      for(const booking of db.prepare('SELECT id FROM bookings WHERE client_id=?').all(clientId)) audit(req.user.sub,'update-booking','booking',booking.id,{clientId});
      db.prepare('UPDATE bookings SET guest_name=? WHERE client_id=?').run(patch.name,clientId);
    }
    const keys=Object.keys(patch); // Schema-allowlisted column names only.
    db.prepare(`UPDATE clients SET ${keys.map(key=>key+'=?').join(',')} WHERE id=?`).run(...keys.map(key=>patch[key]),clientId);
    audit(req.user.sub,'update-client','client',clientId,{});
  }); } catch(err) {return res.status(err.status||500).json({message:err.status?err.message:'Client update failed. No changes were committed.',...(err.errors?{errors:err.errors}:{})});}
  return res.json({ message: "Client details updated successfully." });
});

// Delete client profile
clientRouter.delete("/:id", requireRole(["manager"]), (req, res) => {
  const clientId = Number(req.params.id);
  const client = db.prepare("SELECT id, name FROM clients WHERE id = ?").get(clientId);
  if (!client) return res.status(404).json({ message: "Client profile not found." });

  if(customerTypesReady(db) && db.prepare('SELECT id FROM bookings WHERE company_id=? LIMIT 1').get(clientId)) return res.status(409).json({message:'This company is linked to historical bookings and must be preserved.'});
  // Prevent delete if active stays exist
  const activeBookings = db.prepare("SELECT COUNT(*) AS count FROM bookings WHERE client_id = ? AND cancelled_at IS NULL AND status IN ('expected', 'checked-in')").get(clientId).count;
  if (activeBookings > 0) {
    return res.status(400).json({ message: "Cannot delete client with active bookings or stays." });
  }
  if (db.prepare('SELECT id FROM bookings WHERE client_id=? LIMIT 1').get(clientId) || db.prepare('SELECT id FROM credit_exceptions WHERE client_id=? LIMIT 1').get(clientId))
    return res.status(409).json({message:'This customer is linked to historical bookings or financial records and must be preserved.'});

  runInTransaction(() => {
  const now = new Date().toISOString();
  db.prepare("DELETE FROM clients WHERE id = ?").run(clientId);

  db.prepare(
    "INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, details, created_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).run(req.user.sub, "delete-client", "client", clientId, "{}", now);

  });
  return res.json({ message: "Client profile deleted." });
});

app.use("/api/clients", clientRouter);
app.use("/api/admin", adminRouter);

app.use("/api",(_req,res)=>res.status(404).json({message:"API endpoint not found."}));
if (lan) {
  app.use("/assets",express.static(path.join(frontendDir,"assets"),{immutable:true,maxAge:"1y",fallthrough:false}));
  app.get(["/favicon.svg","/icons.svg"],(req,res)=>res.sendFile(path.join(frontendDir,path.basename(req.path))));
  app.get("/",(_req,res)=>res.set("Cache-Control","no-cache").sendFile(path.join(frontendDir,"index.html")));
}
app.use((err,req,res,next)=>{
  if(res.headersSent) return next(err);
  const status=Number.isInteger(err.status) && err.status>=400 && err.status<500 ? err.status : 500;
  if(status===500) log("request-error",{id:req.requestId || null,code:err.code || "UNEXPECTED"});
  res.status(status).json({message:status===500?"Operation failed. Contact the administrator.":status===404?"Not found.":"Invalid request."});
});

const listening=()=>log("listening",{host,port:env.PORT,scheme:tls?"https":"http",pid:process.pid});
const server=tls ? https.createServer(tls,app).listen(env.PORT,host,listening) : app.listen(env.PORT,host,listening);
server.on("error",error=>{log("listen-failed",{code:error.code || "UNEXPECTED"});process.exit(1);});
let stopping=false, stopPoll;
// HTTPS browsers may keep preconnected TLS sockets without an HTTP request.
// End only idle sockets; active responses finish before their connection ends.
const secureSockets=new Set(),secureRequests=new WeakMap();
server.on('secureConnection',socket=>{secureSockets.add(socket);socket.once('close',()=>secureSockets.delete(socket));});
server.prependListener('request',(req,res)=>{
 const socket=req.socket;if(!socket.encrypted)return;
 secureRequests.set(socket,(secureRequests.get(socket)||0)+1);let finished=false;
 const done=()=>{if(finished)return;finished=true;const count=Math.max(0,(secureRequests.get(socket)||1)-1);secureRequests.set(socket,count);if(stopping&&count===0)socket.end();};
 res.once('finish',done);res.once('close',done);
});
function shutdown(reason,requestId) {
  if(stopping) return;
  stopping=true; clearInterval(sessionSweep);clearInterval(stopPoll);
  log("shutdown-start",{reason});
  const deadline=setTimeout(()=>{log("shutdown-timeout");server.closeAllConnections();process.exit(1);},30000);
  deadline.unref();
  server.closeIdleConnections();
  for(const socket of secureSockets)if(!secureRequests.get(socket))socket.end();
  server.close(()=>{
    clearTimeout(deadline);
    try {closeDatabase();log("shutdown-complete",{requestId});}
    catch {log("shutdown-failed");process.exitCode=1;}
  });
}
for(const signal of ["SIGINT","SIGTERM"]) process.on(signal,()=>shutdown(signal));
if(stopFile) {
  stopPoll=setInterval(()=>{
    if(!fs.existsSync(stopFile))return;
    let requestId;
    try{
      const marker=JSON.parse(fs.readFileSync(stopFile,'utf8'));
      if(marker.purpose==='authorized-maintenance'&&typeof marker.requestId==='string'&&
         /^[a-f0-9-]{36}$/.test(marker.requestId))requestId=marker.requestId;
    }catch{/* A legacy or incomplete marker still requests a stop. */}
    shutdown("maintenance-marker",requestId);
  },1000);
  stopPoll.unref();
}
