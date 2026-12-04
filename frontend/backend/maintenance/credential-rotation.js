import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import dotenv from 'dotenv';
import { DatabaseSync } from 'node:sqlite';
import { verifiedBackup,verifyDatabase } from '../src/sqlite-backup.js';
import { createToken } from '../src/auth.js';
import jwt from 'jsonwebtoken';

const fail=message=>{throw new Error(message);};
function assertSecrets(input,oldSecret,users) {
  const {managerPassword,matronPassword,jwtSecret}=input || {};
  for(const value of [managerPassword,matronPassword]) {
    if(typeof value!=='string' || value.length<24 || Buffer.byteLength(value)>72) fail('Use distinct password-manager-generated passwords of 24–72 bytes.');
    if(users.some(user=>bcrypt.compareSync(value,user.password_hash))) fail('Replacement passwords must not match any existing password.');
  }
  if(managerPassword===matronPassword || typeof jwtSecret!=='string' || Buffer.byteLength(jwtSecret)<32 ||
    jwtSecret===oldSecret || [managerPassword,matronPassword,'dev-secret-change-me'].includes(jwtSecret)) fail('Use distinct new staff passwords and a fresh JWT secret.');
}

// Only stages new artifacts. It never overwrites or opens the source database for writes.
// Callers must provision and verify output-directory ACLs and encryption beforehand.
export async function stageCredentialRotation({sourceDatabase,sourceEnvironment,outputDirectory,managerId,matronId,secrets}) {
  for(const value of [sourceDatabase,sourceEnvironment,outputDirectory]) if(!path.isAbsolute(value)) fail('Use explicit absolute paths.');
  const directory=fs.realpathSync(outputDirectory);
  if(/(^|[\\/])OneDrive([^\\/]*)?([\\/]|$)/i.test(directory)) fail('Use an approved restricted location outside OneDrive.');
  if(fs.readdirSync(directory).length) fail('The staging directory must be empty.');
  const text=fs.readFileSync(sourceEnvironment,'utf8'), configuration=dotenv.parse(text);
  const jwtLines=text.split(/\r?\n/).filter(line=>/^\s*(export\s+)?JWT_SECRET\s*=/.test(line));
  if(jwtLines.length!==1 || !configuration.JWT_SECRET) fail('Resolve the effective JWT secret configuration before rotation.');
  if(process.env.JWT_SECRET && process.env.JWT_SECRET!==configuration.JWT_SECRET) fail('Inherited JWT configuration differs; resolve before rotation.');
  const source=new DatabaseSync(sourceDatabase,{readOnly:true});
  let copy,backupSource;
  source.exec('BEGIN');
  try {
    const users=source.prepare('SELECT id,role,is_disabled,password_hash FROM users ORDER BY id').all();
    const manager=users.find(u=>u.id===managerId && u.role==='manager' && !u.is_disabled);
    const matron=users.find(u=>u.id===matronId && u.role==='matron' && !u.is_disabled);
    if(!manager || !matron || manager.id===matron.id) fail('Select the verified existing active manager and matron.');
    assertSecrets(secrets,configuration.JWT_SECRET,users);
    const names=source.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(r=>r.name);
    const readRows=(db,name)=>db.prepare('SELECT * FROM "'+name.replaceAll('"','""')+'" ORDER BY rowid').all();
    const baseline=Object.fromEntries(names.map(name=>[name,readRows(source,name)]));
    const verifiedSourceBackup=path.join(directory,await verifiedBackup(source,directory));
    backupSource=new DatabaseSync(verifiedSourceBackup,{readOnly:true});
    const temporaryCopy=path.join(directory,await verifiedBackup(backupSource,directory));
    backupSource.close();backupSource=null;
    const stagedDatabase=path.join(directory,'rotated.db');
    fs.renameSync(temporaryCopy,stagedDatabase);
    copy=new DatabaseSync(stagedDatabase);
    copy.exec('PRAGMA foreign_keys=ON; BEGIN IMMEDIATE');
    try {
      for(const [id,password] of [[manager.id,secrets.managerPassword],[matron.id,secrets.matronPassword]]) {
        copy.prepare('UPDATE users SET password_hash=? WHERE id=?').run(bcrypt.hashSync(password,10),id);
        copy.prepare('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,details,created_at) VALUES (?,?,?,?,?,?)')
          .run(manager.id,'offline-password-rotation','user',id,JSON.stringify({method:'approved-offline-maintenance',status:'success'}),new Date().toISOString());
      }
      if(names.includes('staff_sessions')) copy.exec('DELETE FROM staff_sessions');
      copy.exec('COMMIT');
    } catch(error) {copy.exec('ROLLBACK');throw error;}
    for(const name of names) {
      const actual=readRows(copy,name), expected=baseline[name];
      if(name==='staff_sessions') {if(actual.length) fail('Session invalidation failed.');continue;}
      if(name==='audit_logs') {
        if(JSON.stringify(actual.slice(0,expected.length))!==JSON.stringify(expected)||actual.length!==expected.length+2) fail('Audit preservation failed.');
      } else if(name==='users') {
        const strip=rows=>rows.map(({password_hash,...r})=>r);
        if(JSON.stringify(strip(actual))!==JSON.stringify(strip(expected))) fail('Staff identity or roles changed.');
      } else if(JSON.stringify(actual)!==JSON.stringify(expected)) fail('Historical record preservation failed.');
    }
    for(const [user,password] of [[manager,secrets.managerPassword],[matron,secrets.matronPassword]]) {
      const current=copy.prepare('SELECT password_hash FROM users WHERE id=?').get(user.id);
      if(!bcrypt.compareSync(password,current.password_hash)||bcrypt.compareSync('ChangeMe'+'123!',current.password_hash)) fail('Credential verification failed.');
    }
    const oldToken=createToken(manager,configuration.JWT_SECRET);
    try {jwt.verify(oldToken,secrets.jwtSecret);fail('Old token still valid.');} catch(error) {if(error.message==='Old token still valid.')throw error;}
    jwt.verify(createToken(manager,secrets.jwtSecret),secrets.jwtSecret);
    copy.close();copy=null;
    verifyDatabase(stagedDatabase);
    const managed=['JWT_SECRET','ACCOMMO_HOST','ACCOMMO_DEPLOYMENT','PORT','ACCOMMO_ENABLE_ROOM_KEYS_SCHEMA','ACCOMMO_ENABLE_SHIFT_POSTING_SCHEMA','ACCOMMO_ENABLE_SHIFT_JOURNAL_SCHEMA','ACCOMMO_ENABLE_STAFF_AUDIT_SCHEMA','ADMIN_PASSWORD','MATRON_PASSWORD','ACCOMMO_DB_PATH'];
    const kept=text.split(/\r?\n/).filter(line=>!managed.some(key=>new RegExp('^\\s*(export\\s+)?'+key+'\\s*=').test(line))).join('\n');
    const stagedEnvironment=path.join(directory,'staged.env');
    fs.writeFileSync(stagedEnvironment,kept+'\n'+[
      'JWT_SECRET='+JSON.stringify(secrets.jwtSecret),'ACCOMMO_DB_PATH='+JSON.stringify(stagedDatabase.replaceAll('\\','/')),
      'ACCOMMO_DEPLOYMENT=local','ACCOMMO_HOST=127.0.0.1','PORT=4000',...managed.filter(k=>k.startsWith('ACCOMMO_ENABLE_')).map(k=>k+'=0'),
    ].join('\n')+'\n',{flag:'wx',mode:0o600});
    return {verifiedSourceBackup,stagedDatabase,stagedEnvironment,integrity:'ok',foreignKeys:'ok',sourceUnchanged:true,usersUpdated:2,migrationsActivated:false};
  } finally {copy?.close();backupSource?.close();source.close();}
}
