import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { backup, DatabaseSync } from 'node:sqlite';
import { resolveBackupDirectory } from './backup-destination.js';

export function verifyDatabase(filename) {
  const copy=new DatabaseSync(filename,{readOnly:true});
  try {
    const integrity=copy.prepare('PRAGMA integrity_check').all();
    if(integrity.length!==1 || integrity[0].integrity_check!=='ok' || copy.prepare('PRAGMA foreign_key_check').get())
      throw new Error('SQLite verification failed.');
  } finally {copy.close();}
}

export function makePortable(filename) {
  const copy=new DatabaseSync(filename);
  try {
    if(copy.prepare("PRAGMA journal_mode=DELETE").get().journal_mode!=="delete") throw new Error("Could not finalize backup as a standalone SQLite file.");
  } finally {copy.close();}
}

export async function verifiedBackup(connection,directory) {
  const filename='backup-'+new Date().toISOString().replace(/[:.]/g,'-')+'-'+randomUUID()+'.db';
  return publishVerifiedSnapshot(connection, directory, filename);
}

export async function publishVerifiedSnapshot(connection, directory, filename, prepare = makePortable) {
  if (!/^[a-z0-9][a-z0-9._-]*\.db$/i.test(filename) ||
      /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])\./i.test(filename)) throw new Error('Invalid snapshot filename.');
  directory = resolveBackupDirectory(directory);
  const identity = fs.statSync(directory, { bigint: true });
  const staging = fs.mkdtempSync(path.join(directory, '.ywca-backup-'));
  const stagingIdentity = fs.lstatSync(staging, { bigint: true });
  const partial = path.join(staging, 'snapshot.partial');
  const target = path.join(directory, filename);
  function checkIdentity() {
    for (const [name, initial] of [[directory, identity], [staging, stagingIdentity]]) {
      const current = fs.lstatSync(name, { bigint: true });
      if (!current.isDirectory() || current.isSymbolicLink() ||
          current.dev !== initial.dev || current.ino !== initial.ino) throw new Error('Backup directory changed.');
    }
    if (path.relative(staging, fs.realpathSync.native(staging)) !== '') throw new Error('Backup staging was redirected.');
  }
  try {
    checkIdentity();
    await backup(connection,partial);
    checkIdentity();
    prepare(partial);
    verifyDatabase(partial);
    resolveBackupDirectory(directory);
    checkIdentity();
    // The verified snapshot becomes visible atomically, and an existing file wins.
    fs.linkSync(partial,target);
    return filename;
  } finally {
    // Clean up only files created by this attempt, and never follow a changed path.
    try {
      checkIdentity();
      for(const suffix of ['','-wal','-shm','-journal']) fs.rmSync(partial+suffix,{force:true});
      fs.rmdirSync(staging);
    } catch {
      console.error('A private backup staging directory requires administrator review.');
    }
  }
}
