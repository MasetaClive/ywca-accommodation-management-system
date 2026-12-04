# YWCA Production Readiness and CI/CD Report

4 December 2026 — Africa/Harare. Investigation and implementation planning only.

## Decision and scope

**NOT READY for a professional Version 1 production release; ready for the controlled production-engineering work below.** Functional repairs are preserved. F01–F10, M01–M09 and N01–N04 are accepted as repaired according to the latest isolated qualification evidence. G01–G11 remain deferred. No Sage/Pastel work is proposed.

Canonical candidate: `C:\Users\ceema\AppData\Local\YWCA-Development\ui-redesign-2026-11-18`. Paths below are relative to it unless marked Original. Original project: `C:\Users\ceema\OneDrive\Documents\accommo system`.

Read first: `YWCA_LAN_READINESS_REPAIR_REPORT.md`. Inspected Git metadata, application/launcher/maintenance source, package scripts, test harnesses, configuration templates, installation guides and release tooling. `lan-readiness-repairs/FINAL_TEST_RESULTS.json` and `browser-suite-exits.json` record 168 backend, 55 frontend, 44 browser, 26 business and 7 maintenance tests passed, 23 installer assertions, successful WAL backup/build and zero dependency audit findings. One physical-device browser test is intentionally skipped. These are existing qualification results, not newly executed tests or audits. This assessment did not needlessly rerun them; CI must reproduce them against the release commit.

No operational database was opened, operational API/session exercised, task/configuration/credentials changed, or application code modified. Original database filenames were inventoried without SQLite content access. No commit, push, repository setting change, workflow implementation, package or deployment occurred. Only this report was written. Current operational installation status is not re-certified here.

## 1. Repository assessment

| Requirement | Status | Evidence / consequence |
|---|---|---|
| Original Git repository | MISSING | Original root and its frontend directory are not Git worktrees. |
| Latest local repository | PARTIAL | Non-bare worktree on unborn `ui/approved-redesign-2026-11-18`; zero tracked files and zero commits. Application and repair files are untracked. |
| Earlier isolated branches/history | PARTIAL | Siblings release-2026-11-17 and repair-2026-11-17 have named unborn development/repair branches, not usable repair commit ancestry. |
| Latest repairs represented in Git | MISSING | F/M/N source exists on disk and in manifests/patches, not commits. Preserve that provenance when creating an approved sanitized initial snapshot. |
| Local object/history inspection | IMPLEMENTED | Latest `git count-objects -v`: zero loose objects/packs. Read-only fsck found no objects/history; HEAD unborn. No local tracked exposure was found. This says nothing about unknown repositories. |
| GitHub remote | MISSING | No configured remote in inspected candidate repositories. No authoritative GitHub owner/repository can be inferred. |
| Visibility, branch protection, required checks, GitHub releases/packages | NOT VERIFIED | No identified remote to inspect. Owner must identify authoritative repository and access. Do not infer private visibility or absence of an independently existing GitHub repository. |
| Tags and release commits | MISSING | No local refs/tags/commits. Filesystem candidate ZIPs/manifests are not GitHub releases. |
| Actions workflows | MISSING | No candidate `.github/workflows` files. |

Restricted-context Git initially failed to access this outside-root directory correctly. Authorized read-only revalidation confirmed core.bare=false, correct worktree and many untracked files. Earlier empty output must not be interpreted as a clean committed tree.

Before a future authorized commit, preserve candidate/manifests privately, review the proposed tracked-file list, and import sanitized source, locks, required tests and safe documentation only. Never `git add .` in the Original project. No remote/repository creation or commit is authorized by this assessment.

## 2. Repository security

| Material/control | Status | Finding and handling |
|---|---|---|
| Real DB/WAL/SHM/backups in Git | NOT VERIFIED remotely; none tracked locally | Empty candidate object store contains no files/history. Unknown remotes cannot be certified. |
| Sensitive Original artifacts | PARTIAL protection | Filename inventory confirmed `frontend/backend/.env` and three historical DB families under `frontend/backend/data`: accommodation.pre-p0-backup.db, accommodation.pre-p0f-backup.db, accommodation.pre-ywca-backup.db, each with WAL/SHM filenames. Never upload/package them. Contents were not opened. Do not delete incident/data evidence under this task. |
| Candidate generated credentials/logs | PARTIAL | Bounded scan excluding dependencies/dist/preserved before trees/browser results found 92 log/generated sensitive-name candidates; the non-log match was `profiles/development.generated.json`, synthetic profile material. Required tests also contain synthetic credentials. Do not publish generated profiles, trace tokens or complete workspace archives. |
| Staff credentials / JWT / historical logs | PARTIAL | Production uses external protected config; actual credential validity was not tested. Legacy evidence may contain formerly used seed credentials. No secret values were displayed. Full legacy/archived content scanning remains necessary before publication. |
| TLS keys/vaults | PARTIAL | Bounded text scan of candidate JS/MJS/JSON/env/PS1 found no PEM private-key literals. This is not an exhaustive binary/archive scan. No vault was read. |
| Customer exports / sensitive logs | PARTIAL | Report/CSV/trace/archive provenance must be reviewed before upload. Some test evidence is synthetic; that does not make an entire audit tree safe. |
| Candidate ignore coverage | PARTIAL | Root .gitignore covers node_modules/dist, *.db*, *.sqlite*, env variants except .env.example, root evidence/artifacts, test-results/Playwright output and generated profiles. Git confirmed env/WAL/profile examples ignored. |
| Confirmed ignore gaps | MISSING | `tls/server.key`, `reports/customers.csv`, `lan-readiness-repairs/backend.log` test paths are not ignored. Add sensitive key bundles/vaults, operational logs, backup archives, exports and generated-secret JSON rules with reviewed template/fixture exceptions. Do not blanket-ignore required regression source currently in audit directories. |
| Original ignore coverage | PARTIAL | Original frontend ignore is mainly Vite/editor/log rules; lacks candidate DB/env protections. Unsuitable publication boundary. |
| Automated secret checks | MISSING | Need redacted full-content/staged-index/history scans, archive review, sensitive-file deny rules and a justified synthetic fixture allowlist. Ignore rules never remove already tracked secrets. |

**Exposure conclusion:** local sensitive artifacts confirmed; no committed exposure confirmed in the inspected empty repository. Unknown GitHub repositories, arbitrary archives and complete legacy logs remain NOT VERIFIED. Before publication, run a redacted full-content/entropy/known-secret scan and staged-file review. If actual published secrets are found, obtain approval for rotation and evidence-preserving history remediation; deleting a current file is insufficient. No rotation or cleanup is performed here.

## 3. Existing production engineering

| Requirement | Status | Existing functionality / remaining work |
|---|---|---|
| N01 runtime | IMPLEMENTED | .node-version, package engines, src/runtime-pin.json and runtime-policy.js pin Node 22.23.5 x64 / embedded SQLite 3.54.1; launcher/initializer/maintenance fail closed before persistent DB access on wrong runtime. Do not reopen N01. |
| N02 LAN launch | IMPLEMENTED | scripts/start-release.mjs and shared binding/config policies: explicit protected config, private IPv4 LAN, loopback local mode, existing DB and secure staff/JWT guards. |
| N03 HTTPS | IMPLEMENTED | TLS key/certificate match, dates/SAN, validation before persistent DB open; same-origin HTTPS and idle-TLS graceful-shutdown regression. Actual target DNS/trust/cert provisioning remains NOT VERIFIED. |
| N04 synchronization | IMPLEMENTED | Periodic/focus/online refresh, bounded/backoff reads, stale response protection and preserved drafts. Target LAN acceptance remains. |
| Frontend/API hosting | IMPLEMENTED | Production dist served through Express, relative API routing and one trusted origin. Vite is development-only. Browser clients need no Node/database installation. |
| Production configuration | IMPLEMENTED | External absolute config/storage paths, protected ACL validation, binding/runtime/TLS/export-only/seed guards and inherited-setting conflict detection. Actual secrets never belong in a release or CI. |
| Runtime lifecycle | PARTIAL | Exact qualification evidence exists. Schedule patch review and successor qualification before documented 30 April 2027 support-review deadline. No floating CI/runtime upgrades. |
| Fresh Windows installation | PARTIAL | maintenance/initialize-fresh-release.mjs, Initialize-Fresh.ps1 and installation guide; masked setup, role/security checks, no business fixtures, refuses existing DB. 23 safety assertions are not an MSI or full unattended OS installation qualification. |
| Uninstallation | MISSING | No integrated safe uninstall found. Later procedure should remove only owned application/task/rules after approval and retain DB/backups/config/evidence by default. |
| Startup without interactive login | PARTIAL | Original frontend/deploy/windows/Register-YwcaTask.ps1 exists: AtStartup, S4U limited account, IgnoreNew, retry settings, explicit working directory and no task overwrite. Latest candidate lacks that directory. Adapt this helper to pinned runtime + start-release.mjs --config; do not ship older .env/run-lan wiring unchanged. Final host latest-package Session 0/retry acceptance unproven. |
| Dedicated server mode | PARTIAL | Central HTTPS/local-WAL architecture and protected NTFS/restricted account/UPS guidance exist; target installation acceptance pending. |
| Manager PC server + workstation | PARTIAL | Same central backend plus browser at the same trusted hostname. Needs no-login startup, no sleep while serving, resource headroom and maintenance policy. Powering off this PC interrupts all workstations. No extra database/backend. |
| Health monitoring | PARTIAL | /api/health queries rooms and returns ok/503. Original Test-YwcaHealth.ps1 exists. No integrated scheduled alert/escalation/trend mechanism found in candidate. Preserve 4000 ms deployment gate; do not silently replace it with older helper's 5-second timeout. |
| Structured logs | IMPLEMENTED | src/deployment.js JSON stdout and daily ywca-YYYY-MM-DD.ndjson; generic write failure. Durable business audit is separate. |
| Log rotation/retention | PARTIAL | Daily segmentation exists; size/age limits and alert wiring absent. Synchronous append can be sensitive to disk pressure; no new demonstrated application defect is claimed from that alone. Preserve incident evidence separately. |
| SQLite online backup | IMPLEMENTED | src/sqlite-backup.js and scripts/sqlite-maintenance.mjs: committed-WAL consistent backup, integrity/FK verification, protected local NTFS destination and independent recovery staging. tools/wal-backup-test.mjs regression exists. |
| Backup scheduling/retention | MISSING | Manual/maintenance mechanisms and guidance exist; no packaged automatic schedule, enforced retention or backup-age alert found. Reuse online backup primitive; never copy only a live .db. |
| Off-device backups | PARTIAL | Documented need, not an integrated/qualified encrypted replication/custody/restore process. Local protected backup alone does not survive host loss. Keep live DB off SMB/OneDrive. |
| Recovery | PARTIAL | Verified staging/recovery tools and state-aware written rollback; synthetic recovery evidence. Target-host independent restore drill, keys and measured RPO/RTO NOT VERIFIED. |
| Disk/resource monitoring | MISSING | Prior diagnostics exist; continuous free-space/RAM/paging/backup-age alerts absent. Sustained host acceptance important given earlier pressure. |
| Version identification | PARTIAL | Backend 1.0.0, frontend 0.0.0, old date manifests and exact runtime pin; health exposes only status. Missing reliable installed release/commit chain in support diagnostics. |
| Migration safety | PARTIAL | Additive flags, explicit initializer, migration tests and protected backups exist. Need versioned schema compatibility ledger and per-release migration plan. Fresh initialization must never replace upgrade; do not activate flags opportunistically. |
| Update / rollback | PARTIAL | DEPLOYMENT-AND-ROLLBACK.md and installation guide cover preserved release/config/task, online backup, graceful maintenance and state-aware rollback. No current qualified integrated updater. No destructive automatic database restore over newer transactions. |
| TLS lifecycle | PARTIAL | Strong validation exists; target trust distribution, renewal owner, expiry alerts and renewal drill remain. No private keys in package, no browser verification bypass. |
| Firewall/network | PARTIAL | Private binding and guidance exist; stable DNS/DHCP reservation and trusted-subnet-only HTTPS rules required. Actual target settings NOT VERIFIED and unchanged. |
| Documentation | PARTIAL | Substantial guides exist. Original LAN guide still references Node 22.22.2 and older launcher/HTTP options; old release docs use obsolete versions/counts. Reconcile into one authoritative versioned set. |
| Release packager | PARTIAL — BLOCKER | tools/finalize-release.py hardcodes sibling release-2026-11-17, old counts 158/45, runtime22.22.2 and dated rc.1; copies docs back to Original. Whitelist omits newer runtime/TLS assets. Do not run unchanged. Use immutable candidate manifest and machine-readable results, then verify complete extracted package. |

The two deployment modes share business code and one server-owned SQLite WAL database. Choose supported Windows x64 host, adequate RAM/disk under realistic workload, stable hostname/IP, restricted unattended identity, trusted HTTPS and backup responsibility. No client-side database, database share or new realtime service is needed.

## 4. Repository-specific GitHub Actions plan

Proposed only: `.github/workflows/quality.yml`, `security.yml`, `release.yml`; orchestration under tools/ci after approval. No workflow files were created.

Use **GitHub-hosted windows-2025 x64**, never the operational computer, and avoid mutable windows-latest. Optional windows-2022 lane only if that platform is actually supported/accepted. Record runner image version because images evolve. [GitHub runner reference](https://docs.github.com/en/actions/reference/runners/github-hosted-runners).

Install exact **Node22.23.5 x64**; assert process.version/arch and in-memory SQLite3.54.1 before disk tests. Use qualification checksum/publisher evidence. Fail if unavailable, never substitute latest Node. Run npm ci separately in frontend and frontend/backend using existing lockfiles. Cache npm download cache keyed by runtime/OS/locks, not databases/config/node_modules. Discover OpenSSL via YWCA_TEST_OPENSSL for HTTPS fixtures; do not depend on the developer's absolute Git/OpenSSL path.

| Required check | Existing command / coverage | CI qualification |
|---|---|---|
| repository-security | Redacted secret/file scan, tracked index and reachable history | No DB/sidecars/config/private keys/vault/customer outputs in repository or artifacts; justified synthetic-fixture allowlist. Never print secret matches. |
| backend | In frontend/backend: npm ci; npm test | Existing explicit list includes barcode, legacy checkout, staff audit, company, admission, reconciliation, M financial/final-outstanding and LAN-readiness. Latest168 passed. Check exit codes and suite discovery, not count strings alone. |
| frontend | In frontend: npm ci; npm test; npm run build | Latest55 passed. Preserve validation/date/role/synchronization tests. No current lint pass claimed: qualify lint before making it required. |
| business-regressions | node --test --test-concurrency=1 business-audit/business-logic-audit.test.mjs business-audit/related-edges.test.mjs business-audit/legacy-edits.test.mjs business-audit/fresh-credentials-audit.test.mjs | 26 F01–F10 regressions. Keep these sources when sanitizing audit directories. |
| windows-maintenance | node --test --test-concurrency=1 frontend/backend/tests/credential-rotation.test.mjs frontend/backend/tests/evidence-archive.test.mjs; node tools/installer-test.mjs; node tools/wal-backup-test.mjs | 7 maintenance tests,23 installer assertions,WAL consistency/recovery. Parse PS1 through Windows PowerShell5.1 parser. Later add disposable install/uninstall/task/retry tests for approved scripts; no operational setup execution. |
| browser | Seven existing harness commands below |44 passes, exactly one documented physical-device skip; synthetic only. Preserve rate-limit-aware pacing and real dist HTTPS tests. |
| database-safety | Existing backend concurrency/transaction/migration tests + WAL tool + N multi-workstation/HTTPS tests | Reservation conflict, payment idempotency/verification, atomic rollback, FK/integrity, additive upgrades, legacy eligibility and restart fingerprints. Identify constituent test results; overlapping tests are not a new independent suite. |
| dependency-audits | npm audit --json in both roots after npm ci | Existing evidence0. Fail new findings pending review; no force upgrades/suppression. Registry failure is not pass. Add weekly scheduled audit. |
| release-package-verification | Corrected packager + extracted-package synthetic smoke | Complete whitelist/hash/runtime/static assets, fresh install, synthetic upgrade, startup/drain/restart/recovery and no data/secrets. Current finalizer cannot satisfy this check. |
| quality-gate | Aggregate all mandatory results |Stable required check; missing/skipped/cancelled mandatory jobs fail. Path filters must not bypass required checks. |

Browser commands from candidate root:

```text
node frontend/e2e/run.mjs
node frontend/e2e/run.mjs --barcodes
node frontend/e2e/run.mjs --config=../manual-acceptance-repairs/playwright.config.mjs
node frontend/e2e/run.mjs --config=../business-audit/playwright.audit.config.mjs
node frontend/e2e/run.mjs --room-keys --config=../ui-redesign/playwright.ui.config.mjs
node final-functional-repairs/run.mjs
node lan-readiness-repairs/run-https.mjs
```

Existing suites select Microsoft Edge channel msedge. Verify channel availability and lockfile Playwright compatibility on runner; install matching browser if necessary. Run harnesses sequentially within a job or on separate hosted jobs; fixed test ports conflict if parallel scripts share a machine. [Playwright CI guidance](https://playwright.dev/docs/ci).

Retain N tests for wrong-runtime rejection before disk DB open, private/loopback binding, protected config, trusted same-origin HTTPS/secure browser context, SAN/key/date failures, HTTPS payment/reconciliation, multi-client/stale refresh/offline/backoff, pending-request draining, idle TLS completion and restart business fingerprints. N01–N04 are not reopened or reimplemented.

### Isolation and workflow security

- CI must never access C:\YWCA-Secure, operational port4000/URLs, OneDrive DBs or real settings. Fresh synthetic DBs under run-owned local temp, random synthetic credentials, clear inherited ACCOMMO/JWT env. Existing isolation guards are reused.
- Refuse paths outside the run's temp root and endpoints outside declared loopback test ports before write tests. Assert FK/integrity and cleanup owned listeners. Never kill unrelated Node processes.
- Temporary test TLS trust stays inside fixture process/browser, not system store. No real certificates, production keys or trust bypass in production code.
- Existing tools write evidence/results directories. CI wrapper must initialize output paths and upload only sanitized result summaries. Screenshots/traces only from proven synthetic tests, limited retention/access; no whole workspace/archive upload.
- PR workflow uses pull_request, not privileged execution of untrusted PR code via pull_request_target. Default permissions contents:read, no production secrets. Cancel superseded PR runs, bound job timeouts and always clean up owned servers.
- Pin Actions to reviewed full commit SHAs or a supported reviewed workflow dependency lockfile; review workflow changes separately. [GitHub secure-use guidance](https://docs.github.com/en/actions/reference/security/secure-use).
- CI is a quality gate, not a remote operational deployment mechanism. No production host self-hosted runner.

## 5. Branch protection and controlled release

The existing branch names are labels on empty repositories, not a merge structure. After separately authorized sanitization/import:

1. feature/* and fix/* branch from dev, PR to dev with required quality-gate.
2. dev to staging PR freezes an exact candidate commit; full Windows/browser/package verification and manual acceptance.
3. staging to main PR promotes only the accepted release; validate actual merge commit. Hotfix from main must be merged back to dev/staging.
4. Immutable version tags v1.0.0/v1.0.1 identify accepted main commits. Restrict tag creation/deletion and release workflow modification.

Recommended protections: no direct/force pushes or branch deletion, required PR, resolved discussions, current passing named checks, package verification on staging/main, workflow/financial/auth/migration CODEOWNERS review. Define a consistent merge strategy. Arrange an independent technical release reviewer where possible; do not assume a sole owner can satisfy a two-person policy without an actual reviewer.

Recommend private repository. Visibility, actual subscription and protection availability are NOT VERIFIED. In particular, required environment reviewers for private repositories are not available on every GitHub plan. Verify availability before relying on that gate. If unavailable, use owner-restricted manual dispatch plus protected PR/tag and documented external approval; do not claim equivalent enforced independent review. [GitHub environments](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments). No settings were changed.

### Manually authorized release workflow

Use workflow_dispatch selecting immutable accepted main SHA/version, or protected v* tag plus an available enforced approval gate. Check actor/ref, commit ancestry and all checks for that exact SHA. Fresh checkout/build, no reuse of developer paths or stale test evidence. Only final publishing job gets contents:write. Publish draft for final owner authorization. Never connect GitHub to the YWCA host.

Release outputs:

- YWCA-<version>-windows-x64.zip: approved source/runtime assets and built frontend; qualified portable runtime; locked dependencies or separately verified offline dependency payload; fresh-install/upgrade/support scripts and documentation. Include licenses. Whitelist files; never ZIP the workspace.
- RELEASE_MANIFEST.json: semantic version, immutable Git SHA, schema compatibility and approved migration delta, config-template version, file sizes/SHA-256, runtime/archive/publisher metadata and check IDs. No actual config/secrets.
- SHA256SUMS.txt; qualification summary; installation, update, safe uninstall and recovery guides; release notes and deferred-scope statement.
- Verify every extracted entry against manifest, reject unexpected files and run package smoke/install/upgrade/recovery tests. Include all N runtime/TLS policy modules/JSON; current finalizer whitelist is incomplete.
- Current npm-ci-on-target approach needs package access. A truly offline installation needs clean verified dependency/runtime payload prepared during build, not silent install-time downloads. Qualify it separately without shipping arbitrary developer node_modules.
- Consider package signing with approved certificate/custodian; checksums establish integrity, not publisher authenticity. Production TLS private keys are never release-signing material.

GitHub does not install on the YWCA computer, invoke its task, store its credentials, upload its backups or access its LAN. Human-authorized local maintenance is the only installation path.

## 6. Windows installation and operational acceptance

Reuse existing initializer, backup/staging, config/TLS guards and maintenance support. Adapt Original Windows task helper to the current pinned launcher, keeping startup separate from DB initialization. Qualify S4U account/file access and retry behavior; do not assume off-device network access. Encrypted off-device replication may need a separately authorized identity with access to backups only.

Disposable target rehearsal must prove fresh install, reboot/no-login startup, one instance, bounded retries, trusted HTTPS from two clients, role permissions, concurrent writes, graceful maintenance/no relaunch, approved additive upgrade, state-aware app rollback, independent verified restore, certificate renewal, disk/log/backup alerts and uninstall retaining data. Use synthetic fixtures. Hardware acceptance remains separate.

Dedicated host: prefer reserved always-on PC, UPS, restricted identity and sufficient RAM/disk. Manager PC: same controls plus no sleep during service, workload headroom, scheduled maintenance and clear outage implications. Both modes use stable DNS/DHCP reservation, trusted HTTPS and one local NTFS SQLite WAL database outside sync/network shares. Browser clients require only a supported browser and local peripheral drivers where applicable.

YWCA decisions required: RPO/RTO, backup frequency/retention/off-device custody, log retention/incident preservation, release owner/reviewer, certificate authority/renewal owner, stable hostname/IP/subnet, supported Windows editions and host resources. These are production acceptance decisions, not G01–G11 business gaps.

## 7. Priorities and estimated effort

| Order | Work | Priority | Engineering estimate / dependency |
|---|---|---|---|
|1| Preserve provenance, sanitize source/index, full redacted secret scan, identify authoritative private remote/plan; approved initial import |Release blocker|0.5–1 day; owner/repository access |
|2| Implement Windows CI from existing commands/locks, exact runtime, synthetic isolation and complete results/artifact policy |Release blocker|1–2 days; sanitized repository |
|3| Correct packager, immutable version/SHA manifest, complete assets, offline/extracted-package verification |Release blocker|1–2 days; overlaps CI |
|4| Integrate existing startup/health tooling; current update/uninstall/runbooks and disposable no-login/retry/recovery acceptance |Release blocker|1–2 days; Windows admin test VM |
|5| Schedule established backup primitive; retention/off-device restore, backup-age/health/disk/log alerts and TLS renewal |Production blocker|1–2 days; custody/RPO/RTO/network/TLS decisions |
|6| Authorized protections, selected host-mode multi-workstation acceptance and owner release sign-off |Production blocker|0.5–1 day plus IT availability |

Approximately **5–10 engineering days**, some overlap possible; **1–2 calendar weeks after access/decisions**, longer if target hardware/certificates/custody are unavailable. A three-day sprint can deliver provenance, initial CI and corrected candidate packaging, not credibly promise all operational acceptance without prerequisites.

## Exact outstanding release gates

1. Latest repaired source safely committed to an authoritative repository after full secret/file review; no sensitive upload.
2. Required GitHub checks reproduce all F/M/N qualification on the exact accepted commit.
3. Updated versioned package passes whitelist/hash/runtime/offline/extracted install verification; stale finalizer not used unchanged.
4. Current Windows no-login startup, graceful maintenance, update/rollback and safe uninstall qualified on selected deployment mode.
5. Scheduled verified backups/retention, encrypted off-device recovery, monitoring and TLS renewal have owners and passing drills.
6. Owner interface/workflow acceptance and target LAN/hardware acceptance documented; G01–G11 still deferred.
7. Manually authorized release publication and separately authorized local installation; never automatic GitHub production deployment.

**Production readiness: NOT READY until these engineering and acceptance gates close. No operational change is required or authorized by this report.**
