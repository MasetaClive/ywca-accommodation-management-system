# Secure offline credential rotation — preparation only

No live rotation, staff audit activation, startup, firewall change or evidence
cleanup is authorized by this runbook. Both original accounts and original logs
remain unchanged. Manager and matron keep their existing IDs and roles.

## Confirmed preflight

On 5 November 2026, no backend listener or YWCA startup process was found.
The local-mode guard permits only literal 127.0.0.1 and ::1 before SQLite opens.
Database: frontend/backend/data/accommodation.db (absolute path in the readiness
manifest). SQLite integrity was ok; foreign_key_check returned no violations.
Active staff are user 1 (manager) and user 2 (matron). The staff_sessions table
is absent: old JWTs are stateless, so changing a password alone cannot revoke
them. The JWT signing secret must also change before any startup.

credential-rotation-readiness.json records table counts/digests and the three
credential-bearing startup logs' SHA-256 digests, sizes and UTC timestamps.
It contains no credentials or password hashes. Keep it with the incident record.
The exposed logs are the 13 October activation stdout, 14 October End of Shift
stdout, and 21 October pre-barcode stdout in the project/backups directory.
Their bytes are not copied into that manifest.

IT must review four broad inbound Node.js rules: TCP and UDP, each on Public and
Private profiles, any local port and remote address, matching the Node executable.
Review exact rule identities captured in the investigation before narrowing them.
Do not infer historical network access from these current rules, and do not
change any firewall rule as part of credential rotation preparation.

## Required decisions — not yet supplied

Name the approved password manager, a restricted non-OneDrive location for
staging/backups/evidence, and an archive-key custodian/recipient. The answer
"all" does not identify any of these. Do not create a real evidence archive or
store live replacement secrets in an arbitrary location.

Use an encrypted local NTFS volume and explicitly approved ACLs: only the
authorized operator/evidence custodian and required administrators may read
it. It must not be shared with staff or synchronized. Node's mode 0600 is
not a substitute for Windows ACL verification. The tool does not set ACLs.

## Offline tooling

maintenance/Prepare-CredentialRotation.ps1 reads three values with secure
prompts and sends JSON directly to the Node process stdin, never on command
arguments or through environment variables. Use entries already generated
and saved in the approved password manager:

- Different random manager and matron passwords, at least 24 characters and
  at most 72 UTF-8 bytes. The tool rejects existing passwords and identical
  replacements. Do not use human-composed or predictable values.
- A fresh random JWT secret of at least 32 bytes (64 hex characters is a
  convenient vault-generated representation), distinct from both passwords.

The staging module opens the source DB read-only, takes a verified online
backup including committed WAL transactions, and retains that unrotated
snapshot. It derives rotated.db from another verified copy. In one transaction
it updates only the two existing password hashes using bcrypt cost 10,
clears sessions if a session table already exists, and appends two explicitly
offline password-rotation audit entries attributed to the designated manager.
It creates no tables or indexes and never changes account status/roles or
business records. An offline audit attribution is not a claim of an HTTP login;
the approving manager/operator must be documented in the maintenance record.

The tool verifies all historical rows, IDs and roles, original audit history,
new password hashes and seed-password rejection, and old/new JWT signature
behavior. It writes staged.env with the fresh JWT secret, an explicit pointer
to rotated.db, loopback local mode and all migration flags 0. It removes stale
bootstrap-password assignments from this new configuration. It never replaces
the source DB or source .env. The result and console output list only artifact
paths and verification status. Failure means do not install partial artifacts.

JWT signing configuration must be unambiguous: exactly one JWT_SECRET assignment
in the source environment, and no conflicting inherited JWT_SECRET. For a future
launch, review system/user environment, tasks and command wrappers so an old
environment override cannot supersede the newly staged secret.

## Evidence archive

maintenance/stage-evidence.mjs accepts one JSON object on protected stdin:
inventoryFile, output (absolute non-OneDrive path) and archiveKeyBase64.
The key must decode to 32 random bytes, generated/saved through the approved
vault. Do not put this object literally in command history or source files.
Use an approved secure-input integration; the key and archive must have separate
custody. There is no plaintext export or temporary ZIP.

The archive uses AES-256-GCM with a random nonce. It contains log bytes, their
digests, paths and timestamps, encrypted in memory before writing. It is verified
by decryption and digest comparison without extracting plaintext. Wrong keys or
tampering fail verification. Existing output is never overwritten. Preserve
originals unchanged, export any relevant Windows evidence read-only, and review
OneDrive shares/version history separately. No archive of real evidence has
been created because destination and custody are unconfirmed.

## Exact live rotation steps requiring separate approval

1. Confirm the approved maintenance window, designated manager and operator.
   Confirm the backend and its managed startup remain stopped. Recheck binding,
   effective environment, integrity, foreign keys, staff IDs and the readiness
   inventory. Stop if identities, evidence hashes or business records changed.
2. Provision and verify the approved encrypted evidence/staging folders and vault.
   Generate and save all replacement secrets in the vault first. Package and
   independently verify the encrypted evidence archive; preserve originals.
3. With explicit live rotation approval, run the secure-input wrapper against
   the confirmed original DB and environment and an EMPTY restricted staging
   folder, outside OneDrive:
   
   maintenance/Prepare-CredentialRotation.ps1
     -SourceDatabase <absolute-original-db>
     -SourceEnvironment <absolute-original-env>
     -OutputDirectory <approved-empty-folder>
     -ManagerId 1 -MatronId 2

   All arguments are non-secret. Paste only saved vault values into the secure
   prompts. Do not echo or inline secrets. Keep required audit/transcript controls
   enabled and use the approved secure-input workflow.
   Keep the verified unrotated source backup as restricted incident evidence.
4. Independently inspect the staged integrity/foreign keys and compare counts,
   business-row digests, original audit rows, roles and IDs. Only the two password
   hashes, two new audit entries, and existing session rows may differ. Verify
   password hashes using vault inputs in memory, never print them.
5. Authorize installing the staged DB/config pair. Keep the old files and their
   sidecars offline as restricted evidence. Do not overwrite or mix old WAL/SHM
   with the staged database. Point the approved backend configuration at the new
   verified local DB and ensure its effective JWT secret is the new one. Keep
   staged.env outside OneDrive: use DOTENV_CONFIG_PATH pointing to its approved
   protected absolute path rather than copying fresh secrets into the project.
   Clear conflicting inherited credential/migration overrides only as approved.
6. Starting the backend is a SEPARATE approval. Use only explicit loopback mode
   with migration flags 0. After approval verify actual binding and use fresh
   authenticated sessions to verify both new logins work, seed logins fail and
   pre-rotation tokens fail. These live authentication tests add login records,
   so they too require approval; no customer or financial test operations.
7. Staff Activity Tracking activation is another separate approved operation,
   with a fresh verified backup and the existing additive migration. Do not
   enable barcode, journal or other migration flags. Old JWTs are invalidated
   by the new secret; the new session table then enforces explicit revocation.

## Rollback and evidence preservation

Before any startup, keep a complete restricted copy of current DB/WAL/SHM,
configuration, manifests and logs. Record exact artifact paths and versions.
Never delete original audit/incident evidence or silently undo a rotation audit.
If staging fails, original files are unchanged: stay offline and review.
If approved installation or validation fails, stop the backend and keep both
versions. Do not bring back the compromised password hashes or old JWT key.
Recover to another verified copy, reapply fresh credentials/JWT, reconcile
records and preserve both audit histories before any approved resumption.
Code rollback must retain current security safeguards and fresh credentials.
A restored backup can revive credentials/sessions; session clearing and a fresh
JWT secret are mandatory for any recovery.

## Test boundaries and known metadata observation

The first six functional rotation/encryption tests passed, but the post-test
safety guard detected a changed live SHM modification timestamp during a
read-only online-copy operation. Database/WAL contents and the SHM byte hash
were unchanged. The timestamp was not restored or concealed. Further tests
do not open live SQLite: they copy the previously verified standalone online
backup and compare it to the captured live table digests before rotation.
Synthetic evidence is used for encryption tests; all destructive tests target
disposable files only. Live data fingerprint checks protect the reruns.

Final revised rehearsal: 6 offline rotation/evidence tests and 11 startup, LAN
and staff-authentication safeguard tests passed with zero final failures. The
PowerShell secure-input wrapper passed syntax parsing. Original evidence files
were never altered. No live evidence archive was created or live rotation applied.
