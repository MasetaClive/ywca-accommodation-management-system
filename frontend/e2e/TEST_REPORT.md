# YWCA automated verification — 5 November 2026

Final result: 95 backend tests passed (88 application + 7 maintenance/security), 28 frontend tests passed, 14 Playwright
Chromium browser tests passed. Zero failures or skipped browser cases in the final
complete run. Production frontend build passed. Affected cases were also rerun
individually before the final complete browser run.

## Coverage

| Area | Executed coverage |
|---|---|
| Authentication / staff activity | Browser manager/matron login and logout, invalid credentials, expired/revoked sessions, manager-only navigation and APIs, actual Audit Logs rendering, employee/action filters and downloaded CSV. Existing backend tests additionally cover password resets, role/deactivation/session invalidation, last-manager guards, expiry and audit rollback. |
| Reception | Browser six-field customer validation and registration, automatic customer ID association, existing-customer reuse without duplicates, date/time validation, room selection/prices and persisted booking timestamps. Concurrent overlap and adjacent-boundary booking requests execute through the isolated browser origin. |
| Payments / receipts | Browser cash, ZIPIT and bank transfer; missing-reference rejection; pending status and NOT OFFICIAL acknowledgment overlay; manager verification and official receipt rendering. Backend and browser tests cover invalid payloads, payment idempotency and authorization. |
| Check-in / checkout | Browser payment-before-check-in enforcement and inactive-barcode 503 gate. Positive authorized barcode check-in is covered by existing backend disposable-fixture regressions. Browser legacy checkout uses a synthetic occupied stay with durable pre-start audit proof, then verifies cleaning/not-ready state, duplicate-checkout rejection and housekeeping completion. |
| Management / accounting | Browser manager staff creation, matron restrictions, explicit shift start/end, backend totals, batch preparation, cross-adapter duplicate reservation rejection, manager authorization, disabled real submission and disabled journal download. Existing isolated backend tests cover journal preparation/download, failed/uncertain posting and receipt regressions. |
| Security / isolation | Unauthorized APIs, invalid booking/payment payloads, no password hashes/signing secret in dashboard response, blocked operational browser origin, guarded DB paths including protected/legacy/UNC/traversal cases, verified test-server ownership, unchanged operational record fingerprints. |

## Defects diagnosed and corrected

All failures found during this task were test-harness assumptions/synchronization:

- Booking validation checks room selection before customer selection; assertions now follow that sequence and the actual six-field validation message.
- Payment recording opens its pending acknowledgment overlay. Tests now verify that it is pending/not official and close it before payment verification.
- Idempotent payment replay retains the existing HTTP 201 response. Tests assert the same payment ID and exactly one database row rather than assuming HTTP 200.
- Request bursts hit the existing application rate limiter. A shared test-only 700 ms request schedule keeps traffic below the unchanged limit.
- Tests now await login HTTP completion and the sign-in screen after logout before navigating or changing staff accounts.
- Browser setup fails before navigation for missing/unsafe test DB paths. Server readiness requires the spawned backend PID/listening event and the spawned Vite URL.

The additional credential-rotation/evidence Node regressions passed using disposable copies and synthetic keys. The interactive PowerShell maintenance-wrapper tests were not run because their offline-only guard correctly conflicts with the requirement to leave the operational backend running.

No application business logic, operational startup configuration, authorization,
payment, receipt, barcode or accounting rules were changed.

## Isolation and operational preservation

Browser backend: 127.0.0.1:4297. Browser frontend: 127.0.0.1:5297.
Only schema SQL is copied from an already verified SQLite backup into a new
OS-temporary database. All fixture account/customer/booking/payment/audit data is
synthetic. Browser test migration flags for room keys, posting and journals are 0;
existing accounting tables arrive as schema only. Staff audit is enabled only in
that temporary fixture. Existing backend regression suites manage their own
isolated schemas and never activate operational migrations.

The operational backend remains PID 16124 at 127.0.0.1:4000, health PASS.
Operational table fingerprints and DB/WAL/SHM content hashes match before/after.
Final integrity_check: ok; foreign_key_check: zero violations. Counts remain:
2 users, 5 customers, 5 bookings, 8 payments, 1 receipt, 67 audit events,
27 login events, 0 staff sessions, 0 shifts and 0 accounting batches.
Staff audit remains active. Other schema flags remain 0; no room key/journal
schema appeared. Firewall rule values are unchanged. No LAN deployment occurred.
The test servers stopped and the temporary test database was removed.
Read-only SQLite access does not guarantee unchanged sidecar timestamps.

## Readiness limits / outstanding requirements

- New reception check-ins currently require room-key schema activation. The
  browser test confirms an otherwise paid/eligible new booking fails closed with
  HTTP 503 while that schema is inactive. Activation and physical key assignment
  require a separate approved task; this suite adds no bypass.
- Automatic journal preparation/download remains inactive. Browser tests verify
  its 503 gate; positive journal behavior is covered only by isolated backend
  regressions. Pastel-compatible export still requires its approved configuration.
- npm audit reports 13 dependency findings: 7 high, 5 moderate, 1 low. Findings are
  saved for review; no automatic dependency upgrades or audit fixes were applied.

The tested registration, bookings, payments, receipts, staff audit, legacy checkout
and manual shift/batch workflows pass. This is not unrestricted reception readiness
because newly booked guests still cannot complete check-in in the current schema state.

## Changed files / artifacts

- package.json / package-lock.json: Playwright dependency and E2E/report/verification commands.
- .gitignore: exclude reports/traces and synthetic test session artifacts.
- playwright.config.mjs: Chromium, failure screenshots/traces, machine/HTML reports.
- vite.e2e.config.mjs: exclusive test proxy and loopback ports.
- e2e/run.mjs: schema-only fixture, isolated processes, ownership/readiness, preservation and cleanup.
- e2e/fixtures.mjs: origin/DB guards, API helper, request pacing, login synchronization.
- e2e/workflows.spec.mjs: 14 browser workflows.
- e2e/verify-operational.mjs: read-only final operational verification.
- tests/e2e-isolation.test.mjs: fail-closed DB guard regression.
- e2e/README.md and this report: reproduction and results.

Final reports: ../playwright-report/index.html, ../test-results/e2e-results.json,
../test-results/operational-verification.json. Prior failure screenshots/traces
are preserved under ../test-results/first-run-failures through fourth-run-failures.
All browser artifacts contain synthetic data and disposable credentials only.

Reproduction instructions are in README.md. Use npm run test:e2e with explicit
YWCA_OPERATIONAL_DB_PATH and YWCA_VERIFIED_SCHEMA_DB, then npm run test:e2e:verify.

