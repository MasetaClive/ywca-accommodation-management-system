# Students room type — Version 1.0.5

`Students` is a case-insensitive alias of the existing Dormitory/`dorm` bed engine. There is no separate student booking, payment, barcode or housekeeping implementation. The existing room bed-count/bed-price columns, booking bed number, occupied-bed index and bed-cleaning table are reused.

At initialization, an absent Students catalog entry inherits the current canonical `dorm` room-type base price, falling back to an existing `dormitory` profile by ID. No existing profile or price is overwritten. An existing case-insensitive Students profile is retained exactly. If a custom catalog has no dorm/dormitory profile at all, initialization does not invent a price: a Manager registers Students with the actual approved rate through the existing room-type administration workflow.

Managers configure each Students room's number of beds and nightly price per bed through Rooms & Pricing. The inherited catalog base price is not an instruction to charge a newly invented student rate; configured bed bookings use the explicitly saved per-bed rate. Startup does not reclassify rooms, assign beds to historical bookings or generate room keys.

Each student occupies a selected bed under an individual booking. Overlapping reservations contend on that bed and the configured capacity. Individual payments, verification, receipts, scheduled admission and balance rules are unchanged. All beds in a room use its existing active room-key barcode. A checkout marks only that bed for cleaning while the other guests remain checked in. The cleaned bed becomes available independently. Legacy whole-room reservations/occupancy still block all overlapping beds and retain whole-room checkout and cleaning.

Manager-only room configuration, barcode administration, financial reports and Pastel exports remain Manager-only. Matrons retain the authorized reception, payment-verification and housekeeping operations. Private rooms still reject bed allocations.

## Isolated regression evidence

- `students.test.mjs`: two real backend writers sharing only a temporary synthetic SQLite database; capacity contention, individual Matron payment verification/receipts, shared barcode, wrong-room rejection, per-bed checkout/cleaning, private-room compatibility and exact verified-income/Pastel preview reconciliation.
- `students-migration.test.mjs`: a simulated 1.0.4 database retains all pre-existing room/catalog/customer/booking/payment/receipt/exception/account/settings/key/audit fields across repeated initialization. It also verifies nullable credit-revocation metadata, no automatic receipt-snapshot backfill, inherited catalog rate, custom Students-rate preservation and the no-known-dorm-rate case.

The Students feature itself needs no new table or column beyond the existing 1.0.4 bed schema. The consolidated release separately adds nullable credit-revocation columns and a receipt-booking snapshot table for the approved cancellation/amendment corrections; those additions do not rewrite original records.

The original state-aware recovery restriction remains: do not restore bed-unaware application code over a database containing bed bookings, and never automatically replace a database with an older backup over newer transactions.
