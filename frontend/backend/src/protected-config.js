import fs from 'node:fs';import path from 'node:path';import {execFileSync} from 'node:child_process';import {resolveBackupDirectory} from './backup-destination.js';
export function assertProtectedConfig(filename,frontendDir){
 const canonical=fs.realpathSync.native(filename),relative=path.relative(path.resolve(frontendDir),canonical);
 if(relative===''||(!path.isAbsolute(relative)&&relative!=='..'&&!relative.startsWith('..'+path.sep))||fs.lstatSync(filename).isSymbolicLink())throw Error('Protected configuration must not be published or redirected.');
 try{
  resolveBackupDirectory(path.dirname(canonical));
  if(process.platform==='win32'){
   const script=`$ErrorActionPreference='Stop';$acl=[IO.File]::GetAccessControl($env:YWCA_CONFIG_CHECK);$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;$trusted=@($sid,'S-1-5-18','S-1-5-32-544');if($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin $trusted){exit 1};foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -eq 'Deny' -or $rule.IdentityReference.Value -notin $trusted){exit 1}}`;
   const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(SystemRoot|windir|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA)$/i.test(k)));
   execFileSync(path.join(process.env.SystemRoot||'C:\\Windows','System32/WindowsPowerShell/v1.0/powershell.exe'),['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{env:{...env,YWCA_CONFIG_CHECK:canonical},stdio:'ignore',windowsHide:true,timeout:8000});
  }else if(fs.statSync(canonical).mode&0o077)throw Error('Configuration is not private');
  fs.accessSync(canonical,fs.constants.R_OK);
 }catch{throw Error('Could not verify protected local configuration permissions.');}
}
