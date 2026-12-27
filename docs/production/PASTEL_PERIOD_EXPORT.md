# Version 1.0.3 — Administration Pastel Export

## Implementation and accounting acceptance are separate

Administration > Pastel Export supports actual verified-payment exports once a Manager saves and explicitly confirms complete accounting settings. It is not permanently restricted to synthetic data. Essential unknown values remain unset; no YWCA VAT rate, tax code, currency, undocumented control code or import-field meaning is invented.

External Pastel compatibility is **not tested**. No Pastel installation is available. A real-record export before external acceptance is named REQUIRES_PASTEL_ACCEPTANCE_YWCA_Pastel_…csv and the interface explicitly warns against live import until an isolated test-company import has been accepted. This is an actual configured export, not an internal preview CSV. A download never proves import success or marks financial records posted.

Only Managers can read settings/history, save, confirm, record external acceptance, preview or download either CSV. Matrons and unauthenticated requests are rejected by the existing server authorization middleware. Private configuration and document metadata are excluded from shared dashboard settings and the generic Administration settings response. The generic settings write endpoint rejects the entire request if it contains reserved pastel_export_ keys, so it cannot bypass validation, confirmation or sealed-reference integrity.

## Persistent accounting configuration

Settings are stored in the existing SQLite settings table; **no new schema or migration flag is required**. The existing customer/company schema is a prerequisite and is never activated automatically.

Manager controls:
- VAT code and decimal rate (0–100%, at most four decimal places).
- Inclusive, exclusive or exempt price treatment; exemption requires zero rate.
- Half-up, half-even or down rounding and whether calculated tax or net is rounded.
- Currency ISO code and explicit confirmation that historical payments and account USD001 share that currency. Historical payments have no per-payment currency field; no automatic conversion is attempted.
- Effective-from date, payment-date due-day offset, DD/MM/YYYY or ISO dates.
- Document prefix, base-36 payment identifier padding and maximum length. Values are never truncated.
- ASCII, Windows-1252 or UTF-8 without BOM; CRLF and comma delimiter.
- Every one of the 29 Header and 29 Detail fields: source, literal, padded width and whether required for all customers, companies, individuals or optional.
- Accounting evidence and a separate explicit confirmation of the saved revision.

Record markers, customer account USD001, item 1100/010 and description Accommodation are fixed. Initial suggested buyer/date slots are unconfirmed suggestions, not evidence of compatibility. Unknown nonblank sample codes must be resolved explicitly. Previously saved legacy configuration values are retained for review but do not become confirmed automatically. Field widths reject overflow instead of truncating names, identifiers or amounts. Unsafe CSV formulas/control characters and unrepresentable encoding characters fail closed.

Saving creates a new revision and invalidates confirmation for that revision. Optimistic revision checks reject stale saves. Confirmation requires all mandatory values, mappings and evidence. Configuration saving/confirmation and audit events commit atomically. Prior revisions remain available through Manager-only history and GET /configuration/history/:revision. Existing generic settings backup/recovery includes these records.

An unsealed payment uses the latest effective configuration applicable to its Harare payment date. A newer unconfirmed applicable revision blocks it rather than falling back silently. Previously exported documents retain their original profile and rows. Periods mixing incompatible layouts/encodings/currencies fail as a whole; no eligible payments are silently discarded.

## Payment selection and exact calculations

Day, Monday–Sunday week, month, year and custom historical periods use inclusive Africa/Harare calendar dates: UTC start inclusive and next-day end exclusive. Selection uses payments.paid_at. It does not depend on shifts, posting reservations or UI pagination.

Selection includes only verified, non-voided payments without payment_voids records. Each payment joins its actual booking, guest/company payer and unique receipt. Partial payments and multiple guests/bookings remain distinct. Pending/rejected/voided/reversed payments are excluded. Invalid dates, unresolved relationships, missing required buyer values, incompatible layouts and changed sealed financial identities block export explicitly.

Every payment produces one Header and one Detail record. Verified payment amount is the gross control amount. Integer/rational arithmetic derives net and VAT using the configured rate, rounding mode and rounding target; net + VAT must equal gross for every document and the total gross must equal the eligible verified-payment total. Exclusive-price layouts derive net unit prices from the unrounded rational amount at the configured precision, then independently reconcile the serialized net and VAT to the verified gross. Insufficient or incompatible price precision/rounding fails closed. Inclusive and exempt layouts preserve the exact gross unit price. Exclusive-price layouts serialize net unit prices; inclusive layouts serialize gross unit prices. One payment/document/detail means line/document rounding scope is identical. Quantity is one; unit-price decimal precision is configurable from two to six.

The supplied sample's 8.696 and 10 do not establish an approved tax rule. No tax rate is inferred from them. Accounting must confirm whether payment-based document exports and partial-payment treatment match its actual Pastel import process.

## Repeat downloads, history and audit

On first successful real export the server atomically seals per-payment document metadata, reserves its document reference and appends the download audit event. These use indexed, namespaced settings keys:
- pastel_export_current
- pastel_export_profile:<revision>
- pastel_export_document:<payment ID>
- pastel_export_reference:<reference>

They contain configuration/document snapshots, not new payments, receipts, postings or accounting batches. No new database table is necessary. Existing protected database backups preserve them. Download audit records contain Manager identity, server timestamp, period, counts, totals, configuration revisions and SHA-256 checksum. The Manager interface shows the latest 100 downloads and configuration revision history.

Repeated/overlapping downloads reuse existing document references and exact sealed document rows. Changed financial identity requires reconciliation. Newly voided payments are freshly excluded even if previously exported; their reserved references remain unavailable for reuse. Nothing is silently marked posted and nothing is automatically transferred to Pastel. Operators must reconcile overlapping/repeated imports in Pastel; the application cannot deduplicate imports performed outside it.

Serialization, encoding, totals and all reservations/audit writes succeed together or roll back. The checksum is of the exact downloaded bytes. No partial CSV is returned after an error.

## Separate synthetic acceptance download

Before confirmation, the synthetic button provides the clearly labelled observed sample with unverified sample values. After confirmation it uses the **same production formatter and saved profile** for two synthetic documents totalling 20.00. It never serializes real customers or reserves references and never changes financial records. The filename starts SYNTHETIC_TEST_ONLY. Import only into an isolated Pastel test company.

## Validation and deployment

Focused unit/API/browser regressions cover configuration validation, authorization, stale revisions, exact totals, tax rounding, field counts/padding, encoding, required company data, date boundaries, repeated exports, exclusions, collision prevention, rollback on audit failure and persistence after logout, independent database reopening and actual isolated backend restart.

A restart regression also confirmed an existing startup backfill populated individual name fields on company records. The narrowly scoped startup correction excludes typed company records while preserving the legacy individual-name backfill. The strict full business-record baseline is checked across restart.

The mandatory qualification pipeline retains all existing business, barcode, authentication, maintenance, WAL, Windows installer, browser/LAN, diagnostic privacy, source/dependency security and release-authorization checks. No operational installation, credentials or data are accessed. Computer power-cycle behavior has not been physically tested; settings and sealed metadata are durable SQLite records and survive the tested process restart/reopen.

For client installation: approve/merge the implementation after passing CI; use the existing controlled release/install process; configure genuine accounting values, map all fields, review and Manager-confirm; download the configured synthetic sample and reconcile against the supplied specification; obtain external Pastel test-company import acceptance and record its evidence before importing actual customer exports. No source change should be needed merely to enter those confirmed settings.

No merge, release/package publication or operational deployment is performed by this PR update.

## Reference provenance

Customer-containing originals are not committed:
- test1.csv SHA-256 f4eed78163e2acf760d7818301614c157fc632aa728e671a5504162639425026: ASCII, CRLF, two 29-field records.
- csdocsp.enz SHA-256 88ee0e6182447193ff36dc0e0523845e85df6c77ee0caaf4ccaf9102a6fdf4e2: readable printed invoice layout; not an import-field specification.
- YWCA_Pastel_Corrected_Template.xlsx proposes buyer slots and expressly leaves tax, buyer fields and due-date semantics unverified.

National ID and next of kin are never substituted for VAT/TIN. Existing customer-report CSVs, End of Shift journals, Sage safeguards, payment verification, roles and credentials are unchanged.


## Version 1.0.5 confirmed format correction

The client reconfirmed the applicable 29-field Header/Detail format. The following source positions are now invariant in new/saved configurations and production output: Header 5 customer account USD001; Detail 3 quantity 1; Detail 4 exclusive unit price; Detail 5 inclusive unit price; Detail 10 item 1100/010; Detail 11 Accommodation. D4 always derives the exclusive price from the verified gross control amount and the configured genuine tax policy, including when input treatment is inclusive. D5 remains the inclusive verified amount (quantity is one). The existing rational/BigInt exclusive-price reconciliation validates serialized precision against net, VAT and gross; insufficient precision blocks export instead of changing payments.

The actual Manager-only production route remains GET /api/admin/pastel-export/download. It queries accommodation payments/guests/company payers/bookings/receipts for day, Monday–Sunday week, month, year and custom Africa/Harare dates; it never falls back to synthetic rows. Existing confirmation, immutable profile revisions, reference reservations, audit transactions and duplicate-import warnings remain. External acceptance is recorded separately and is not a precondition for generating an actual configured CSV for accountant validation. Missing essential accounting values still prevent an unsafe export.

Previously sealed documents are checked against the confirmed fixed positions and configured financial values. An older gross-only D4 or incompatible mapping blocks the entire download for explicit accounting reconciliation. Existing references and sealed rows are not silently rewritten, deleted or reissued. Previously correct exclusive-price documents continue to use their original references. No database schema migration is required.

Original evidence was recovered read-only. CSV and .enz SHA-256 match the provenance above. Workbook SHA-256 is 922cd6238ef9c0133f3dcbd5e471ce2b6cc399605d85ae2ce3c112571bf0d973; it still contains unverified markers concerning tax, buyer fields and due dates. Client confirmation of the fixed structure does not supply a VAT rate/code, rounding policy, historical currency, numbering limits, buyer/tax/due field meanings or actual Pastel test-company import evidence. These must be saved and confirmed by a Manager using the existing configuration. Sample 8.696 / 10 is not used to invent a client tax rate. No external import acceptance or production-site activation is claimed.

Focused regressions verify all five periods return actual DB fixture transactions, no synthetic production content, exact 29-field pairs, D3/D4/D5 values, fixed codes, net+VAT=gross reconciliation, stable references, no financial mutations, authorization and rejection of incompatible legacy sealed rows. Synthetic fixtures remain separate from the production download.
