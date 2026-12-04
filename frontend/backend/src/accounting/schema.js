// Opt-in only: deployment must explicitly approve this additive schema.
export function initializeAccountingSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS staff_shifts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      staff_user_id INTEGER NOT NULL REFERENCES users(id),
      started_at TEXT NOT NULL,
      ended_at TEXT,
      CHECK (ended_at IS NULL OR ended_at > started_at)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS one_active_shift_per_staff
      ON staff_shifts(staff_user_id) WHERE ended_at IS NULL;
    CREATE TABLE IF NOT EXISTS accounting_batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      shift_id INTEGER NOT NULL REFERENCES staff_shifts(id),
      product TEXT NOT NULL CHECK (product IN ('sage50','sage200')),
      status TEXT NOT NULL CHECK (status IN ('prepared','authorized','submitting','posted','failed','uncertain')),
      total_cents INTEGER NOT NULL,
      created_by_user_id INTEGER NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL,
      authorized_by_user_id INTEGER REFERENCES users(id),
      authorized_at TEXT,
      accounting_reference TEXT,
      error TEXT,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS accounting_payment_postings (
      payment_id INTEGER PRIMARY KEY REFERENCES payments(id),
      batch_id INTEGER NOT NULL REFERENCES accounting_batches(id),
      amount_cents INTEGER NOT NULL,
      method TEXT NOT NULL,
      payment_reference TEXT,
      status TEXT NOT NULL CHECK (status IN ('reserved','submitting','posted','failed','uncertain')),
      accounting_reference TEXT
    );
    CREATE TABLE IF NOT EXISTS accounting_batch_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id INTEGER NOT NULL REFERENCES accounting_batches(id),
      actor_user_id INTEGER NOT NULL REFERENCES users(id),
      status TEXT NOT NULL,
      details TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);
}

export function accountingSchemaReady(db) {
  return db.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type='table' AND name IN ('staff_shifts','accounting_batches','accounting_payment_postings','accounting_batch_events')").get().count === 4;
}

export function initializeJournalSchema(db) {
  if (!accountingSchemaReady(db)) throw new Error('Activate the existing accounting schema before shift journals.');
  db.exec(`CREATE TABLE IF NOT EXISTS accounting_shift_journals (
    shift_id INTEGER PRIMARY KEY REFERENCES staff_shifts(id),
    reference TEXT NOT NULL UNIQUE,
    batch_id INTEGER UNIQUE REFERENCES accounting_batches(id),
    status TEXT NOT NULL CHECK(status IN ('preparing','prepared','error')),
    snapshot_json TEXT,
    error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    approved_by_user_id INTEGER REFERENCES users(id),
    approved_at TEXT,
    approved_fingerprint TEXT
  );`);
}
export function journalSchemaReady(db) {
  return !!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='accounting_shift_journals'").get();
}
