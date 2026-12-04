# Publication security review

Isolated candidate only. No operational credentials, database, vault or environment was opened.

Use node tools/security/prepare-source.mjs to refresh the explicit path/size/SHA-256 publication proposal after approved source edits, then node tools/security/scan.mjs --output evidence/source-scan.json. On committed CI source, --tracked additionally rejects files outside policy or whose bytes differ from source-allowlist.json. Regenerating a manifest is not approval to commit/publish.

The source manifest excludes itself to avoid a recursive digest; Git binds its bytes. Synthetic fixtures are permitted only through explicit reviewed line hashes in fixture-exceptions.json. Those hashes contain no secrets and fail to match after edits. A protected review is still required for changes to policy/scanner/exceptions/allowlist; scanners are not proof of business-data provenance.

Run --mode tree for a broader local review. Generated logs/evidence and historical patches remain private; excluded local findings are retained redacted in production-sprint/comprehensive-local-scan.json. Existing diagnostics contain synthetic test credentials/tokens and old code snippets; do not remove evidence or silently suppress these findings. Publish only manifest paths, never the entire directory. Dependencies, previous snapshots and built binary output are assessed separately through lockfiles/build/package verification. No claim of exhaustive binary archive or unknown GitHub history certification is made.

Current Git has no objects/commits and no remote. Before any initial commit, review every proposed path and run a staged/tracked scan. If an actual published secret is later found, stop and obtain approval for credential rotation and evidence-preserving history remediation; this tooling never rotates credentials.

Proposed private destination, selected by owner: MasetaClive/ywca-accommodation-management-system. No remote/repository creation, commit or publication occurs until explicit owner approval. Do not run git add . on the Original project.
