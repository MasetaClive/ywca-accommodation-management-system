# Isolated release development and staging

Workspace: C:\Users\ceema\AppData\Local\YWCA-Development\release-2026-11-17
Original source is preserved. This workspace was initialized on development/release-2026-11-17 because the supplied source was not a Git checkout. No commits/pushes were made. SOURCE_BASELINE.json preserves initial hashes; deployment-manifest.json preserves the reviewed End of Shift candidate/baseline hashes.

Install exact dependencies with npm ci in frontend and frontend/backend. Initial tests used already installed dependency junctions. Clean npm ci verification then installed both exact locked trees under clean-install-verification; this workspace now junctions only to those test-owned clean trees; they are not included in the package. Vite cache writes are redirected into this isolated workspace. Use installed Edge for the Playwright configs (or install the supported Playwright browser separately and change only the test config).

Synthetic profiles are generated beneath OS temporary storage, with private NTFS ACLs. No operational DB/schema is copied. Generated pointers/configuration are ignored by Git and excluded from packaging. Tests reject operational schema environment overrides. Browser network routes permit only 127.0.0.1:5297 and 4297; server workers independently enforce test-owned database paths and ports. No operational health/API calls are needed.

From this workspace:

- node tools/prepare-profile.mjs development; node tools/run-profile.mjs development (4231). In a second console run npm run dev from frontend (5231, proxy 4231).
- npm run build from frontend; node tools/prepare-profile.mjs staging; node tools/run-profile.mjs staging (4232, built frontend and API on one loopback origin).
- Synthetic accounts: manager@development.ywca.test / matron@development.ywca.test, with Synthetic-development-Manager-Only-2026! / Synthetic-development-Matron-Only-2026! respectively. Staging replaces development with staging. These are clearly synthetic fixtures, never installation credentials.
- npm test in frontend/backend (158 serial backend/integration tests), npm test in frontend (45 unit tests).
- npm run test:e2e and npm run test:e2e:barcodes in frontend. Each creates a new synthetic fixture and closes its owned backend; physical scanner test is intentionally skipped without hardware.
- node tools/staging-smoke.mjs development; node tools/staging-smoke.mjs staging (full synthetic lifecycle, frozen/supplementary CSVs, online backup, independent recovery and restart).
- node tools/installer-test.mjs (fresh setup safety); node tools/wal-backup-test.mjs (committed WAL and full-row fingerprints).

Use Ctrl+C for manually launched development profiles. Do not start either profile on 4000 or import another checkout's server. Do not run old operational deployment/authentication verifiers. Stop on a conflicting port instead of terminating its owner. All automatic test-owned backends are shut down through private fixture IPC invoking the existing graceful handler; no public shutdown endpoint is added.

Evidence is local and synthetic. Browser traces contain synthetic session tokens and must not be confused with operational evidence. Runtime package omits tests/evidence, node_modules, generated secrets, DBs, Git metadata and caches; the full reproducible test workspace remains here. Do not use npm test from the reduced runtime installation package; use this development workspace for the complete suite.
