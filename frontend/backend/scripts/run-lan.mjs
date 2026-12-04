import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
process.env.ACCOMMO_DEPLOYMENT='lan';
try {
  await import('../src/server.js');
} catch(error) {
  const line=JSON.stringify({time:new Date().toISOString(),event:'startup-failed',message:error.message});
  console.error(line);
  const dir=process.env.ACCOMMO_LOG_DIR;
  if(dir && path.isAbsolute(dir) && !/^[\\/]{2}/.test(dir)) {
    try {fs.appendFileSync(path.join(dir,'ywca-'+new Date().toISOString().slice(0,10)+'.ndjson'),line+'\n');} catch {}
  }
  // A partially initialized module may have open timers; do not leave a zombie task.
  process.exit(1);
}
