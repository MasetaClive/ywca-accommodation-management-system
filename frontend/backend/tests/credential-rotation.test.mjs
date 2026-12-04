import {restrictFixtureDirectory} from './helpers/private-directory.mjs';
import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomBytes,createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import bcrypt from 'bcryptjs';
import dotenv from 'dotenv';
import jwt from 'jsonwebtoken';
import {createToken,initializeStaffAudit} from '../src/auth.js';
import {verifiedBackup} from '../src/sqlite-backup.js';
import {stageCredentialRotation} from '../maintenance/credential-rotation.js';
import {prepareEvidence,verifyEvidence} from '../maintenance/evidence.js';
import {createIsolatedDbEnv,fingerprintLiveDb,assertLiveDbUnchanged,cleanupIsolatedDb,BACKEND_DIR} from './helpers/db-isolation.mjs';
const iso=createIsolatedDbEnv('credential-rotation'),live=fingerprintLiveDb();restrictFixtureDirectory(iso.tempDir);
after(async()=>{try{assertLiveDbUnchanged(live);}finally{await cleanupIsolatedDb(iso);}});
const fresh=()=>({managerPassword:randomBytes(24).toString('base64url'),matronPassword:randomBytes(24).toString('base64url'),jwtSecret:randomBytes(32).toString('hex')});
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
let sourceDatabase,sourceEnvironment,oldSecret,baseline;
function rows(db,t){return db.prepare('SELECT * FROM "'+t+'" ORDER BY rowid').all();}
test('synthetic verified online backup preserves independent counts and row fingerprints',async()=>{
 sourceDatabase=iso.dbPath;
 const {db,initializeDatabase,closeDatabase}=await import('../src/db.js');
 initializeDatabase({ADMIN_EMAIL:'synthetic-manager@maintenance.test',ADMIN_PASSWORD:'ChangeMe123!',MATRON_EMAIL:'synthetic-matron@maintenance.test',MATRON_PASSWORD:'ChangeMe123!'});
 const now=new Date().toISOString();
 const client=Number(db.prepare("INSERT INTO clients(name,created_at) VALUES('SYNTHETIC Maintenance Guest',?)").run(now).lastInsertRowid);
 const booking=Number(db.prepare("INSERT INTO bookings(room_id,client_id,guest_name,source,expected_nights,status,check_in_expected_at,created_at,created_by_user_id,total_amount,required_amount) VALUES(1,?,'SYNTHETIC Maintenance Guest','manual',1,'expected',?,?,2,50,50)").run(client,now,now).lastInsertRowid);
 db.prepare("INSERT INTO payments(booking_id,amount,method,paid_at,created_by_user_id,status) VALUES(?,50,'cash',?,2,'verified')").run(booking,now);
 const directory=path.join(iso.tempDir,'source-backup');fs.mkdirSync(directory);
 const raw=new DatabaseSync(sourceDatabase,{readOnly:true});let verified;
 try{verified=path.join(directory,await verifiedBackup(raw,directory));}finally{raw.close();closeDatabase();}
 const copy=new DatabaseSync(sourceDatabase,{readOnly:true}),backup=new DatabaseSync(verified,{readOnly:true});
 try {
  assert.equal(copy.prepare('PRAGMA integrity_check').get().integrity_check,'ok');assert.equal(copy.prepare('PRAGMA foreign_key_check').all().length,0);
  const names=copy.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map(r=>r.name);
  baseline=Object.fromEntries(names.map(t=>[t,digest(rows(copy,t))]));
  for(const name of names)assert.equal(digest(rows(backup,name)),baseline[name]);
  const check=spawnSync('python',['-c',`import sqlite3,json,sys
c=sqlite3.connect(sys.argv[1]);c.execute('PRAGMA query_only=ON')
assert c.execute('PRAGMA integrity_check').fetchone()[0]=='ok'
assert not c.execute('PRAGMA foreign_key_check').fetchall()
names=[r[0] for r in c.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")]
print(json.dumps({t:c.execute('SELECT count(*) FROM "'+t.replace('"','""')+'"').fetchone()[0] for t in names}))
c.close()`,verified],{encoding:'utf8'});
  assert.equal(check.status,0);assert.deepEqual(JSON.parse(check.stdout),Object.fromEntries(names.map(t=>[t,rows(copy,t).length])));
 }finally{copy.close();backup.close();}
 oldSecret=randomBytes(32).toString('hex');sourceEnvironment=path.join(iso.tempDir,'fixture.env');fs.writeFileSync(sourceEnvironment,'JWT_SECRET='+oldSecret+'\nADMIN_PASSWORD=seed-fixture\nACCOMMO_ENABLE_ROOM_KEYS_SCHEMA=1\n');
});
test('offline staging rotates only copied credentials/configuration, preserving identities, history and original backup',async()=>{
 const secrets=fresh(),out=path.join(iso.tempDir,'staged');fs.mkdirSync(out);
 const result=await stageCredentialRotation({sourceDatabase,sourceEnvironment,outputDirectory:out,managerId:1,matronId:2,secrets});
 const source=new DatabaseSync(sourceDatabase,{readOnly:true}),db=new DatabaseSync(result.stagedDatabase,{readOnly:true}),backup=new DatabaseSync(result.verifiedSourceBackup,{readOnly:true});
 try{
  for(const [table,hash] of Object.entries(baseline)){
   assert.equal(digest(rows(source,table)),hash);
   assert.equal(digest(rows(backup,table)),hash);
   if(!['users','audit_logs','staff_sessions'].includes(table))assert.equal(digest(rows(db,table)),hash);
  }
  for(const [id,password] of [[1,secrets.managerPassword],[2,secrets.matronPassword]]){
   const before=source.prepare('SELECT * FROM users WHERE id=?').get(id),after=db.prepare('SELECT * FROM users WHERE id=?').get(id);
   assert.equal(bcrypt.compareSync(password,after.password_hash),true);
   assert.equal(bcrypt.compareSync('ChangeMe'+'123!',after.password_hash),false);
   const strip=({password_hash,...r})=>r;assert.equal(digest(strip(before)),digest(strip(after)));
  }
  const config=dotenv.parse(fs.readFileSync(result.stagedEnvironment));
  assert.equal(config.JWT_SECRET===secrets.jwtSecret,true);
  for(const key of ['ACCOMMO_ENABLE_ROOM_KEYS_SCHEMA','ACCOMMO_ENABLE_STAFF_AUDIT_SCHEMA','ACCOMMO_ENABLE_SHIFT_JOURNAL_SCHEMA','ACCOMMO_ENABLE_SHIFT_POSTING_SCHEMA'])assert.equal(config[key],'0');
  assert.equal(config.ACCOMMO_HOST,'127.0.0.1');assert.equal(config.ADMIN_PASSWORD,undefined);
  const actor=source.prepare('SELECT * FROM users WHERE id=1').get();
  assert.throws(()=>jwt.verify(createToken(actor,oldSecret),config.JWT_SECRET));
  assert.equal(jwt.verify(createToken(actor,config.JWT_SECRET),config.JWT_SECRET).sub,1);
  assert.equal(rows(db,'audit_logs').length,rows(source,'audit_logs').length+2);
 }finally{source.close();db.close();backup.close();}
});
test('existing sessions are cleared in the rotated copy without applying staff migration there',async()=>{
 const db=new DatabaseSync(sourceDatabase);
 try{initializeStaffAudit(db);db.prepare('INSERT INTO staff_sessions VALUES (?,?,?)').run('synthetic-digest',1,'2099-01-01T00:00:00Z');}finally{db.close();}
 const out=path.join(iso.tempDir,'sessions');fs.mkdirSync(out);
 const result=await stageCredentialRotation({sourceDatabase,sourceEnvironment,outputDirectory:out,managerId:1,matronId:2,secrets:fresh()});
 const rotated=new DatabaseSync(result.stagedDatabase,{readOnly:true}),source=new DatabaseSync(sourceDatabase,{readOnly:true});
 try{assert.equal(rows(rotated,'staff_sessions').length,0);assert.equal(rows(source,'staff_sessions').length,1);}
 finally{rotated.close();source.close();}
});
test('identical passwords fail before staging and CLI never echoes malformed secret input',async()=>{
 const out=path.join(iso.tempDir,'rejected');fs.mkdirSync(out);const secrets=fresh();secrets.matronPassword=secrets.managerPassword;
 await assert.rejects(stageCredentialRotation({sourceDatabase,sourceEnvironment,outputDirectory:out,managerId:1,matronId:2,secrets}),/distinct/);
 assert.equal(fs.readdirSync(out).length,0);
 const child=spawnSync(process.execPath,['maintenance/stage-rotation.mjs'],{cwd:BACKEND_DIR,input:JSON.stringify({secrets}),encoding:'utf8'});
 assert.equal(child.status,1);
 for(const value of Object.values(secrets))assert.equal((child.stdout+child.stderr).includes(value),false);
});
test('audit failure rolls back both password updates on the disposable database',async()=>{
 const db=new DatabaseSync(sourceDatabase),before=digest(rows(db,'users'));
 db.exec("CREATE TRIGGER rotation_fixture_failure BEFORE INSERT ON audit_logs WHEN NEW.action='offline-password-rotation' BEGIN SELECT RAISE(ABORT,'fixture failure'); END");
 db.close();
 const out=path.join(iso.tempDir,'rollback');fs.mkdirSync(out);
 await assert.rejects(stageCredentialRotation({sourceDatabase,sourceEnvironment,outputDirectory:out,managerId:1,matronId:2,secrets:fresh()}));
 const staged=new DatabaseSync(path.join(out,'rotated.db'),{readOnly:true});
 try{assert.equal(digest(rows(staged,'users')),before);}finally{staged.close();}
});
test('encrypted evidence is authenticated, verified and preserves original bytes/timestamps',()=>{
 const source=path.join(iso.tempDir,'synthetic.log'),out=path.join(iso.tempDir,'evidence.aes.json');
 const text='Synthetic sensitive evidence only';fs.writeFileSync(source,text);
 const hash=digest(fs.readFileSync(source)),mtime=fs.statSync(source).mtimeMs,key=randomBytes(32);
 const metadata=prepareEvidence([source],out,key);
 assert.equal(metadata.length,1);assert.equal(metadata[0].data,undefined);
 assert.equal(fs.readFileSync(out,'utf8').includes(text),false);
 assert.equal(verifyEvidence(out,key).length,1);
 assert.throws(()=>verifyEvidence(out,randomBytes(32)));
 assert.equal(digest(fs.readFileSync(source)),hash);assert.equal(fs.statSync(source).mtimeMs,mtime);
});
