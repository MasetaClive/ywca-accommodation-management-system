# YWCA Version 1 — Windows installation guide

Production-engineering candidate, 4 December 2026. Not installation or release approval. This guide supersedes the earlier date-based RC/npm-on-target instructions. Original versions are preserved in production-sprint/before. G01–G11 remain deferred; integration is export-only, no Sage/Pastel import/API.

## Qualified payload and prerequisites

- Exact portable Node22.23.5 x64 with embedded SQLite3.54.1; bundled runtime/node.exe and locked production backend dependencies. Frontend dist is precompiled. A qualified offline package needs no npm install or internet on target.
- The isolated software was tested on Windows11 Home x64 (10.0.26200); Windows PowerShell5.1 and Edge were exercised. GitHub windows-2025 is a CI image, not proof of a clean Windows Server installation. Record and qualify the actual supported target edition/build/prerequisites before acceptance. No32-bit claim is made. No database native-addon compilation/VisualStudio toolchain is required by current backend dependencies.
- One always-on Windows host, local NTFS storage outside OneDrive/cloud/SMB, adequate RAM/disk under actual workload and UPS where practical. Choose dedicated server or Manager PC; the latter must remain on and awake for other clients.
- Stable approved DNS name/DHCP reservation, private IPv4 and trusted HTTPS chain on every client. IT approval for restrictive trusted-subnet Firewall rule and unattended account/task registration. This guide changes none of these settings automatically.
- Approved password vault/custodian, protected config/key storage, backup retention/RPO/RTO and off-device recovery custody. Review runtime security patches regularly; requalify a successor before the documented30April2027 support-review date. Do not float runtime upgrades.

## Verify and stage package

1. Obtain owner-approved versioned ZIP, RELEASE_MANIFEST.json and SHA256SUMS through trusted channel. Validate ZIP SHA against independent trusted value and run release verifier before extraction. Checksums alone are not publisher signatures.
2. Stage a new versioned application directory; never overwrite a running release. Manifest hashes must match every extracted file. No operational database, live .env, TLS private key, generated profile or customer information belongs in the package.
3. Define protected local directories for Data, Config, Backups, Control and Logs separately from Application/frontend/dist. Restrict NTFS access to approved operator/service identity, SYSTEM and required administrators. Give browser clients no filesystem/database share.
4. Use bundled runtime/node.exe for every initialization/start/maintenance task. Adjust only process-local PATH when invoking a wrapper that calls node. Do not replace system Node or machine PATH.

## New database only

1. Populate profiles/installation.env.example into an external protected configuration file. Its default loopback HTTP is for isolated fresh-install rehearsal only. Never use demonstration credentials or a supplied test database. Keep real secrets out of transcripts, arguments, source control and logs.
2. The destination DB must not exist. Use frontend/backend/maintenance/Initialize-Fresh.ps1 with explicit absolute -Config. The existing wrapper asks for new Manager/Matron emails and masked distinct strong passwords already saved in the approved vault. Do not send passwords through chat. It invokes the existing bcrypt initializer via stdin and refuses an existing DB.
3. Respect effective PowerShell execution policy; use approved signing/invocation. No Bypass/Unrestricted or policy changes are part of installation.
4. Record explicitly approved schema flags from the reviewed release. Fresh initialization and existing-system upgrade are different workflows. Keep external posting/journal initialization excluded as the release launcher requires. Do not blindly enable every flag or reseed an existing installation.
5. Configure actual rooms/prices/staff under existing authorized UI and verify expected initial state before real work. No synthetic guest/payment/booking records may be carried into production.

## HTTPS and unattended startup

1. For LAN, set explicit RFC1918 host, approved certificate-chain/key paths and ACCOMMO_TLS_SERVER_NAME matching SAN. Use trusted HTTPS and ACCOMMO_ALLOW_HTTP=0. Public/wildcard/hostname bindings and LAN cleartext are rejected. Private keys/config stay outside public application content.
2. Populate protected operations-policy.example.json for approved retention/alert thresholds and optional public health CA path. Defaults are proposals, not an approved retention policy. Record service identity access to config/data/backups/control/logs and TLS key.
3. After separately approved local installation, use frontend/deploy/windows/Register-YwcaTasks.ps1 with explicit BackendDirectory, NodePath, Config, Policy, RunAs and unique TaskPrefix. Read WINDOWS_PRODUCTION_OPERATIONS.md first. It refuses existing task names; does not silently replace operational tasks or launch the backend manually. Elevated registration, limited S4U runtime, AtStartup/IgnoreNew, atomic per-DB lock and bounded retries are prepared.
4. The4 tasks cover backend startup, verified backup, monitoring and log retention. Prove cold boot without interactive login on a disposable target, single instance, bounded retry, maintenance suppression and all account/ACL behavior. Parsing scripts is not that proof.
5. Browser clients use the same trusted HTTPS hostname; no local backend/SQLite/Node required. Test Manager and Matron on separate PCs. Peripheral drivers stay on the PC doing printing/scanning.

## Maintenance, backups and recovery

Use frontend/deploy/windows/WINDOWS_PRODUCTION_OPERATIONS.md and DEPLOYMENT-AND-ROLLBACK.md. Scheduled backups call the established SQLite online backup mechanism including committed WAL, verify integrity/FK and publish SHA receipts; retention deletes only that job's eligible verified snapshots after a new success. Existing historical/unmanaged backups are retained.

Monitor output is NDJSON/task status with explicit unhealthy/low-space/backup-age/TLS-expiry signals; no external email/SMS service is configured. Assign an operator to review/act and qualify alert delivery before unattended production. Daily file segmentation plus approved log retention does not authorize deleting incident evidence or DB audit rows.

Encrypted off-device copy is a documented custodian process, not an implemented automatic transfer. Use approved authenticated encryption/encrypted media, keep recovery key separately in approved vault, verify ciphertext at destination and independently decrypt/restore on a separate protected path/host. A plain ZIP/local-only backup is insufficient. Record measured RPO/RTO and restoration fingerprints.

Existing sqlite-maintenance backup/stage tools refuse unsafe paths/overwrites; staged recovery clears sessions only on the new recovery copy. Never copy only a live .db, merge unrelated WAL generations or automatically restore an older backup over newer transactions.

## Acceptance and uninstallation

Complete frontend/deploy/windows/PRODUCTION_ACCEPTANCE_CHECKLIST.md: offline fresh install; target prerequisites; cold boot; HTTPS/two-PC roles/concurrency/synchronization; network interruption; barcode/receipt/label hardware; production-sized/shared-PC load; scheduled backup and independent restore; alerts; safe maintenance/update/recovery. Owner signs only actual evidence, not unchecked items.

Uninstall after approved maintenance and verified recovery readiness using identity-checked Uninstall-YwcaTasks.ps1. It refuses running tasks and removes only the4 owned definitions. All application/data/config/backups/keys/logs remain by default. Optional application, Firewall, certificate or data deletion is a separate approval. No broad process termination or recursive data deletion is built in.
