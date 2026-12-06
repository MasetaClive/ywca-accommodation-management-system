import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const workspace = fileURLToPath(new URL('../../../', import.meta.url));
const windows = process.platform === 'win32';
const syncFolder = /^(?:OneDrive(?:\s.*)?|Dropbox(?:\s.*)?|Google Drive|iCloudDrive|iCloud Drive)$/i;

function inside(candidate, root) {
  const relative = path.relative(root, candidate);
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep));
}

function inspectWindowsDirectory(directory) {
  // Pass the path as data, not PowerShell source.
  const script = `
    $ErrorActionPreference = 'Stop'
    $p = $env:YWCA_BACKUP_CHECK_PATH
    $drive = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($p))
    if ($drive.DriveType -ne 'Fixed' -or $drive.DriveFormat -ne 'NTFS') { exit 1 }
    $item = [IO.DirectoryInfo]::new($p)
    while ($item) {
      $item.Refresh()
      if (!$item.Exists -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { exit 1 }
      $item = $item.Parent
    }
    $roots = @($env:OneDrive, $env:OneDriveConsumer, $env:OneDriveCommercial)
    $accounts = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Software\\Microsoft\\OneDrive\\Accounts', $false)
    if ($accounts) {
      try {
        foreach ($name in $accounts.GetSubKeyNames()) {
          $account = $accounts.OpenSubKey($name, $false)
          if (!$account) { exit 1 }
          try { $roots += $account.GetValue('UserFolder') }
          finally { $account.Dispose() }
        }
      } finally { $accounts.Dispose() }
    }
    foreach ($root in $roots) {
      if (!$root) { continue }
      $root = [IO.Path]::GetFullPath($root).TrimEnd([char]92)
      if ($p.Equals($root, 'OrdinalIgnoreCase') -or $p.StartsWith($root + [char]92, 'OrdinalIgnoreCase')) { exit 1 }
    }
    $acl = [IO.Directory]::GetAccessControl($p)
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $trusted = @($sid, 'S-1-5-18', 'S-1-5-32-544')
    if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin $trusted) { exit 1 }
    $writer = $false
    foreach ($rule in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
      if ($rule.AccessControlType -eq 'Deny') { exit 1 }
      if ($rule.IdentityReference.Value -notin $trusted) { exit 1 }
      if ($rule.IdentityReference.Value -eq $sid -and
          $rule.PropagationFlags -eq 'None' -and
          ($rule.InheritanceFlags -band 3) -eq 3 -and
          ($rule.FileSystemRights -band [Security.AccessControl.FileSystemRights]::Modify) -eq [Security.AccessControl.FileSystemRights]::Modify) {
        $writer = $true
      }
    }
    if (!$writer) { exit 1 }
  `;
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const windowsEnvironment = /^(SystemRoot|windir|SystemDrive|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|OneDrive|OneDriveConsumer|OneDriveCommercial)$/i;
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => windowsEnvironment.test(key)));
  try {
    execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
      env: { ...env, YWCA_BACKUP_CHECK_PATH: directory }, stdio: 'ignore', windowsHide: true, timeout: 8000,
    });
  } catch {
    throw new Error('Windows could not verify the protected backup directory.');
  }
}

export function resolveBackupDirectory(value) {
  if (typeof value !== 'string' || !path.isAbsolute(value) ||
      /^[\\/]{2}/.test(value) || value.split(/[\\/]/).some(part => part === '..' || part === '.')) {
    throw new Error('An absolute protected backup directory is required.');
  }
  const directory = path.resolve(value);
  if (directory === path.parse(directory).root || inside(directory, workspace) ||
      directory.split(path.sep).some(part => syncFolder.test(part))) {
    throw new Error('Backup directory is outside the approved storage policy.');
  }
  for (let current = directory; current !== path.dirname(current); current = path.dirname(current)) {
    const stat = fs.lstatSync(current);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Backup path contains a link or non-directory.');
  }
  const canonical = fs.realpathSync.native(directory);
  if (path.relative(directory, canonical) !== '') throw new Error('Backup directory is redirected.');
  if (windows) inspectWindowsDirectory(canonical);
  else {
    const stat = fs.statSync(canonical);
    if (stat.uid !== process.getuid() || (stat.mode & 0o077)) throw new Error('Backup directory is not private.');
  }
  fs.accessSync(canonical, fs.constants.R_OK | fs.constants.W_OK | fs.constants.X_OK);
  return canonical;
}
