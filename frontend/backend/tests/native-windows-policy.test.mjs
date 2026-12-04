import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {restrictFixtureDirectory} from './helpers/private-directory.mjs';
import {resolveBackupDirectory} from '../src/backup-destination.js';
import {assertProtectedConfig} from '../src/protected-config.js';

// One grouped qualification case: Windows guard semantics, not a new business policy.
test('native Windows policy keeps ACL/sync/reparse restrictions without provider module autoload', {timeout:90000},()=>{
 assert.equal(process.platform,'win32','Qualified Windows policy lane is required.');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'ywca-native-policy-'));
 const directory=path.join(root,'private');fs.mkdirSync(directory);
 restrictFixtureDirectory(root);restrictFixtureDirectory(directory);
 const filename=path.join(directory,'synthetic.env');fs.writeFileSync(filename,'SYNTHETIC_ONLY=true');
 const sid=execFileSync('whoami.exe',['/user','/fo','csv','/nh'],{encoding:'utf8',windowsHide:true}).match(/S-1-\d+(?:-\d+)+/)[0];
 const powershell=path.join(process.env.SystemRoot||'C:\\Windows','System32/WindowsPowerShell/v1.0/powershell.exe');
 const directorySource=fs.readFileSync(new URL('../src/backup-destination.js',import.meta.url),'utf8');
 const fileSource=fs.readFileSync(new URL('../src/protected-config.js',import.meta.url),'utf8');
 function extract(source){const match=source.match(/const script\s*=\s*`([\s\S]*?)`;/);assert(match,'Embedded checker must remain discoverable.');assert(!match[1].includes('${'),'Checker is a constant script, never interpolated input.');return Function('return `'+match[1]+'`;')();}
 const directoryScript=extract(directorySource),fileScript=extract(fileSource);
 assert(directoryScript.includes("OpenSubKey('Software\\Microsoft\\OneDrive\\Accounts', $false)"),'Native registry API receives single path separators.');
 assert(!/Get-Item|Test-Path|Get-ChildItem|Get-Acl/.test(directoryScript+'\n'+fileScript),'Provider cmdlets must not return.');
 assert(directorySource.includes('timeout: 8000')&&fileSource.includes('timeout:8000'),'Existing child timeout is unchanged.');
 const allowed=/^(SystemRoot|windir|SystemDrive|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|OneDrive|OneDriveConsumer|OneDriveCommercial)$/i;
 const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>allowed.test(k)));
 function check(script,variables,expected,label){let passed=true;try{execFileSync(powershell,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from("$PSModuleAutoLoadingPreference='None';\n"+script,'utf16le').toString('base64')],{env:{...env,...variables},stdio:'ignore',windowsHide:true,timeout:8000});}catch{passed=false;}assert.equal(passed,expected,label);}
 const dirCheck=(expected,label,extra={})=>check(directoryScript,{YWCA_BACKUP_CHECK_PATH:directory,...extra},expected,label);
 const configCheck=(expected,label)=>check(fileScript,{YWCA_CONFIG_CHECK:filename},expected,label);
 const acl=(target,...args)=>execFileSync('icacls.exe',[target,...args],{stdio:'ignore',windowsHide:true});
 try{
  assert.equal(resolveBackupDirectory(directory),directory,'Complete JS/native guard accepts protected synthetic directory.');
  assert.doesNotThrow(()=>assertProtectedConfig(filename,path.join(root,'unpublished-frontend')),'Complete config guard accepts private synthetic file.');
  dirCheck(true,'Valid directory works with module autoload disabled.');configCheck(true,'Valid file ACL works without Get-Acl autoload.');
  acl(directory,'/grant', '*S-1-1-0:(OI)(CI)R');dirCheck(false,'Untrusted allow ACE remains forbidden.');acl(directory,'/remove:g','*S-1-1-0');
  acl(directory,'/deny','*S-1-5-18:R');dirCheck(false,'Even a trusted SID deny ACE is forbidden.');acl(directory,'/remove:d','*S-1-5-18');
  acl(directory,'/grant:r','*'+sid+':(OI)(CI)RX');dirCheck(false,'Explicit current-user Modify requirement is preserved.');
  acl(directory,'/grant:r','*'+sid+':(CI)M');dirCheck(false,'Both object and container inheritance are required.');
  acl(directory,'/grant:r','*'+sid+':(OI)(CI)M');dirCheck(true,'Explicit Modify with both inheritance flags remains sufficient.');
  acl(directory,'/grant:r','*'+sid+':(OI)(CI)F');
  acl(filename,'/grant','*S-1-1-0:R');configCheck(false,'Broad file ACL remains forbidden.');acl(filename,'/remove:g','*S-1-1-0');
  acl(filename,'/deny','*S-1-5-18:R');configCheck(false,'File deny ACE remains forbidden.');acl(filename,'/remove:d','*S-1-5-18');
  for(const key of ['OneDrive','OneDriveConsumer','OneDriveCommercial'])dirCheck(false,key+' root/subdirectory rejection is preserved.',{[key]:root});
  const junction=path.join(root,'junction');fs.symlinkSync(directory,junction,'junction');
  check(directoryScript,{YWCA_BACKUP_CHECK_PATH:junction},false,'Native ancestor walk rejects a junction.');
  assert.throws(()=>resolveBackupDirectory(junction),'Complete JS guard also rejects redirected paths.');
  configCheck(true,'Private file remains usable after removing test-only ACEs.');
 } finally {
  // This root and all ACE changes are synthetic and owned by this case. Never touch actual account policies.
  fs.rmSync(root,{recursive:true,force:true});
 }
});
