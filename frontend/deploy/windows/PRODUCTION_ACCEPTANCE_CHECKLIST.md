# Mandatory Version 1 production acceptance

Record date, operator, release SHA/version, runtime, host mode and evidence. Unchecked items are not passes. Use disposable synthetic data before separately approved real installation. G01–G11 remain deferred; no Sage/Pastel integration.

| Gate | Automated evidence available | Required physical / target acceptance |
|---|---|---|
| Fresh offline installation | Initializer23 assertions, package extracted smoke, no seed/default business data | Install extracted signed/checksummed candidate with no internet dependency on selected Windows host |
| Cold boot / no-login startup | Prepared AtStartup task, IgnoreNew, bounded retry and marker suppression | Reboot disposable target; do not log in; second PC confirms HTTPS and one listener; inspect task principal/results |
| Dedicated server OR Manager PC | Same software/central DB architecture | Chosen mode workload, sleep/power/UPS and shared-use RAM/CPU performance; test during realistic concurrent user workload |
| Manager/Matron on different PCs | Role/API/browser synthetic tests | Separate client browsers; correct pages/forbidden actions; explicit logout/session handling |
| Trusted HTTPS | SAN/key/date and secure-origin tests | Both clients trust actual hostname/chain; no browser warnings, no TLS bypass; renewal custodian/drill |
| Concurrent bookings/payments | Transaction/conflict/idempotency regression | Simultaneous two-PC room/payment flows with synthetic fixtures; correct totals, no duplicates |
| Cross-computer refresh | Stale/focus/offline/backoff regressions | Other PC sees changes; drafts preserved; correct visible errors after network interruption |
| Barcode | Software generation/scan/authorization/revocation tests | Actual USB keyboard scanner, full numeric Code128C/Enter, wrong/revoked rejection without real guest operations |
| Printing | Browser print UI/software tested | Actual receipt printer and room-key label printer, readable dimensions/quiet zones; scan printed label |
| Network interruption | Isolated disconnect/retry preservation | Disconnect client; safe feedback and reconnection; inspect payments before retry after uncertain response |
| Backups / independent recovery | Online committed-WAL/integrity/FK/record tests | Actual scheduled backup, offline encrypted copy/key recovery and restore to separate protected path/host; measured RPO/RTO |
| Monitor / resource alerts | Threshold and4000ms health tests | Confirm task failures/warnings surfaced to named operator, disk/backup age/TLS expiry response; sustained production-sized workload |
| Maintenance / recovery | Marker suppression/health/backups and regression | Graceful drain, disabled retry, approved restart/update/rollback and normal bounded crash retry on disposable install |
| Staff workflows | F01–F10, M01–M09, N01–N04 complete matrix | Owner executes real reception/shift/report scenarios using synthetic data and signs acceptance; no credential disclosure |

Release requires all mandatory automated gates passing at the immutable accepted commit plus these target/hardware approvals. GitHub never deploys automatically. No production acceptance is claimed merely because scripts parse or synthetic tests pass.
