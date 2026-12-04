import {assertQualifiedRuntime} from '../src/runtime-policy.js';
assertQualifiedRuntime();
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { verifiedBackup,verifyDatabase,makePortable,publishVerifiedSnapshot } from '../src/sqlite-backup.js';
import { resolveBackupDirectory } from '../src/backup-destination.js';

const [command,sourceArg,destArg]=process.argv.slice(2);
let source;
try {
  if(!['backup','stage'].includes(command)||!sourceArg||!destArg) throw new Error('Usage: node scripts/sqlite-maintenance.mjs backup <database> <backup-directory> | stage <verified-backup> <new-db-path>');
  const src=path.resolve(sourceArg);
  const directory = command === 'backup' ? resolveBackupDirectory(destArg) : resolveBackupDirectory(path.dirname(destArg));
  if (command === 'backup' && path.relative(resolveBackupDirectory(process.env.ACCOMMO_BACKUP_DIR), directory) !== '') {
    throw new Error('Backup destination must match ACCOMMO_BACKUP_DIR.');
  }
  const destination = command === 'backup' ? directory : path.join(directory, path.basename(destArg));
  if(!fs.statSync(src).isFile()) throw new Error('Source must be a SQLite file.');
  if(command==='stage' && ['', '-wal','-shm','-journal'].some(s=>fs.existsSync(destination+s))) throw new Error('Staging destination or sidecar already exists; nothing overwritten.');
  source=new DatabaseSync(src,{readOnly:true});
  if(command==='backup') {
    const filename=await verifiedBackup(source,destination);
    console.log(JSON.stringify({event:'backup-verified',path:path.join(destination,filename)}));
  } else {
    verifyDatabase(src);
    await publishVerifiedSnapshot(source,directory,path.basename(destination),partial=>{
      const staged=new DatabaseSync(partial);
      try {
        if(staged.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='staff_sessions'").get())
          staged.exec('DELETE FROM staff_sessions');
      } finally {staged.close();}
      makePortable(partial);
    });
    console.log(JSON.stringify({event:'recovery-copy-verified',path:destination,sessionsCleared:true}));
  }
} catch(error) {
  console.error(JSON.stringify({event:'sqlite-maintenance-failed',message:error.message}));
  process.exitCode=1;
} finally {
  source?.close();
}
