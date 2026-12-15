# Release qualification diagnostics and error ownership

Approved baseline: `4d7181d5cfb8cdaa0dbf354d4f2d393c63a26899`.
Branch: `fix/release-qualification-diagnostics`.

**Release run 49294921434 remains INCONCLUSIVE. The UI race corrected here is a separately reproduced defect, not the confirmed cause of that historical release failure.**

## Changes and boundaries

- Every shared error write advances an ownership generation. Dashboard success/failure can write only while its original generation remains current. Nested customer reads inherit that generation, including reads started after a held dashboard response completes.
- A separately demonstrated administration-read failure uses the same ownership rule. Other asynchronous error sites were reviewed; unrelated transaction, customer-draft and receipt/session sequencing remain unchanged.
- Browser sign-in subscribes to initial dashboard/customer/payment-policy responses before submission, requires HTTP 200 and response completion, then checks reception visibility and completed loading. It does not rely on the heading alone. The standard fixture, same-page role login and LAN sign-in share this helper.
- A static reviewed catalog maps synthetic tests to stable IDs and approved repository source references. Unknown discovery fails qualification. Categories distinguish expectation timeout, action timeout, assertion mismatch, test timeout and infrastructure/network/fixture failures.
- The exact selected Microsoft Edge version is recorded by launching the existing msedge channel, reading its version and closing that probe browser.
- Quality and release retain only eight named sanitized JSON files on success or failure; security retains two named sanitized summaries. No raw messages, payloads, credentials, paths, traces, screenshots or raw Playwright reports are published.
- Packaging still requires all prior steps and the qualification outcome to succeed. Retained diagnostic artifacts do not grant package authority. No official release workflow is triggered by this repair.

Booking validation, operation-saved success messages/uncontended refresh warnings, background refresh behaviour, customer drafts, session invalidation, roles, payments and receipts are preserved. There are no schema changes, visual redesign, Windows deployment changes or reversal of PR #6.

## Deterministic evidence

Before correction, five tests running actual App handlers produced four ownership failures and one passing saved-warning case. After correction, six ownership cases and two response-readiness cases pass. The full frontend suite has 63 cases (55 existing plus eight new).

Five new browser cases hold initial successful/failed/dashboard/customer/unauthorized responses or an administration response, create newer validation, complete the old read, and inspect actual synthetic persistence. Two fresh-database repeats passed 5/5 after the fix. Invalid booking counts remain unchanged; normal corrected registration and booking succeed. The unauthorized response still invalidates the session. A waiter in the new administration case was corrected to start immediately before releasing its intentionally held response; no timeout was increased, no assertion was removed, and the failed attempt is retained privately.

The final-repairs suite now has 19 cases (14 existing plus five new); total mandatory browser coverage is 49, plus the unchanged physical-scanner hardware acceptance skip. Existing backend, business, barcode, maintenance, installer, WAL, LAN, engineering and security checks remain mandatory. Retries remain zero. Exact-commit hosted qualification is required before recommending merge; local failed results are not relabelled passing.

## Diagnostic privacy contract

`tools/ci/browser-test-catalog.json` stores only static approved IDs, title SHA-256 digests and approved source references. Public source references come from that catalog, not runtime paths or line numbers. Returned objects cannot mutate the registry. Unknown test titles are not emitted or hashed into public output; they are UNREGISTERED and fail discovery.

`tools/ci/public-evidence.mjs` whitelists qualification fields and validates their types/values. It retains qualified runtime identity, exact Edge build, source fingerprints and aggregate counts; arbitrary errors, environment values and nested metadata are discarded. Raw local qualification remains private. Public summaries are not substituted for package authority.

Privacy/classification, catalog/source validation, browser closure/version capture, artifact allowlists and failure-to-packaging guards have regression tests. The safe artifact filenames are explicit; diagnostic uploads have no recursive glob.

## Review and authorization

The original operational installation, DB, credentials, Scheduled Tasks and firewall are outside this work. No source is deployed. Merge and official Version 1.0.1 release still require separate approval. Full hosted results and remaining failures are reported against the exact PR commit, without attributing these corrections to the inconclusive original incident.

## Workflow contract compatibility

The first hosted repair run passed all 49 mandatory browser cases but exposed an existing workflow test that treated the first artifact upload as a release payload upload. That assumption is no longer valid with the approved always-on sanitized diagnostic upload. The corrected test separately enforces diagnostic allowlists/order and successful package-only release upload order, while preserving all actor, immutable-source and authorization assertions. This is a test contract correction, not a bypass or attribution of the original release incident.
