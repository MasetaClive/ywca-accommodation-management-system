# YWCA Production Sprint Status

Updated 4 December 2026, Africa/Harare. Target: Monday 7 December 2026.

## Status: LOCAL IMPLEMENTATION AND REGRESSION COMPLETE — OWNER/PUBLICATION/TARGET ACCEPTANCE GATES REMAIN

This is not production release approval or operational deployment. Canonical candidate: ui-redesign-2026-11-18. F01–F10, M01–M09 and N01–N04 preserved; G01–G11 deferred; Sage/Pastel importing/direct integration excluded.

## Publication phase update — 4 December 2026 evening

The owner subsequently approved the initial commit, repository creation, publication, branches, hosted checks and supported protections. Repository: https://github.com/MasetaClive/ywca-accommodation-management-system. It was created private, then changed to PUBLIC on the owner's explicit instruction when the free plan blocked private branch protection. Unauthenticated public visibility was verified.

Initial sanitized source commit:29e6dad902354b7bbcb199f67be48d059c3a7519. main/dev/staging exist with enforced PRs, strict quality-gate and repository-and-dependencies checks, administrator enforcement and blocked force pushes/deletion. CI-only remediation is isolated on fix/hosted-ci-diagnostics / PR1 and remains unmerged until checks pass. No production release/package or operational change is authorized by publication.

Hosted security passed on the initial source. Hosted quality exposed Windows permission-checker subprocess timeouts; all168 backend tests passed from a clean local clone, so additional secret-safe hosted diagnostics were added without changing application policies. Runner NTFS guards still fail closed at their unchanged8second limit; bounded initialization did not resolve the per-process delay. Phase timing subsequently confirmed a stall at the filesystem-provider call before ACL checks. The contained fix uses equivalent native .NET directory/registry/file-ACL queries, preserving every predicate and the8000ms limit. All169 backend tests passed locally (original168 plus one grouped no-module-autoload regression), along with18 focused CI tests. Ineffective warmup is no longer used in normal CI; full hosted verification is pending. ReFS was investigated but the actual failing runner's temp filesystem is NTFS, so ReFS is not claimed as the cause. Current run status is authoritative at the repository Actions page; do not infer production readiness from a prior local PASS.

The local qualification and initial approval-boundary record below is preserved as historical evidence. Its earlier uncommitted/private/proposed statements describe the pre-publication phase and are superseded by this update. Final hosted publication results will be recorded separately after complete qualification. G01–G11 remain deferred; operational installation remains untouched.

## Completed implementation

### Repository foundation and evidence

- Preserved 540 candidate/qualification files with SHA-256 in production-sprint/BEFORE_MANIFEST.json and original bytes under production-sprint/before. Prior evidence remains private and unchanged there.
- Verified all56 repaired UI/business source and dependency manifest/lockfiles byte-identical to sprint baseline: production-sprint/APPLICATION_PRESERVATION.json PASS.
- Deny-by-default .gitignore now exposes only explicit reviewed publication paths, with additional DB/sidecar/credential/key/vault/export/log/archive exclusions. .gitattributes preserves exact reviewed bytes across Windows/Git checkout, avoiding manifest CRLF drift.
- tools/security/source-allowlist.json records explicit publication paths, sizes and SHA-256. Required application, F/M/N/browser/maintenance regression sources and safe synthetic profile definitions are retained. New files remain private until policy/manifest review.
- Redacted scanner checks private keys/provider tokens/JWTs, hardcoded credential fields including raw environment templates, UTF16 and unexpected binary source, database headers, forbidden files, linked source and future tracked manifest drift. Exact-line hashes document reviewed existing synthetic fixtures; changed lines are not exempted.
- Added bounded reachable Git-history scanner. Current Git has zero objects/commits/remotes: no unknown GitHub repository history is certified.
- Broader local scan reviewed485 text files and flagged22 local review candidates plus162 excluded-artifact warnings at that run. These include synthetic historical patches/logs and a token in old HTTPS diagnostics. None is a publication file. The one historical trace ZIP was independently inspected in memory:155 entries,54 text entries,3 token-category findings; original preserved and excluded. Binary screenshots remain private, not published or claimed customer-free through automated inference. Before snapshots/dependencies/build output have separate preservation/lock/build controls.
- Authenticated GitHub connector is MasetaClive. Owner selected personal account. Proposed private destination: MasetaClive/ywca-accommodation-management-system. No matching accessible repository found through connected search; existence/name availability must be rechecked before creation. Git Credential Manager2.6.1 is installed/configured; actual push authentication NOT VERIFIED. gh CLI not found. No secrets retrieved from credential store.
- Prepared branch/promotion/protection proposal and approval procedure in tools/security/github-settings-proposal.json and REPOSITORY_APPROVAL.md. No branch refs, initial commit, remote, GitHub repository or settings created/changed.

### CI preparation

- Implemented .github/workflows/quality.yml, security.yml and release.yml locally, Windows2025 x64 hosted runners, exact portable Node22.23.5 / SQLite3.54.1 bootstrap with qualified archive/executable hashes and publisher validation.
- Existing lockfiles and npm ci used by hosted workflows. Full synthetic matrix reuses existing harnesses, keeps fixed-port browser suites sequential and rejects missing counters, flaky/failed/skipped mandatory tests. Only documented physical-scanner skip allowed.
- CI includes F/M/N, runtime/LAN/HTTPS/synchronization/idle-TLS/pending-request shutdown, WAL/recovery, Windows operations, PowerShell5.1, audits and repository/history security. No operational data/schema copy or production secret is needed.
- Action references pinned to official repository commit SHAs. PRs use read-only token, no pull_request_target execution or operational self-hosted runner. Only redacted qualification summary uploaded, not raw logs/traces/database/profile artifacts.
- Manual release requires main, immutable accepted SHA/version, explicit confirmation and configured exact actor allowlist; missing variable fails closed. Named environment is not assumed to enforce approval: actual private-repository plan/reviewer settings remain required owner configuration. No GitHub-to-server deployment exists.
- Fixed confirmed PowerShell5.1 native -e quoting portability in bootstrap through file-based runtime guard, and executed that guard under actual PowerShell5.1. YAML3-workflow parsing and PowerShell parsing pass locally. Hosted GitHub execution remains NOT VERIFIED until approved publication.

### Release packaging

- Replaced obsolete hardcoded finalize-release.py with forwarding wrapper and tools/release implementation. No older candidate/runtime or stale log-count string packaging.
- Requires immutable clean approved commit, explicit SHA/version-bound owner approval, source-bound complete qualification and exact qualified runtime. Snapshots approved Git blobs, clean-installs locked dependencies in disposable build area, compiles frontend and includes offline production dependencies/runtime/license/Windows tools/backup-recovery/config template/docs.
- Deterministic ZIP, complete file manifest, checksums and independent extractor reject traversal, unsafe Windows names, duplicate entries, extra/missing/corrupted payload and sensitive file types. Builder runs extracted synthetic initialization, both role logins/logout, static frontend/health, graceful stop and independent SQLite integrity/FK/no-business-record checks before artifact output.
- No real candidate release ZIP produced: current Git has no owner-approved commit, so actual source-bound Version1 package remains correctly BLOCKED. The copied offline-payload smoke is a synthetic engineering test, not a qualified published package.
- Root installation and update/rollback guides reconciled with current offline payload and Windows tooling; removed superseded nine-file-only and npm-on-target instructions. Before versions preserved.

### Essential Windows operations

Prepared frontend/deploy/windows tools; none installed on the operational computer:

- AtStartup limited S4U startup without interactive login; pinned runtime, IgnoreNew, bounded retries, atomic protected per-database start lock before DB import. Crash-stale lock fails closed for identity review, no automatic deletion/kill.
- Registration refuses existing tasks, prepares all4 disabled before enabling, retains partial-registration diagnostics. No automatic privileges/security-policy changes.
- Protected maintenance marker suppresses startup successfully, drains existing requests and requires listener release plus shutdown-complete evidence. No public endpoint or force-kill.
- Scheduled established SQLite online backup including committed WAL, integrity/FK verification and SHA receipts. Configurable retention only for job-owned verified backups, after a new verified snapshot; historical/unmanaged backups and tampered entries are not deleted.
-4000ms health, separate DB/backup/log free space, available memory, backup age and TLS-expiry monitoring. Structured NDJSON/task failure alerts; no external email/SMS delivery invented. Named operator must receive/review signals before unattended acceptance.
- Configurable dated application-log retention, preserving DB audit rows/arbitrary evidence; safe task-only uninstall retaining ALL files/business data/config/backups/keys/logs.
- Authenticated encrypted off-device copy/key custody and independent restore procedure. No automatic file transfer, new encryption key or production backup generated. Existing incident wrapper must not be reused unchanged for database archives.
- Both dedicated host and Manager-PC host supported by same centralized design. Manager-PC requires always-on/no-sleep and shared-workload resource acceptance.

## Fresh automated results

| Check | Result | Evidence |
|---|---|---|
| Complete backend/integration |168 passed,0 failed|evidence/ci/backend.log |
| Frontend |55 passed,0 failed|evidence/ci/frontend.log |
| Browser |44 passed,0 failed; exactly1 documented physical-scanner skip|evidence/ci/qualification.json browser details |
| F01–F10 regressions |26 passed,0 failed|evidence/ci/business.log |
| Maintenance/crypto/recovery |7 passed,0 failed|evidence/ci/maintenance.log |
| Installer safety |23 assertions passed|evidence/ci/installer.log |
| Committed-WAL backup/recovery |PASS|evidence/ci/wal.log |
| Production build |PASS|evidence/ci/build.log |
| Dependency audits |Frontend0 / backend0 findings|evidence/ci audit logs |
| New engineering combined |84 passed,0 failed,0 skipped/cancelled/todo|evidence/ci-engineering-final/engineering.log |
| Engineering breakdown |CI4 + security6 + package59 + extracted offline smoke1 + Windows operations14|Same combined report |
| PowerShell5.1 runtime guard |PASS, file-based actual execution|evidence/ci-engineering-final/powershell-runtime.log |
| PowerShell Windows helpers |20 assertions passed; no task registration or operational access|evidence/ci-engineering-final/windows-powershell.log |
| Workflow syntax |3 YAML workflows parsed locally; pinned Actions/Windows contracts checked|evidence/ci workflow validation evidence |
| Business/UI/lock preservation |56 unchanged|production-sprint/APPLICATION_PRESERVATION.json |

Initial full run had146 backend passes and22 admission fixture-startup hook failures, before application assertions, while parallel engineering work was active. Preserved initial logs/result. Unchanged focused admission run passed22/22 and complete sequential rerun passed168/168. Contention is plausible, not a conclusively demonstrated root cause. No test assertions, health timeout or business rule weakened; no automatic retries hiding failures.

The full mandatory matrix and latest updated engineering run are separate honest local synthetic results, not a single clean-commit release qualification. Current commit is null/working candidate uncommitted. Latest engineering start/end actual-source fingerprints matched; final approved commit must rerun hosted complete CI before packaging. No production-readiness claim is inferred from historical counts.

## Remaining gates and owner decisions

1. **Explicit owner approval required before initial commit, private repository creation or publication.** Review final source-allowlist, security reports and these results. Branch plan prepared; no meaningful branch histories until approved initial commit. Do not git add . in Original project.
2. Approve repository plan/access and real required checks/review/tag protections; verify subscription supports required private-repository protections. Configure release actor allowlist/environment restrictions only after approval. Git push authentication and first GitHub-hosted execution remain unverified.
3. After owner-approved immutable commit and passing source-bound hosted checks, separately approve release version/package. Build and independently verify actual offline ZIP; current synthetic smoke is not that artifact. No final unqualified package or GitHub Release published.
4. Target acceptance in frontend/deploy/windows/PRODUCTION_ACCEPTANCE_CHECKLIST.md: selected Windows edition/build/prerequisites, fresh offline install, cold boot/no-login task/retry, actual DNS/trusted HTTPS/two PCs, concurrency/refresh/network recovery, barcode/printing, realistic production/shared-PC workload, scheduled backup/independent restore and alerts. Automated local tests cannot substitute for physical acceptance.
5. Owner/IT must designate service identity, RPO/RTO/retention, off-device storage/key custodian, certificate authority/renewal owner, alert recipient/review, stable host/IP/subnet and actual release reviewer. No credentials needed in chat. No actual Firewall/task/network deployment is authorized by this sprint.

## Friday–Sunday completion path

- Friday4Dec: completed local engineering and regression; next owner approval for sanitized Git import/private repository and first hosted gates.
- Saturday5Dec: hosted qualification and approved offline candidate package; owner/IT disposable-target installation/cold boot/two-PC/TLS/peripheral/restore acceptance.
- Sunday6Dec: resolve only demonstrated acceptance/engineering issues within approved scope, rerun affected/full gates, freeze immutable version and sign owner acceptance/recovery responsibility.
- Monday7Dec: production-ready sign-off only if all mandatory gates pass. Actual installation remains separately authorized. If access/hardware/custody fails, report NO-GO rather than bypass.

## Operational preservation

Operational installation/database/WAL/SHM/configuration/credentials/Scheduled Task/Firewall/network and port4000 were not accessed or changed. No real sessions, bookings, payments, check-in/out, room keys, backups or migrations created. No production health/config certification was attempted. All writes/tests are isolated tooling, private synthetic evidence or disposable temp data. No GitHub automatic deployment or publication occurred.

**Release readiness: local implementation/regression complete; production sign-off and actual release packaging remain gated by owner approval, hosted verification and target acceptance.**
