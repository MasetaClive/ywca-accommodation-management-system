import {lan} from "./deployment.js";
import {verifiedBackup} from "./sqlite-backup.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import bcrypt from "bcryptjs";

const __filename = fileURLToPath(import.meta.url);
const ROOT_DIR = path.resolve(path.dirname(__filename), "..");
const DATA_DIR = path.join(ROOT_DIR, "data");
const DB_PATH = process.env.ACCOMMO_DB_PATH
  ? path.resolve(process.env.ACCOMMO_DB_PATH)
  : path.join(DATA_DIR, "accommodation.db");

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

if (lan) {
  const probe=new DatabaseSync(DB_PATH,{readOnly:true});
  try {
    const users = probe.prepare("SELECT role,password_hash,is_disabled FROM users").all();
    if (!users.some(u=>u.role==="manager" && !u.is_disabled)) throw new Error("An active manager account is required.");
    if (users.some(u=>!u.is_disabled && bcrypt.compareSync("ChangeMe123!",u.password_hash))) throw new Error("Rotate active seed passwords before LAN startup.");
  } finally {probe.close();}
}
let dbInstance = new DatabaseSync(DB_PATH);
dbInstance.exec("PRAGMA busy_timeout = 5000");
dbInstance.exec("PRAGMA journal_mode = WAL");
dbInstance.exec("PRAGMA foreign_keys = ON");
export const backupDatabase = directory => verifiedBackup(dbInstance,directory);
export const closeDatabase = () => dbInstance.close();

export const db = new Proxy({}, {
  get(target, prop) {
    const val = dbInstance[prop];
    if (typeof val === 'function') {
      return val.bind(dbInstance);
    }
    return val;
  }
});

export function initializeDatabase(env) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('manager', 'matron')),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS rooms (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      number TEXT UNIQUE NOT NULL,
      bed_type TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('vacant', 'occupied', 'check-in expected', 'cleaning')),
      is_clean INTEGER NOT NULL DEFAULT 1,
      current_booking_id INTEGER
    );

    CREATE TABLE IF NOT EXISTS bookings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      room_id INTEGER NOT NULL,
      guest_name TEXT NOT NULL,
      source TEXT NOT NULL CHECK (source IN ('manual', 'online')),
      expected_nights INTEGER NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('expected', 'checked-in', 'checked-out')),
      check_in_expected_at TEXT NOT NULL,
      checked_in_at TEXT,
      checked_out_at TEXT,
      created_by_user_id INTEGER,
      created_at TEXT NOT NULL,
      FOREIGN KEY (room_id) REFERENCES rooms(id),
      FOREIGN KEY (created_by_user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      booking_id INTEGER NOT NULL,
      amount REAL NOT NULL,
      method TEXT NOT NULL,
      paid_at TEXT NOT NULL,
      created_by_user_id INTEGER,
      FOREIGN KEY (booking_id) REFERENCES bookings(id),
      FOREIGN KEY (created_by_user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor_user_id INTEGER NOT NULL,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id INTEGER,
      details TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (actor_user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS backup_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      filename TEXT NOT NULL,
      created_at TEXT NOT NULL,
      created_by_user_id INTEGER NOT NULL,
      FOREIGN KEY (created_by_user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS room_types (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT UNIQUE NOT NULL,
      price REAL NOT NULL
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS clients (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT UNIQUE NOT NULL,
      email TEXT,
      phone TEXT,
      notes TEXT,
      created_at TEXT NOT NULL
    );
  `);

  // Migration block for bookings client_id column
  try {
    db.exec("ALTER TABLE bookings ADD COLUMN client_id INTEGER REFERENCES clients(id)");
  } catch (e) {
    // Column already exists, ignore
  }

  // Populate client_id for old bookings
  const unlinked = db.prepare("SELECT id, guest_name, created_at FROM bookings WHERE client_id IS NULL").all();
  if (unlinked.length > 0) {
    const insertClient = db.prepare("INSERT OR IGNORE INTO clients (name, created_at) VALUES (?, ?)");
    const getClient = db.prepare("SELECT id FROM clients WHERE name = ?");
    const updateBooking = db.prepare("UPDATE bookings SET client_id = ? WHERE id = ?");
    
    runInTransaction(() => {
      unlinked.forEach((b) => {
        insertClient.run(b.guest_name, b.created_at);
        const client = getClient.get(b.guest_name);
        if (client) {
          updateBooking.run(client.id, b.id);
        }
      });
    });
  }

  // ---- P0 migrations (additive, preserve data) ----
  function addColumn(table, ddl) {
    try { db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`); } catch { /* exists */ }
  }
  addColumn("rooms", "is_under_maintenance INTEGER NOT NULL DEFAULT 0");
  addColumn("rooms", "maintenance_note TEXT");
  addColumn("bookings", "booking_number TEXT");
  // Nullable for legacy bookings: derive their planned end without rewriting history.
  addColumn("bookings", "check_out_expected_at TEXT");
  addColumn("bookings", "total_amount REAL");
  addColumn("bookings", "required_amount REAL");
  addColumn("bookings", "policy_snapshot TEXT");
  // Keep the original status CHECK and historical rows compatible.
  runInTransaction(() => {
    const columns = new Set(db.prepare("PRAGMA table_info(bookings)").all().map(column => column.name));
    if (!columns.has("cancelled_at")) db.exec("ALTER TABLE bookings ADD COLUMN cancelled_at TEXT");
    if (!columns.has("booking_revision")) db.exec("ALTER TABLE bookings ADD COLUMN booking_revision INTEGER NOT NULL DEFAULT 0");
  });
  runInTransaction(() => {
    const rooms = new Set(db.prepare("PRAGMA table_info(rooms)").all().map(column => column.name));
    if (!rooms.has("dormitory_bed_count"))
      db.exec("ALTER TABLE rooms ADD COLUMN dormitory_bed_count INTEGER CHECK (dormitory_bed_count BETWEEN 1 AND 100)");
    if (!rooms.has("dormitory_bed_price"))
      db.exec("ALTER TABLE rooms ADD COLUMN dormitory_bed_price REAL CHECK (dormitory_bed_price >= 0)");
    const bookings = new Set(db.prepare("PRAGMA table_info(bookings)").all().map(column => column.name));
    if (!bookings.has("bed_number"))
      db.exec("ALTER TABLE bookings ADD COLUMN bed_number INTEGER CHECK (bed_number > 0)");
    db.exec(`CREATE TABLE IF NOT EXISTS dormitory_bed_cleaning (
      room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
      bed_number INTEGER NOT NULL CHECK (bed_number > 0),
      PRIMARY KEY (room_id, bed_number)
    )`);
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_occupied_dormitory_bed ON bookings(room_id, bed_number)
      WHERE bed_number IS NOT NULL AND status='checked-in'`);
  });
  addColumn("payments", "status TEXT NOT NULL DEFAULT 'pending'");
  addColumn("payments", "verified_by_user_id INTEGER REFERENCES users(id)");
  addColumn("payments", "verified_at TEXT");
  addColumn("payments", "reference TEXT");
  addColumn("payments", "idempotency_key TEXT");
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_bookings_number ON bookings(booking_number)`);
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_idem ON payments(idempotency_key)`);
  db.exec(`CREATE TABLE IF NOT EXISTS credit_exceptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      booking_id INTEGER NOT NULL UNIQUE,
      client_id INTEGER,
      approved_by_user_id INTEGER NOT NULL,
      reason TEXT NOT NULL,
      amount_paid REAL NOT NULL,
      outstanding_balance REAL NOT NULL,
      requirement_snapshot TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (booking_id) REFERENCES bookings(id),
      FOREIGN KEY (approved_by_user_id) REFERENCES users(id)
    );`);
  // Additive revocation metadata preserves the original credit-exception evidence.
  addColumn("credit_exceptions", "revoked_at TEXT");
  addColumn("credit_exceptions", "revoked_by_user_id INTEGER REFERENCES users(id)");
  addColumn("credit_exceptions", "revocation_reason TEXT");
  // Backfill booking numbers for legacy rows
  const legacy = db.prepare("SELECT id, created_at FROM bookings WHERE booking_number IS NULL").all();
  if (legacy.length > 0) {
    const upd = db.prepare("UPDATE bookings SET booking_number = ? WHERE id = ?");
    runInTransaction(() => {
      legacy.forEach((b) => {
        const yr = (b.created_at || new Date().toISOString()).slice(0, 4);
        upd.run(`BKG-${yr}-${String(b.id).padStart(6, "0")}`, b.id);
      });
    });
  }
  // Backfill totals snapshots for legacy bookings (full-payment snapshot)
  try {
    db.exec(`UPDATE bookings SET total_amount = (
        SELECT bookings.expected_nights * COALESCE((SELECT price FROM room_types WHERE name = (SELECT bed_type FROM rooms WHERE id = bookings.room_id)), 0)
      ) WHERE total_amount IS NULL`);
    db.exec(`UPDATE bookings SET required_amount = total_amount WHERE required_amount IS NULL`);
    db.exec(`UPDATE bookings SET policy_snapshot = '{"mode":"full"}' WHERE policy_snapshot IS NULL`);
  } catch { /* best effort */ }

  // ---- YWCA stage migrations (additive, preserve data) ----
  function addColumn2(table, ddl) {
    try { db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`); } catch { /* exists */ }
  }
  addColumn2("clients", "first_name TEXT");
  addColumn2("clients", "surname TEXT");
  addColumn2("clients", "national_id TEXT");
  addColumn2("clients", "contact_number TEXT");
  addColumn2("clients", "nok_name TEXT");
  addColumn2("clients", "nok_contact TEXT");
  addColumn2("payments", "void_reason TEXT");
  addColumn2("payments", "voided_at TEXT");
  addColumn2("payments", "voided_by_user_id INTEGER");
  addColumn2("users", "is_disabled INTEGER NOT NULL DEFAULT 0");
  addColumn2("users", "disabled_at TEXT");
  addColumn2("users", "disabled_by_user_id INTEGER");
  db.exec(`CREATE TABLE IF NOT EXISTS receipts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      receipt_number TEXT UNIQUE NOT NULL,
      payment_id INTEGER NOT NULL UNIQUE,
      booking_id INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      created_by_user_id INTEGER,
      FOREIGN KEY (payment_id) REFERENCES payments(id),
      FOREIGN KEY (booking_id) REFERENCES bookings(id)
    );`);
  db.exec(`CREATE TABLE IF NOT EXISTS receipt_booking_snapshots (
      receipt_id INTEGER PRIMARY KEY REFERENCES receipts(id),
      booking_snapshot TEXT NOT NULL,
      created_at TEXT NOT NULL
    );`);
  db.exec(`CREATE TABLE IF NOT EXISTS payment_voids (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      payment_id INTEGER NOT NULL,
      reason TEXT NOT NULL,
      voided_by_user_id INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (payment_id) REFERENCES payments(id)
    );`);
  db.exec(`CREATE TABLE IF NOT EXISTS login_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      email TEXT,
      success INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );`);
  // Backfill split names where possible (preserve existing name)
  try {
    const typedClients = db.prepare("PRAGMA table_info(clients)").all().some(column => column.name === "customer_type");
    const rows = db.prepare("SELECT id, name FROM clients WHERE (first_name IS NULL OR surname IS NULL)" + (typedClients ? " AND customer_type <> 'company'" : "")).all();
    const upd = db.prepare("UPDATE clients SET first_name = ?, surname = ? WHERE id = ?");
    runInTransaction(() => {
      rows.forEach((r) => {
        const parts = String(r.name || "").trim().split(/\s+/);
        if (parts.length >= 2) upd.run(parts[0], parts.slice(1).join(" "), r.id);
        else if (parts.length === 1) upd.run(parts[0], "", r.id);
      });
    });
  } catch { /* best effort */ }

  seedUsers(env);
  seedRoomTypes();
  ensureStudentsType();
  seedRooms();
  seedSettings();
}

export function runInTransaction(fn) {
  try {
    db.exec("BEGIN IMMEDIATE");
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    try { db.exec("ROLLBACK"); } catch { /* ignore */ }
    throw error;
  }
}

function seedUsers(env) {
  const count = db.prepare("SELECT COUNT(*) AS count FROM users").get().count;
  if (count > 0) return;

  const now = new Date().toISOString();
  const insert = db.prepare(`
    INSERT INTO users (name, email, password_hash, role, created_at)
    VALUES (@name, @email, @password_hash, @role, @created_at)
  `);

  insert.run({
    name: "Manager Admin",
    email: env.ADMIN_EMAIL,
    password_hash: bcrypt.hashSync(env.ADMIN_PASSWORD, 10),
    role: "manager",
    created_at: now,
  });

  insert.run({
    name: "Matron Admin",
    email: env.MATRON_EMAIL,
    password_hash: bcrypt.hashSync(env.MATRON_PASSWORD, 10),
    role: "matron",
    created_at: now,
  });
}

function seedRooms() {
  const count = db.prepare("SELECT COUNT(*) AS count FROM rooms").get().count;
  if (count > 0) return;

  const insert = db.prepare(`
    INSERT INTO rooms (number, bed_type, status, is_clean, current_booking_id)
    VALUES (@number, @bed_type, @status, @is_clean, NULL)
  `);

  const seed = [
    { number: "101", bed_type: "single bed", status: "vacant", is_clean: 1 },
    { number: "102", bed_type: "double bed", status: "vacant", is_clean: 1 },
    { number: "103", bed_type: "2 single beds", status: "vacant", is_clean: 1 },
    { number: "104", bed_type: "dorm", status: "vacant", is_clean: 1 },
  ];
  runInTransaction(() => {
    seed.forEach((item) => insert.run(item));
  });
}

export function getDbPath() {
  return DB_PATH;
}

function seedRoomTypes() {
  const count = db.prepare("SELECT COUNT(*) AS count FROM room_types").get().count;
  if (count > 0) return;

  const insert = db.prepare("INSERT INTO room_types (name, price) VALUES (?, ?)");
  runInTransaction(() => {
    insert.run("single bed", 50.0);
    insert.run("double bed", 80.0);
    insert.run("2 single beds", 75.0);
    insert.run("dorm", 25.0);
  });
}

// Students uses the existing bed engine. Inherit an existing dorm profile price;
// never overwrite a custom Students profile or invent a new accommodation rate.
function ensureStudentsType() {
  runInTransaction(() => {
    if (db.prepare("SELECT 1 FROM room_types WHERE lower(trim(name)) = 'students'").get()) return;
    const dorm = db.prepare("SELECT price FROM room_types WHERE lower(trim(name)) IN ('dorm','dormitory') ORDER BY CASE WHEN lower(trim(name)) = 'dorm' THEN 0 ELSE 1 END, id LIMIT 1").get();
    if (dorm) db.prepare("INSERT INTO room_types (name, price) VALUES ('Students', ?)").run(dorm.price);
  });
}

function seedSettings() {
  const count = db.prepare("SELECT COUNT(*) AS count FROM settings").get().count;
  const up = db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
  if (count === 0) {
    const insert = db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)");
    runInTransaction(() => {
      insert.run("system_name", "Accommo System");
      insert.run("currency", "USD");
      insert.run("tax_rate", "0.0");
    });
  }
  // P0 policy defaults (do not overwrite manager-configured values)
  const ensure = (k, v) => { if (!db.prepare("SELECT value FROM settings WHERE key = ?").get(k)) up.run(k, v); };
  ensure("payment_policy_mode", "full");
  ensure("payment_deposit_percent", "50");
  ensure("payment_deposit_fixed", "0");
  ensure("accepted_methods", JSON.stringify(["cash", "card", "bank_transfer", "mobile_money"]));
}
