import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { resolveBackupDirectory } from '../src/backup-destination.js';
import { publishVerifiedSnapshot, verifiedBackup } from '../src/sqlite-backup.js';
import { createIsolatedDbEnv, cleanupIsolatedDb } from './helpers/db-isolation.mjs';
import { restrictFixtureDirectory } from './helpers/private-directory.mjs';

async function fixture(run) {
  const iso = createIsolatedDbEnv('backup-security');
  try {
    restrictFixtureDirectory(iso.tempDir);
    await run(iso.tempDir);
  } finally {
    await cleanupIsolatedDb(iso);
  }
}

test('backup policy rejects absent paths, traversal, synced folders and junction escapes', () => fixture(directory => {
  assert.equal(resolveBackupDirectory(directory), directory);
  const sync = path.join(directory, 'OneDrive');
  fs.mkdirSync(sync);
  const link = path.join(directory, 'redirected');
  fs.symlinkSync(sync, link, process.platform === 'win32' ? 'junction' : 'dir');
  for (const candidate of [undefined, 'relative', directory + path.sep + '..', sync, link, path.join(directory, 'missing')]) {
    assert.throws(() => resolveBackupDirectory(candidate));
  }
}));

test('backup policy rejects a directory with inadequate or broad permissions', () => fixture(directory => {
  if (process.platform === 'win32') {
    execFileSync('icacls.exe', [directory, '/grant:r', '*S-1-1-0:(OI)(CI)R'], { stdio: 'pipe' });
    try { assert.throws(() => resolveBackupDirectory(directory)); }
    finally { execFileSync('icacls.exe', [directory, '/remove:g', '*S-1-1-0'], { stdio: 'pipe' }); }
    const sid = execFileSync('whoami.exe', ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8' }).match(/S-1-\d+(?:-\d+)+/)[0];
    execFileSync('icacls.exe', [directory, '/grant:r', `*${sid}:(OI)(CI)RX`], { stdio: 'pipe' });
    try { assert.throws(() => resolveBackupDirectory(directory)); }
    finally { restrictFixtureDirectory(directory); }
  } else {
    fs.chmodSync(directory, 0o755);
    assert.throws(() => resolveBackupDirectory(directory));
  }
}));

test('verified backups contain committed WAL rows and preserve other files on collision or failure', () => fixture(async directory => {
  const source = new DatabaseSync(path.join(directory, 'source.db'));
  try {
    source.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; PRAGMA foreign_keys=ON;');
    source.exec('CREATE TABLE parent(id INTEGER PRIMARY KEY); CREATE TABLE child(parent_id REFERENCES parent(id));');
    source.exec('INSERT INTO parent VALUES(1); INSERT INTO child VALUES(1);');
    assert.ok(fs.statSync(path.join(directory, 'source.db-wal')).size > 0);
    const historical = path.join(directory, 'existing.db');
    fs.writeFileSync(historical, 'historical marker');
    const filename = await verifiedBackup(source, directory);
    assert.match(filename, /^backup-[a-z0-9-]+\.db$/i);
    const result = new DatabaseSync(path.join(directory, filename), { readOnly: true });
    try {
      assert.equal(result.prepare('SELECT count(*) AS n FROM child').get().n, 1);
      assert.equal(result.prepare('SELECT count(*) AS n FROM parent').get().n, 1);
      assert.equal(result.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
      assert.deepEqual(result.prepare('PRAGMA foreign_key_check').all(), []);
    } finally { result.close(); }
    await assert.rejects(publishVerifiedSnapshot(source, directory, 'existing.db'), {code:'EEXIST'});
    await assert.rejects(publishVerifiedSnapshot(source, directory, 'interrupted.db', () => {
      throw Error('Interrupted before publication');
    }), /Interrupted/);
    source.exec('PRAGMA foreign_keys=OFF; INSERT INTO child VALUES(99);');
    await assert.rejects(publishVerifiedSnapshot(source, directory, 'invalid.db'), /verification failed/);
    assert.equal(fs.readFileSync(historical, 'utf8'), 'historical marker');
    assert.ok(fs.existsSync(path.join(directory, filename)));
    assert.ok(!fs.readdirSync(directory).some(name => name.startsWith('.ywca-backup-') || name === 'interrupted.db' || name === 'invalid.db'));
  } finally { source.close(); }
}));
