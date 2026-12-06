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
