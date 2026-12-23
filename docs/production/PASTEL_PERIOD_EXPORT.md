# Version 1.0.3 — Administration Pastel Export

Baseline: 303eaae15d7cc1df170e971f6d254f872a1d9682. Feature branch: feature/pastel-period-export.

## Delivered behavior

Managers open Administration > Pastel Export. Day, ISO Monday–Sunday week, month, year and custom dates support historical selection. From/To are inclusive Harare calendar dates; the server computes UTC start inclusive and next-day end exclusive. Selection uses actual payments.paid_at, including supported offset timestamps. No shift membership, posting reservation or UI page limit controls inclusion.

The backend selects verified, non-voided payments with no payment_voids row, joins authoritative booking guest/company payer and unique receipt relationships, and sums using existing decimalCents/money BigInt helpers. Every matching payment appears once. Partial payments retain separate stable payment references. Totals are decimal strings. Missing relationship and unplaceable-date warnings are explicit. Currency was not historically captured per payment/receipt in this baseline; no currency is invented.

No new schema is required. The existing customer/company schema must already be active; it is never activated automatically. Existing generic settings stores the Manager-only unverified draft under pastel_export_draft. Draft saving and its non-sensitive audit entry are atomic. The private draft key is excluded from shared dashboard settings, so Matrons cannot read it through that indirect path. It does not rewrite any financial record or unlock export.

## Production gate — deliberately closed

The supplied workbook expressly marks buyer fields, tax rules and due-date meaning as unverified. The owner confirmed these are not yet available and requested configuration support. The UI provides draft tax code/rate, treatment, rounding, reference length and buyer/due-date positions. Unknown/unconfirmed values remain blank, and approval/productionEnabled flags supplied by a caller are rejected. Even a complete draft remains unverified. Production download returns 409 PASTEL_MAPPING_UNCONFIRMED. No Sage adapter is enabled or contacted.

This is a supported preview/configuration/test-candidate implementation, NOT an approved production accounting export. Confirm actual layout/encoding, field semantics, tax code/rate, tax-inclusive/exclusive calculations and rounding, customer master vs document address behavior, reference constraints, currency, and invoice treatment of multiple/partial payments. Obtain accountant review and successful import into an isolated Pastel test company. Further reviewed formatter enablement and merge approval are required; entering a rate does not make it correct.

## Source evidence and mapping limits

Original customer-containing files are not copied into Git. The developer inspected all three locally:
- test1.csv SHA-256 f4eed78163e2acf760d7818301614c157fc632aa728e671a5504162639425026: two ASCII records, no BOM, CRLF, exactly 29 fields including trailing blanks.
- csdocsp.enz SHA-256 88ee0e6182447193ff36dc0e0523845e85df6c77ee0caaf4ccaf9102a6fdf4e2: readable printed Invoice layout. It references document/date/account, buyer fields, quantity/unit price/tax/total. It does not establish import-field positions. It has no dedicated national-ID/next-of-kin field; these are never placed in VAT/TIN.
- Corrected workbook: Pastel CSV preview and Invoice field review. It proposes customer header 14/address 15/city 16, explicitly marks mappings unverified, and is not an import specification.

Observed sample positions (one-based): Header 1 record marker, 2 document-like reference, 5 account USD001, 6 sample code 6, 7 date DD/MM/YYYY, 9 sample Y, 10 sample 0, 14–18 padded text block, 20 sample 0, 21 another date (meaning unconfirmed), 25 sample 1. Other observed blanks/padding are preserved in the synthetic candidate.
Detail 1 marker, 2 sample 0, 3 sample quantity 1, 4 sample 8.696, 5 sample 10, 7 sample 5, 8 sample 3, 9 sample 0, 10 item 1100/010 padded to 15, 11 Accommodation padded to 40, 12 sample 4, 14 sample 1; remaining observed blanks retained. These samples do not prove tax semantics or policy. No 15% tax rule is inferred from 8.696 and 10.

## Synthetic test candidate

Download synthetic test CSV is separate from the real-record preview. It always generates two test documents (one SYNTHETIC INDIVIDUAL, one SYNTHETIC COMPANY), four 29-field Header/Detail records, exactly 20.00 sample inclusive total, stable distinct YT900001/YT900002 test references, ASCII without BOM and CRLF. It copies observed sample codes/numbers only for an isolated test import; it does not calculate unconfirmed tax or serialize real customer information. Proposed name/address/due-date slots must be checked in Pastel. Its filename starts SYNTHETIC_TEST_ONLY. Never import into the live company. Repeated downloads are identical for the same period and change no payment, receipt, booking, reservation or posting.

Use tools/release/pastel-test-candidate.mjs to generate the local test candidate and sidecar note in ignored evidence/pastel-export. All production tests use synthetic databases and credentials. Original reference files, generated CSVs, browser raw artifacts, operational data and secrets remain excluded from publication.

## Release readiness

Run the full existing quality and security workflows, with the new API/unit/browser cases included. No release or installer generation is authorized until passing CI, Pastel test-import acceptance, approval of mappings/formatter and merge approval. Existing Version 1.0.2 application and NSIS artifacts remain unchanged. No automatic production deployment.
