import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const validator = fs.readFileSync(path.join(root, 'tools/ci/Validate-ReleaseActor.ps1'), 'utf8');
const powershell = path.join(process.env.WINDIR || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

function validate(allowlist, actor = 'MasetaClive') {
  const result = spawnSync(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', validator], {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
    env: { ...process.env, RELEASE_AUTHORIZED_ACTORS: allowlist, RELEASE_ACTOR: actor },
  });
  assert.ifError(result.error);
  return result;
}

test('release actor allowlist uses Windows PowerShell 5.1 and exact matching', async t => {
  if (process.platform !== 'win32') {
    t.skip('Windows PowerShell 5.1 is required for this regression');
    return;
  }

  await t.test('accepts one authorized actor', () => assert.equal(validate('["MasetaClive"]').status, 0));
  await t.test('accepts one actor from a multiple-actor list', () => assert.equal(validate('["OtherOwner","MasetaClive"]').status, 0));
  await t.test('rejects an unauthorized actor', () => assert.notEqual(validate('["OtherOwner"]').status, 0));
  await t.test('rejects case-mismatched actor names', () => assert.notEqual(validate('["masetaclive"]').status, 0));
  await t.test('rejects malformed JSON', () => assert.notEqual(validate('["MasetaClive"').status, 0));
  await t.test('rejects an empty list', () => assert.notEqual(validate('[]').status, 0));
  await t.test('rejects non-string entries', () => assert.notEqual(validate('["MasetaClive",7]').status, 0));
  await t.test('rejects duplicate entries', () => assert.notEqual(validate('["MasetaClive","MasetaClive"]').status, 0));
});

test('release workflow validates inline inputs before checkout and authorizes checked-out source before any project work', () => {
  const workflow = fs.readFileSync(path.join(root, '.github/workflows/release.yml'), 'utf8');
  const quality = fs.readFileSync(path.join(root, '.github/workflows/quality.yml'), 'utf8');
  const steps = workflow.split(/^      - /m).slice(1);
  assert.match(workflow, /environment: release-approval/);
  assert.match(workflow, /if: github.ref == 'refs\/heads\/main'/);
  assert.match(steps[0], /APPROVE OFFLINE PACKAGE/);
  assert.match(steps[0], /Immutable commit required/);
  assert.doesNotMatch(steps[0], /tools\/|\.ps1|\bnode\b/);
  assert.match(steps[1], /^uses: actions\/checkout@/);
  assert.match(steps[1], /ref: \$\{\{ inputs.commit \}\}/);
  assert.match(steps[1], /fetch-depth: 0/);
  assert.match(steps[1], /persist-credentials: false/);
  assert.match(steps[2], /RELEASE_ACTOR: \$\{\{ github.actor \}\}/);
  assert.match(steps[2], /RELEASE_AUTHORIZED_ACTORS: \$\{\{ vars.YWCA_RELEASE_AUTHORIZED_ACTORS \}\}/);
  assert.ok(steps[2].indexOf('git merge-base --is-ancestor') < steps[2].indexOf('Validate-ReleaseActor.ps1'));
  assert.ok(steps[2].indexOf('git rev-parse HEAD') < steps[2].indexOf('Validate-ReleaseActor.ps1'));
  assert.match(steps[2], /& \(Join-Path \$env:GITHUB_WORKSPACE 'tools\/ci\/Validate-ReleaseActor.ps1'\)/);
  assert.match(steps[3], /Bootstrap-Runtime.ps1/);
  const edge = steps.findIndex(step => step.startsWith('name: Verify Microsoft Edge channel'));
  const qualify = steps.findIndex(step => step.includes('run.mjs --suite all --install'));
  const build = steps.findIndex(step => step.includes('tools/release/package.mjs'));
  const diagnostics = steps.findIndex(step => step.startsWith('name: Retain allowlisted qualification diagnostics'));
  const upload = steps.findIndex(step => step.startsWith('name: Retain verified offline release artifacts'));
  assert.ok(edge > 3 && qualify > edge && diagnostics > qualify && build > diagnostics && upload > build);
  assert.match(steps[diagnostics], /if: always\(\)/);
  assert.match(steps[diagnostics], /uses: actions\/upload-artifact@/);
  assert.match(steps[diagnostics], /evidence\/ci\/public\/qualification\.json/);
  assert.doesNotMatch(steps[diagnostics], /artifacts\/release/);
  assert.match(steps[build], /success\(\).*steps\.qualification\.outcome == 'success'/);
  assert.match(steps[upload], /uses: actions\/upload-artifact@/);
  assert.match(steps[upload], /path: artifacts\/release\/\*/);
  assert.doesNotMatch(steps[upload], /if: always\(\)/);
  assert.equal(steps[edge].trim(), quality.split(/^      - /m).find(step => step.startsWith('name: Verify Microsoft Edge channel')).trim());
});
