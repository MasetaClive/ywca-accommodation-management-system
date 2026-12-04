# YWCA LAN Readiness Repair Report

3 December 2026 — Africa/Harare

**N01: FIXED. N02: FIXED. N03: FIXED. N04: FIXED — in the isolated development workspace only.**

Software is ready for owner manual retesting and separately approved target-network acceptance. This is **not** final Version 1 acceptance, operational activation, LAN deployment or release packaging. Actual DNS, certificates, Firewall, server startup and peripherals remain target-installation gates.

Workspace: `C:\Users\ceema\AppData\Local\YWCA-Development\ui-redesign-2026-11-18`. Preserved the original repaired candidate and all prior audit evidence under `lan-readiness-repairs/before`: **550 files**, verified against [BEFORE_MANIFEST.json](<C:/Users/ceema/AppData/Local/YWCA-Development/ui-redesign-2026-11-18/lan-readiness-repairs/BEFORE_MANIFEST.json>). The protected operational application/database/credentials and port 4000 were not accessed. No operational code/runtime, Scheduled Task, network, Firewall or certificate-store changes were made. The system runtime was not replaced.

## Individual repairs

| ID | Status | Before | Implemented and verified |
|---|---|---|---|
| N01 — runtime | **FIXED** | Node 22.22.2 embedded SQLite 3.51.2, within the documented WAL-reset affected range. | Qualified official portable **Node 22.23.5 x64** with **SQLite 3.54.1**, verified download SHA-256 and OpenJS Authenticode signature. Exact runtime pin in `.node-version`, package engines and `runtime-pin.json`; launcher, fresh initializer and SQLite maintenance commands fail closed on an unqualified runtime before disk DB access. Existing WAL, foreign keys, busy timeout and transactions retained. |
| N02 — production LAN launcher | **FIXED** | Protected release launcher rejected all non-loopback hosts. | Shared binding validation permits explicit RFC1918 IPv4 only in `lan` mode; rejects public/wildcard/link-local/hostname bindings. Local mode still accepts only 127.0.0.1/::1. Explicit installation config required; production config must be local/private, not published, redirected, synced or broadly readable. Manager/seed-password/JWT/export-only safeguards retained. |
| N03 — trusted HTTPS | **FIXED** | Direct TLS existed, but private HTTP overrides could allow insecure/nonfunctional browser operation; idle TLS connections could delay graceful stop. | Non-loopback production LAN requires TLS regardless of old HTTP overrides. Certificate/key paths, key match, validity dates and configured SAN hostname are checked before persistent DB opening. Actual production frontend and APIs were exercised from one HTTPS origin, with working secure-context UUIDs, payments and reconciliation. Idle TLS sockets now end gracefully; active HTTP responses drain before SQLite closes. |
| N04 — synchronization | **FIXED** | Other workstations retained stale availability; global Refresh did not refresh that interval. | Approximately 15-second visible Reception refresh, immediate local room-change follow-up, global Refresh, focus/visibility/online refresh. Coalesced requests, obsolete interval-response rejection, 8-second bounded background reads for dashboard/customer/availability, hidden/offline pause and 30/60/120-second failure backoff. Existing dates/customer/payment drafts/retry keys are retained; polling does not POST payments. Relevant customer/room/payment/shift/reconciliation read views also refresh. |

Editable administrative settings and explicit financial-report generation are deliberately not automatically overwritten/rerun. Customer detail/editor/notes drafts are not reinitialized by list refresh. End of Shift manual Refresh retains foreground error feedback; background reads are quiet. M05/M08/M09 session cancellation, edit-target and private-state protection remain in place.

## Qualified runtime and dependency evidence

- Node **v22.23.5**, **x64**, downloaded separately under the isolated development runtime directory. System Node was not replaced and no machine PATH/registry configuration changed.
- SQLite **3.54.1**, source ID **`2026-10-16 14:45:20 555e07ef33f69a0957d24d8e555b702464a131d6f1607f4c3c1e4551e8e6ca76`**, queried from the actual executable's in-memory database.
- The qualified version is newer than SQLite's WAL-reset fix in 3.51.3. No attempt was made to trigger corruption. [SQLite advisory](https://www.sqlite.org/wal.html#walresetbug).
- Official release index selected the latest Node 22 release available at qualification, **22.23.5**, marked as a security release. Node 22 remains in maintenance support until **30 April 2027**; review patch updates regularly and requalify a successor before EOL. [Node index](https://nodejs.org/dist/index.json), [Node support schedule](https://raw.githubusercontent.com/nodejs/Release/main/schedule.json).
- Archive checksum, executable hash/publisher and selection metadata: `SHASUMS256.txt`, `runtime-selection.json`, `runtime-verification.json`, `qualified-runtime.json` under this evidence directory.
- Separately approved targeted frontend development dependency remediation: **cross-spawn 7.0.6 → 7.1.2**, **minimatch 11.0.5 → 11.0.10**. Initial audit found one critical and one high package finding. Final frontend and backend audits both report **zero vulnerabilities**. No force fix, new package, removed lockfile package, major-version upgrade or unrelated dependency version change; exact changes in [dependency-changes.json](<C:/Users/ceema/AppData/Local/YWCA-Development/ui-redesign-2026-11-18/lan-readiness-repairs/dependency-changes.json>).

`npm audit` is package evidence, not a substitute for checking the SQLite compiled inside Node. Runtime guard probes use only `:memory:` before accessing an installation database.

## Network architecture and safeguards

**Staff browsers → one trusted HTTPS origin → existing Express backend serving production dist + /api → one server-owned local SQLite WAL database.** No workstation backend/database, database share, new realtime service, reverse proxy, importer or Sage integration was introduced. Development Vite remains loopback only and is not the LAN hosting mechanism.

The existing production launcher accepts an explicit absolute protected config, validates mode/binding/TLS/runtime/permissions, preserves inherited-config conflict detection, requires an existing database/active Manager, rejects known seed passwords and keeps accounting/journal initialization disabled in this release workflow. Private-LAN configuration ACLs permit the service/operator identity, SYSTEM and Administrators; tests proved a published or broadly readable config is rejected. Missing/invalid/wrong-key/expired/not-yet-valid/wrong-host certificates and invalid addresses fail closed. The synthetic invalid-config tests used a deliberately non-database file and proved rejection occurred before opening it.

`ACCOMMO_TLS_SERVER_NAME` is required for non-loopback direct TLS and must match a certificate SAN. TLS minimum remains 1.2. Trust is a client/server installation responsibility: startup validates the presented material, but cannot install a trusted issuer onto workstations. Local loopback development/staging HTTP remains intentionally possible; private LAN HTTP overrides cannot bypass the new requirement.

Production APIs/front end remain same-origin and use relative `/api`. No broad CORS or trust-proxy change was made. The API limiter remains **120 requests/minute per observed client IP**, unchanged. Direct TLS avoids proxy-IP aggregation; no proxy was configured.

## Multi-workstation verification

Used the actual production build served directly by the existing launcher on **127.0.0.1:4299**, accessed as **https://ywca-test.invalid:4299** through a **test-browser-only** hostname mapping. No real DNS/private NIC/Firewall configuration changed. TLS certificate trust used an ephemeral browser SPKI pin and a process-local Node test CA; `ignoreHTTPSErrors` remained false, no system-wide trust was changed, and temporary certificate keys/databases were removed after tests.

| Scenario | Result / evidence |
|---|---|
| Manager and two distinct Matron accounts in independent browser contexts | Successful concurrent sessions; real role restrictions retained. |
| Availability changes on another workstation | Both Matron views removed the newly reserved room during the bounded refresh period. |
| Conflicting simultaneous booking | **201/409**, one booking, existing backend transaction/conflict checks unchanged. |
| Concurrent payment retry | Two same-key POSTs returned the same payment; exactly one durable row. |
| Two Manager verification sessions | **200/400**, one verification/official receipt; Matron verification 403. |
| HTTPS payment and reconciliation | Real UI payment POST generated a secure UUID, remained pending, then was verified; Manager created the eligible supplementary allocation via existing UI after shift closure. No invented shift or accounting mapping. |
| Cross-workstation void | Matron cached a verified preview; independent Manager voided payment; final print revalidation rendered **VOIDED**. Receipt count/numbering retained. Printing was stubbed; no physical job. |
| Session isolation | Manager logout did not end another Manager session; M05–M09 browser scenarios also passed. |
| Network interruption | Explicit offline request failed safely; no logout or automatic payment submission; online reactivation refreshed data and retained drafts. |
| Stale interval responses / focus / manual Refresh | Real held responses were discarded after interval change; focus reads coalesced; global Refresh fetched the selected interval. |
| Graceful restart | Idle preconnected TLS socket ended gracefully; a deliberately partial HTTP request completed with its expected response; process exited normally, SQLite closed, business fingerprints matched after restart and unexpired sessions still worked. |
| Integrity/recovery | HTTPS fixture integrity **ok**, **0 foreign-key violations**, WAL retained. Independent WAL-safe backup and staged recovery checks passed. |

### Bounded representative workload

Three independent staff browser contexts ran for **90.1 seconds** after setup:

- **75 API requests**, **0 HTTP 429**, **0 HTTP 5xx**.
- Availability reads per workstation: **[6, 7, 5]**; maximum concurrent availability reads: **[1, 1, 1]**.
- Observed response-to-header latency: **p95 143 ms**, maximum **466 ms**. This is local fixture evidence, not a LAN capacity SLA.
- Unsaved customer name/surname, selected dates, amount and payment reference retained. The Matron holding the payment draft issued **zero POSTs** during the observation; duplicate payment tests were explicit actions in another session.
- Deterministic unit tests independently verify 15-second scheduling, no overlapping wakes, stop cleanup, hidden/offline pause, backoff cap and reset after success.

Evidence: [multi-workstation workload](<C:/Users/ceema/AppData/Local/YWCA-Development/ui-redesign-2026-11-18/lan-readiness-repairs/multi-workstation-load.json>), [HTTPS payment/reconciliation/restart](<C:/Users/ceema/AppData/Local/YWCA-Development/ui-redesign-2026-11-18/lan-readiness-repairs/https-payment-reconciliation.json>), [global/focus/stale refresh](<C:/Users/ceema/AppData/Local/YWCA-Development/ui-redesign-2026-11-18/lan-readiness-repairs/refresh-global-focus.json>), [HTTPS integrity](<C:/Users/ceema/AppData/Local/YWCA-Development/ui-redesign-2026-11-18/lan-readiness-repairs/https-integrity.json>).

These are software-simulated workstations on one Windows host. Actual multiple physical PCs, Wi-Fi/switch failures, long-duration/production-volume workload, cold Windows boot and real peripherals are not certified by these tests. Payment retry keys remain in-memory per live form/session: after an uncertain response followed by reload or another workstation, review actual payments before making a new attempt. No new exactly-once business policy was invented.

## Exact final tests

| Suite | Passed | Failed | Evidence under lan-readiness-repairs |
|---|---:|---:|---|
| Complete backend/integration (includes five new LAN/runtime/TLS/ACL tests) | **168** | 0 | `backend.log` |
| Complete frontend (includes four new bounded/manual refresh tests) | **55** | 0 | `frontend.log` |
| F01–F10 business-audit preservation | **26** | 0 | `f01-f10.log` |
| Backup/recovery/offline maintenance/evidence | **7** | 0 | `maintenance.log` |
| Production HTTPS N01–N04 scenarios | **3** | 0 | `https-browser.log`, `browser-results.json` |
| Existing reception/security/financial/shift browser workflows | **16** | 0 | `browser-existing.log` |
| Barcode software browser workflows | **4** | 0 | `browser-barcodes.log` |
| M01–M02 browser preservation | **3** | 0 | `browser-m01-m02.log` |
| F01/F03 browser preservation | **3** | 0 | `browser-f01-f10.log` |
| Approved Spacious Navy UI/responsive/role walkthrough | **1** | 0 | `browser-redesign.log` |
| M03–M09 browser preservation | **14** | 0 | `browser-m03-m09.log` |

**Browser total: 44 passed, 0 failed; one separate physical scanner case skipped because hardware acceptance was not performed.** Installer safety assertions: **23/23**. Committed-WAL backup/fingerprint preservation: **PASS**. Production Vite build: **PASS**, 88 modules. Frontend/backend dependency-tree checks: PASS. Final npm audits: **0/0 findings**. Runtime/helper syntax checks: PASS.

Commands used the portable Node 22.23.5 directory at the front of the **process-local** PATH. Evidence includes the standard npm test/build scripts, `node --test` business-audit/maintenance suites, `tools/installer-test.mjs`, `tools/wal-backup-test.mjs`, the existing `frontend/e2e/run.mjs` modes/configurations, `final-functional-repairs/run.mjs` and new `lan-readiness-repairs/run-https.mjs`.

[FINAL_TEST_RESULTS.json](<C:/Users/ceema/AppData/Local/YWCA-Development/ui-redesign-2026-11-18/lan-readiness-repairs/FINAL_TEST_RESULTS.json>) records the final matrix; [browser-suite-exits.json](<C:/Users/ceema/AppData/Local/YWCA-Development/ui-redesign-2026-11-18/lan-readiness-repairs/browser-suite-exits.json>) has zero exits for every browser group.

### Diagnosed failures retained during implementation

The first patched-runtime backend attempt hit the existing admission fixture's startup deadline; its unchanged focused 22-test rerun and subsequent complete 168-test runs passed. The exact cause of that one startup delay was not established; no health timeout/assertion was increased. Preserve target cold-start/host-health acceptance rather than infer it from warm test passes.

New HTTPS harness issues (print button label and Node-side test-host resolution) were corrected without disabling certificate validation. The restart scenario then exposed the idle TLS shutdown issue; the small server fix now explicitly drains active responses and ends idle TLS sockets, proven by the new regression. The barcode suite's post-checkout UI assertion raced deliberately paced background reads; it now awaits the actual checked-out dashboard response while retaining the 7-second modal, occupancy, cleaning and single-audit assertions. Full barcode rerun passed. Prior failed logs/traces are retained under `diagnostic-attempts`; failing reproductions are not counted as repair successes.

## Changed files

Exact reviewed before/after hashes: [REPAIR_FILE_MANIFEST.json](<C:/Users/ceema/AppData/Local/YWCA-Development/ui-redesign-2026-11-18/lan-readiness-repairs/REPAIR_FILE_MANIFEST.json>); review-only diff: [REPAIR_CHANGES.patch](<C:/Users/ceema/AppData/Local/YWCA-Development/ui-redesign-2026-11-18/lan-readiness-repairs/REPAIR_CHANGES.patch>). These are review evidence, not a final release package.

- Runtime: `.node-version`; `frontend/backend/src/runtime-pin.json`, `runtime-policy.js`; both package manifests/lockfiles (engine pin, new tests, approved targeted transitive security fixes).
- LAN/TLS: `frontend/backend/src/network-policy.js`, `tls-policy.js`, `protected-config.js`, `deployment.js`; `scripts/start-release.mjs`.
- Graceful TLS lifecycle: `frontend/backend/src/server.js` only the idle/active socket shutdown handling; booking/payment/receipt policies/routes unchanged.
- Runtime-safe database tooling: `frontend/backend/scripts/sqlite-maintenance.mjs`, `maintenance/initialize-fresh-release.mjs`.
- Refresh: `frontend/src/refreshLoop.js`, `useBoundedRefresh.js`, `App.jsx`, `EndOfShift.jsx`.
- Tests: `frontend/tests/bounded-refresh.test.mjs`; `frontend/backend/tests/lan-readiness.test.mjs`, `tests/helpers/tls-fixture.mjs`; `frontend/e2e/barcodes.spec.mjs` synchronization only; audit-only HTTPS runner/spec/control/evidence scripts under `lan-readiness-repairs`.
- Instructions/template: `YWCA_FINAL_INSTALLATION_GUIDE.md`, `profiles/installation.env.example`; isolated manual-review PID/runtime metadata in `profiles/manual-review-running.json`.
- Generated production build under `frontend/dist`; no packaging/deployment performed. Spacious Navy CSS and business policies preserved. **No database schema migration is required by N01–N04.**

## Windows installation and actual network requirements

Qualified on the existing **Windows 11 x64** host with Windows PowerShell **5.1**, current Edge and Node **22.23.5 x64**. Node provides SQLite directly; no SQLite service/ODBC/native npm SQLite build is required. Frontend build still uses its existing x64 Rolldown binding. No new server SDK, external database or browser plugin was introduced. Windows Server, ARM64, 32-bit and other browser/driver configurations are not newly qualified.

Use supported, patched Windows x64, protected local NTFS storage outside sync/network shares, a dedicated service/operator identity, stable time/Harare configuration and ample SSD/memory headroom. Recommend a dedicated modern 4-core/16-GB/SSD host and UPS; this is a planning recommendation, not a newly measured hardware minimum. Keep one backend/database and verified encrypted off-device backups.

Before real LAN activation, IT/owner must separately approve and verify:

1. Reserved private IP or managed static address and stable internal DNS; the IP must actually be assigned to the server's NIC.
2. Issued certificate/complete chain, matching DNS SAN, protected matching private key, workstation CA trust, expiry monitoring and renewal owner. No certificate-warning click-through or insecure browser flags in production.
3. Config in a separate protected directory with the service/operator, SYSTEM and Administrator ACLs. Stage a fresh database through the documented loopback-only initializer first; existing installations use their own separately approved migration plan. Then use explicit `lan` mode/private IPv4/TLS config and the qualified launcher. Do not create/reseed an existing database.
4. Narrow inbound Windows Firewall rule for the chosen HTTPS port/executable/interface and trusted staff subnets/Private-or-Domain profiles only. Do not expose Vite, SQLite shares, broad Node rules or public forwarding. No actual rule/config was changed here.
5. Exact pinned executable in startup/task/maintenance procedures, graceful maintenance with retry/relaunch control, cold boot/reboot recovery and healthy single-listener checks. No operational task, reboot or startup configuration was changed in this task.
6. Actual Manager/Matron PCs, production-sized data, intended workstation count, sustained use, network interruptions, uncertain-payment review, real scanner/receipt/label-printer drivers/media and independent backup recovery acceptance.

The installation guide documents configuration names including `ACCOMMO_TLS_CERT`, `ACCOMMO_TLS_KEY`, `ACCOMMO_TLS_SERVER_NAME`, explicit protected paths, private host, feature flags, trust/renewal and Firewall scope. Preserve existing credentials and installed schema activations during any later approved deployment; no automatic operational migration is authorized by this report.

## Restored manual-review application

**Browser: http://127.0.0.1:5231/**

Backend: `http://127.0.0.1:4231`. Backend PID **16240**, frontend PID **6864**, both bound exclusively to **127.0.0.1** and HTTP **200** at verification. They use the portable qualified runtime, not a changed system installation. Local development HTTP on loopback is intentional; production non-loopback HTTPS was tested separately.

Existing synthetic Manager and Matron credentials are unchanged (verified against installed synthetic hashes before/after). Reused the existing synthetic database; no profile regeneration/reset. A WAL-safe synthetic backup was independently verified before restoration. All **26 table counts/fingerprints**, environment hash and feature flags matched after startup; integrity **ok**, foreign-key violations **0**. All temporary test servers stopped. Evidence: `manual-review-before.json`, `manual-review-after.json`, `manual-review-preservation.json`, `manual-review-availability.json`. Only the isolated manual-review application remains running.

## Remaining acceptance / authorization

No remaining confirmed N01–N04 software failure in the final executed matrix. F01–F10, M01–M09, existing Manager/Matron permissions, receipts, barcode/legacy checkout, financial exports and accounting safeguards remain passing. G01–G11 stay deferred; no Sage/Pastel import/posting functionality was added.

**Still required:** owner manual acceptance of this exact candidate; separately approved real server/network/certificate/Firewall/startup setup; real hardware/driver and production-volume/long-duration/cold-boot/recovery acceptance. The 90-second local workload is bounded evidence, not a guarantee for every host or number of staff. No final release archive, operational runtime change, operational migration or deployment was performed.
