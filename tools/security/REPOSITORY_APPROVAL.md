# Repository foundation — approval boundary

Destination selected by owner: private MasetaClive/ywca-accommodation-management-system.

GitHub account authentication was verified read-only and no matching YWCA repository found in that account. Local candidate Git is unborn with zero commits and no remote; dev/staging/main cannot have meaningful histories until an initial snapshot is approved. Nothing has been created, committed or published.

Prepared source: tools/security/source-allowlist.json lists explicit file paths, sizes and SHA-256. The manifest excludes its own digest, which will be bound by the future Git commit. .gitignore is deny-by-default and reveals only these proposed file paths; local qualification logs, before snapshots, databases, keys and generated profiles remain private. New source files require a reviewed policy/manifest refresh. Required regression tests are retained rather than hiding all audit directories.

Prior to owner approval: refresh proposal with node tools/security/prepare-source.mjs --write-gitignore, run scanner and security tests, inspect git status without staging, and verify baseline application source and complete test evidence. Never git add . in the Original workspace.

After separate explicit approval only:

1. Review the exact manifest and stage only its paths plus the manifest itself using literal pathspec arguments (no broad recursive add). Run a staged-file security review; inspect every staged diff.
2. Commit the sanitized snapshot locally on dev; preserve source provenance and qualification reports without secret evidence. Record immutable commit SHA.
3. Prepare staging and main branch refs under approved promotion procedure; protect them after remote creation. Feature/fix branches merge to dev, accepted candidate to staging, release-approved candidate to main.
4. Create the approved private GitHub repository only after confirming owner/name and absence again. Add authenticated remote without embedding tokens, push approved refs, configure PR/check/tag protections, and run hosted CI.
5. Release remains separate: exact approved main commit, clean source, owner release approval, passing complete qualification, offline extracted-package verification and physical acceptance. No automatic deployment.

This document is a procedure, not execution approval. Branch protection/plan/second-reviewer availability and first hosted Actions run remain unverified until owner-authorized repository setup.
