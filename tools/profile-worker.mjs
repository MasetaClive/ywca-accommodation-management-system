import fs from 'node:fs';import path from 'node:path';import os from 'node:os';
const f=process.argv[2],p=JSON.parse(fs.readFileSync(f));if(!p.syntheticOnly||!path.resolve(p.database).startsWith(path.resolve(os.tmpdir())+path.sep)||![4231,4232].includes(p.port)||!fs.existsSync(path.join(path.dirname(p.database),'SYNTHETIC-ONLY.json')))throw Error('Synthetic profile isolation failed.');
process.argv=[process.argv[0],new URL('../frontend/backend/scripts/start-release.mjs',import.meta.url).pathname,'--config',p.environment];
process.on('message',m=>{if(m?.type==='close-synthetic-profile'){process.emit('SIGINT');process.disconnect();}});
await import('../frontend/backend/scripts/start-release.mjs');
