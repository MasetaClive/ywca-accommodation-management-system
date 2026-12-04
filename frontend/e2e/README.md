# Isolated browser tests

From frontend, install dependencies and Chromium once:

    npm install
    npx playwright install chromium

Set three explicit non-secret environment variables before `npm run test:e2e`:

- YWCA_OPERATIONAL_DB_PATH: operational database source for before/after
  fingerprints. Its DB/WAL/SHM files are read as bytes; SQLite opens only a
  disposable protected copy. No test API ever targets its backend.
- YWCA_VERIFIED_SCHEMA_DB: verified standalone SQLite backup. Only sqlite_master
  schema SQL is copied; no account, guest, payment or audit rows are copied.
- YWCA_VERIFICATION_ROOT: existing protected local directory outside OneDrive,
  accessible only to the authorized operator, SYSTEM and administrators. Temporary
  operational snapshots are verified and removed here; never use a shared folder.

The runner creates an OS-temporary database checked by the existing isolation
helper, seeds synthetic staff/customers/stays, and starts backend 127.0.0.1:4297
and frontend 127.0.0.1:5297. Vite uses a dedicated config with no port-4000 proxy.
Browser traffic is allowlisted to those two origins. API helpers accept relative
paths only. Test DB access fails closed outside the guarded temporary directory.
Operational production configuration is never loaded by the test processes.

Only staff-audit startup initialization is enabled in the browser fixture.
Barcode and accounting/journal initialization flags are 0. Existing accounting
schema is copied without data from the verified backup. Positive barcode/journal
regressions belong to the existing backend tests with their disposable fixtures;
no operational migration or integration activation is performed.

The synthetic pre-barcode occupied stay is created before test-server startup,
so checkout tests exercise the real fixed eligibility snapshot, not a bypass.
New check-ins are expected to fail closed while room-key schema is inactive.
Journal downloads likewise remain unavailable until separately approved schema
activation/configuration. Tests do not pretend those disabled features are live.

Reports: playwright-report/index.html, test-results/e2e-results.json.
Failed cases retain screenshot and trace under test-results/browser.
These artifacts contain synthetic guest data and synthetic authentication only;
never point this suite at the operational frontend or use real staff credentials.
Temp DBs are removed after the runner stops only its own child processes.
Operational logical fingerprints and physical DB/WAL/SHM hashes are recorded in
 test-results/operational-preservation.json. The runner does not open the source
 database through SQLite or claim that filesystem read metadata is unchanged.

Run existing backend regressions using `npm test` from frontend/backend, frontend
unit tests with `npm test` from frontend, and production build with `npm run build`.
No npm start command is used: the installed operational startup pair is untouched.

Browser requests are paced with a shared test-only request schedule below the
unchanged application rate limit. This includes retries/new Playwright workers.
The `test:e2e` runner forwards CLI options, e.g. `npm run test:e2e -- --grep customer`.

Readiness additionally requires the spawned backend's own listening event/PID and the spawned Vite server's URL. A healthy unrelated process on a test port cannot satisfy backend ownership. The browser fixture also rejects missing or unguarded DB paths before navigation.


After the browser run, `npm run test:e2e:verify` performs the read-only operational
integrity/schema/flags/health checks and checks preservation and test DB cleanup.
Keep YWCA_OPERATIONAL_DB_PATH and YWCA_VERIFICATION_ROOT set. It outputs only status,
counts and artifact paths.

Barcode-specific software tests: `npm run test:e2e:barcodes`. The barcode flag is
1 ONLY on the guarded test backend. The ordinary reception suite keeps it 0.
Reports are in playwright-barcode-report and test-results/barcode-e2e-results.json.
For a physical USB scanner, set `YWCA_PHYSICAL_SCAN=1` in addition to the three
isolation variables above, then run `npm run test:e2e:barcodes -- --grep "physical USB"`.
The test opens installed Chrome, assigns a synthetic key and displays its label
beside the focused input for a synthetic paid booking. Scan once without pressing
Enter to let the test detect the scanner's suffix. The result is saved in
`test-results/physical-scanner-results.json`. If the scanner cannot read a screen,
use a printout of `physical-test-label.png` from that same test run.

An operational backend that is already offline is left offline by either runner.
