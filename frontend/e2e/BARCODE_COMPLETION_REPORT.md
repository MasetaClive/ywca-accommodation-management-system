# Barcode room-key module completion — 6 November 2026

Status: SOFTWARE COMPLETE AND TESTED; OPERATIONAL ACTIVATION NOT PERFORMED.
Ready for a separately approved activation subject to its safety checks and
physical key/label/scanner validation. No known remaining software defects were
observed in the tested scope.

## Completed implementation

Existing architecture and random generation were reused. Keys remain 128-bit
cryptographically random values from randomBytes(16), rendered as exactly 40
numeric digits (including leading zeroes) and encoded as Code 128 C. Room numbers
are label text only. Manager generation and assignment remain one atomic action.

Managers can select a room, generate/assign a key, see its numeric value and SVG,
open a label-only print preview, request an authorized/audited print, replace or
revoke it, and inspect retained assignment/revocation and key activity history.
Replacement immediately invalidates the old value. A stale or revoked preview
cannot obtain print authorization. A print audit entry means a print REQUEST;
physical printer success is not asserted.

Matrons and managers can use manual entry or keyboard-wedge scanner input with
Enter in the existing selected-booking workflow. Exact 40-digit validation,
leading-zero preservation, focus restoration, pending/completed submission guards
and backend transactions prevent malformed or duplicate operations. Checkout
input remains read-only while server eligibility is pending; delayed-response
browser testing proves it cannot silently drop an early submitted scan.

Check-in retains authenticated current-role checks, selected booking/room
matching, saved interval overlap, room readiness, verified payment and authorized
credit checks. Checkout additionally rechecks the saved verified full balance or
existing credit exception before committing occupancy changes. Successful booking
updates, room cleaning state, legacy eligibility consumption and audit events
remain transactional. No payment, receipt or journal numbering logic changed.

Legacy checkout remains server-controlled. First activation atomically snapshots
consistent already-occupied bookings alongside the singleton activation marker.
Expected bookings are excluded; repeated startup cannot expand eligibility.
Consumption belongs to the original booking/room/actual check-in timestamp and
can happen once. Client flags and supplied timestamps cannot grant an exemption.

## Additive database readiness

The existing opt-in initializer remains the only activation path:
ACCOMMO_ENABLE_ROOM_KEYS_SCHEMA=1.

Existing tables/index are reused: room_key_barcodes, room_key_activation,
room_key_legacy_checkouts and one_active_room_key. Four additive triggers now
validate numeric format, freeze barcode/room identity, prevent revoked key
reactivation and prevent deletion/reuse of historical registry values:
room_key_format, room_key_identity_immutable, room_key_no_reactivate,
room_key_history_no_delete. Existing rows are not rewritten. Global UNIQUE(barcode)
and the partial room index continue to prevent duplicate assignments.

The manager-only POST /api/admin/room-key-barcodes/:roomId/print accepts the current
keyId, rejects stale labels and writes room-key-print-requested atomically.
Generation, assignment/replacement, revocation and printing requests are audited
with server timestamps, responsible staff and key IDs; raw barcodes are not
placed in audit details. Manager history includes the key activity events.

## Final automated results

| Suite | Passed | Failed |
|---|---:|---:|
| Existing backend list plus new barcode regressions | 90 | 0 |
| Frontend unit tests | 30 | 0 |
| Activated-barcode Playwright Chromium workflows | 4 | 0 |
| Ordinary reception Playwright workflows (barcode flag 0) | 14 | 0 |
| Production frontend build | PASS | 0 |

The backend run used --test-concurrency=2. An initial unbounded parallel run
caused one reception server startup timeout under simultaneous browser load;
that six-case suite passed alone and the complete bounded run passed 90/90.
The existing VM-based legacy dialog test was updated to bind the new real format
validator and use a genuine 40-digit synthetic value.

Backend coverage includes uniqueness, active assignment constraints, manager /
matron / unauthenticated permissions, print authorization and stale labels,
invalid and revoked keys, payment and readiness rules, concurrent check-in/out,
legacy snapshot and consumption, credit exceptions, rollback when audit writes
fail, preserved history and existing reception/payment/receipt/shift regressions.

Browser coverage includes actual manager generation/replacement/revocation and
history, Code 128 C SVG and readable numeric preview, isolated label-only print
media output, stubbed browser printing with audited authorization, matron manual
and Enter scanning, wrong-room rejection, repeated Enter, selected paid-booking
check-in/out, dirty-room/housekeeping status, management denial and legacy checkout.
The final label screenshot was visually inspected: bars, margins and human-readable
text are visible; the reception application is excluded from print layout.

## Defects fixed

- No server-authorized/audited print path; stale preview could print an old label.
- Print overlay inherited reception document layout, yielding off-viewport/blank
  preview and retained blank layout space. It now uses a body-level React portal
  and scoped print CSS; tests assert visible label and hidden reception root.
- Checkout could silently ignore Enter while its eligibility request was loading.
  The input now waits in read-only state and receives focus once eligible.
- Malformed scanner/manual input lacked exact frontend 40-digit feedback.
- Barcode checkout did not recheck a subsequently voided/insufficient balance.
- Revoked registry identity/history was not protected against mutation/reuse by
  database constraints beyond uniqueness. Additive guards now retain identities.

## Hardware-dependent checks still pending

A real printer, label stock, physical keys and USB scanner are not available.
Actual print resolution/scaling, quiet margins, readability/decoding, attachment,
durability and scanner firmware/prefix/Enter timing must be tested later.
Manual input and keyboard events are automated software tests, not hardware
certification. Generated test labels belong only to disposable fixtures and must
not be used as operational key labels.

## Operational preservation

All protected operational table counts and row fingerprints matched the initial
baseline. Database, WAL and SHM content hashes matched. Integrity_check returned
ok; foreign_key_check returned zero violations. Customers 5, bookings 5, payments
8, receipts 1, users 2, audit events 67 and login events 27 remain unchanged.
Protected configuration and startup-loader hashes are unchanged. The barcode
schema is absent, its flag remains 0, staff audit remains active and unrelated
migration flags remain 0. Firewall restrictions match the saved rules.
The operational backend was offline when this task began and remains offline;
it was not started, stopped or restarted. Both temporary test servers stopped.
Read-only SQLite access does not promise unchanged sidecar metadata timestamps.

## Activation and handover

Follow frontend/backend/ROOM_KEYS.md, including a new verified online backup,
occupied-booking consistency preflight, separately approved protected-loader guard
change and single atomic existing initializer. The protected loader currently
refuses the room-key flag deliberately; it was not changed here. Never manually
reconstruct migration SQL or auto-restore on activation failure. Confirm legacy
snapshot IDs and unchanged historical rows before issuing labels for new stays.
Dependency remediation and Sage/Pastel journal work were not performed.

## Files changed

- frontend/backend/src/room-keys.js
- frontend/backend/src/server.js
- frontend/backend/tests/room-keys.test.mjs
- frontend/backend/ROOM_KEYS.md
- frontend/src/RoomKeyManagement.jsx
- frontend/src/RoomKeyScanDialog.jsx
- frontend/src/roomKeyScan.js
- frontend/src/RoomKeys.css
- frontend/tests/room-key-scanning.test.mjs
- frontend/tests/legacy-checkout.test.mjs
- frontend/e2e/run.mjs
- frontend/e2e/verify-operational.mjs
- frontend/e2e/workflows.spec.mjs
- frontend/e2e/barcodes.spec.mjs (new)
- frontend/e2e/README.md
- frontend/playwright.config.mjs
- frontend/playwright.barcode.config.mjs (new)
- frontend/package.json (barcode E2E command)
- frontend/.gitignore (generated barcode browser report)
- This completion report (new).

Evidence: frontend/test-results/barcode-completion-verification.json,
frontend/test-results/barcode-e2e-results.json, frontend/test-results/e2e-results.json,
frontend/playwright-barcode-report/index.html. The final label preview is under
frontend/test-results/barcode-browser/barcodes-manager-generatio-1f432--replacement-and-revocation/code128-label-print-preview.png.
Failed-run screenshots/traces are retained under test-results/barcode-first-failures.

Reproduce: npm run test:e2e:barcodes and npm run test:e2e from frontend, using the
explicit schema-source and read-only operational fingerprint paths documented in
e2e/README.md. Test activation occurs only in a guarded synthetic temporary DB.
