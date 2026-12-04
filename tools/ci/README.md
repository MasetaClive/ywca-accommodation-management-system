# YWCA CI and controlled release setup

Prepared locally on 4 December 2026. No repository has been created, pushed or configured by these files.

## Local synthetic verification

Use the qualified portable Node22.23.5 x64 directory on the process-local PATH. Embedded SQLite must be3.54.1. Run `node tools/ci/run.mjs --suite all`. Add `--install` only for clean disposable checkout/CI qualification; it executes locked npm ci in both trees. No operational path/config/credentials are required or permitted. All7 browser harnesses execute sequentially because fixed ports overlap. Reports under evidence/ci are local/private; only qualification.json is uploaded. Raw logs/traces are intentionally excluded from workflow artifacts.

Mandatory suites: backend168, frontend55, business26, maintenance7, installer23assertions, committedWALbackup, productionbuild, dependency audits0/0, browser44passes with exactly1documented physicalscanner skip, repositorysecurity, and new CI/security/package/Windows engineering tests. Missing/discovered counts, unexpected skip/flaky/fail or audit findings fail the gate. These historical business-suite counts describe the accepted baseline, not permission to ignore added tests: update the reviewed baseline when tests intentionally grow.

The runtime bootstrap downloads the exact official portable ZIP and verifies the previously qualified archive and executable SHA256, OpenJS Authenticode signature and in-memory runtime/SQLite versions. It changes only process/runner PATH, not machine runtime installation. Action pins were resolved from official action repositories and stored in action-pins.json.

## Owner-authorized repository setup (pending)

After sanitized initial commit/publication approval, configure required `quality-gate` and security checks for dev/staging/main; PRs only, protected main/release tags, no force-push/deletion. Establish CODEOWNERS/review responsibilities. Identify private-repository plan features before relying on protected environment reviewers.

Create/configure the `release-approval` environment with the actually available required reviewer restrictions and selected main branch. Naming an environment in YAML does not prove review enforcement. Set repository variable `YWCA_RELEASE_AUTHORIZED_ACTORS` to an owner-approved JSON array of exact GitHub logins, for example `["approved-owner-login"]` (replace placeholder; do not store secrets). Missing variable fails closed. This setting requires owner approval and is not configured by these files.

Manual release workflow must run from main and explicitly supply immutable40hex acceptedmain commit, semanticversion, and exact confirmation `APPROVE OFFLINE PACKAGE`. Actor must match configured owner-approved allowlist. It requalifies the full matrix, writes a run-local package approval bound to actor/commit/version, and invokes the guarded packager. Release artifacts are retained for owner review; no GitHubRelease publication, server connection or deployment occurs. Environment review and this explicit dispatch do not substitute for physical acceptance or authorization to install.

Source commit must remain clean, scanner allowlist current, source fingerprints identical before/after qualification, all mandatory checks pass. No actual package can be produced from the current unborn/uncommitted repository. Configure a remote or create branches only after separate owner approval. GitHub-hosted execution remains NOT VERIFIED until workflows are actually run after publication.

## Runner prerequisites

Windows2025 x64 hosted runner; Edge channel used by existing Playwright configs; discover OpenSSL using YWCA_TEST_OPENSSL for synthetic TLS tests. PowerShell5.1 parsers and disposable Windows operations tests must pass. Do not use the operational computer as a self-hosted runner. No production secrets in Actions, cache or artifacts. No pull_request_target execution of untrusted PR code.

## Windows2025 temporary-volume qualification

Hosted Windows2025 image rollout starting30November2026 moved the D: volume to ReFS; original runner TEMP may therefore fail the application's intentional NTFS protection. Primary evidence: https://github.com/actions/runner-images/issues/15315 . This is a runner fixture portability issue, not permission to weaken application filesystem/ACL/link restrictions. Each workflow records only original/chosen filesystem codes and guardPASS/FAIL, selects a fresh private nonredirected NTFS directory under the runner profile, and calls the unchanged production backup/config guards before any test DB is opened. TEMP/TMP are changed only for the current process/job via GITHUB_ENV, never Windows settings. Missing suitable NTFS storage fails closed. Local PowerShell5.1 dry-run tests exercise the actual guards and do not write GitHub environment settings. Hosted root cause is confirmed only when the original filesystem diagnostic is observed; the ReFS rollout alone is supporting evidence.
