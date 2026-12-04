# YWCA Version 1 candidate release notes

Accepted functional scope preserves F01–F10, M01–M09, N01–N04 and the approved Spacious Navy interface. G01–G11 remain deferred. Sage/Pastel importing/direct integration remains excluded; existing customer CSV reports are not claimed Sage-compatible.

This sprint adds source-security/CI/release tooling and essential Windows operations preparation, not new business features. The exact published version/source SHA/runtime and schema compatibility are identified by RELEASE_MANIFEST.json. Any existing-database migration requires the separately reviewed release-specific upgrade plan; no release script may activate unrelated schema flags.

Mandatory local acceptance: owner interface/workflows, two-PC trusted HTTPS/roles/concurrency/synchronization, cold boot/unattended startup, printing/scanning, network interruption, backup restoration and production-sized/shared-host resources. Automated synthetic verification does not certify physical hardware or target Windows configuration.
