$ErrorActionPreference='Stop'
$targetProcess=Get-CimInstance Win32_Process -Filter 'ProcessId=18184'
if($targetProcess.ExecutablePath -ne 'C:\Program Files\nodejs\node.exe' -or $targetProcess.CommandLine -notlike '*tools/run-profile.mjs development*'){throw 'Synthetic identity mismatch'}
$originalCreation=$targetProcess.CreationDate
$listener=@(Get-NetTCPConnection -State Listen -LocalPort 4231)
if($listener.Count -ne 1 -or $listener[0].OwningProcess -ne 18184 -or $listener[0].LocalAddress -ne '127.0.0.1'){throw 'Synthetic listener mismatch'}
Add-Type -TypeDefinition @"
using System;using System.Runtime.InteropServices;
public static class SyntheticConsole {
[DllImport("kernel32.dll",SetLastError=true)]public static extern bool FreeConsole();
[DllImport("kernel32.dll",SetLastError=true)]public static extern bool AttachConsole(uint pid);
[DllImport("kernel32.dll",SetLastError=true)]public static extern uint GetConsoleProcessList(uint[] list,uint size);
[DllImport("kernel32.dll",SetLastError=true)]public static extern bool SetConsoleCtrlHandler(IntPtr handler,bool add);
[DllImport("kernel32.dll",SetLastError=true)]public static extern bool GenerateConsoleCtrlEvent(uint ctrl,uint group);
}
"@
[void][SyntheticConsole]::FreeConsole()
if(-not [SyntheticConsole]::AttachConsole(18184)){throw "Synthetic console attach denied: $([Runtime.InteropServices.Marshal]::GetLastWin32Error())"}
try {
 if(-not [SyntheticConsole]::SetConsoleCtrlHandler([IntPtr]::Zero,$true)){throw 'Cannot protect helper'}
 $members=New-Object uint32[] 64;$count=[SyntheticConsole]::GetConsoleProcessList($members,64)
 if($count -lt 1 -or $count -gt 64){throw 'Ambiguous console membership'}
 $ids=@($members[0..($count-1)])
 if($ids -notcontains 18184 -or @($ids | Where-Object {$_ -ne 18184 -and $_ -ne $PID}).Count -ne 0){throw 'Console contains unrelated process; no signal sent'}
 $recheck=Get-CimInstance Win32_Process -Filter 'ProcessId=18184'
 if($recheck.CreationDate -ne $originalCreation -or $recheck.CommandLine -ne $targetProcess.CommandLine){throw 'Synthetic process changed'}
 if(-not [SyntheticConsole]::GenerateConsoleCtrlEvent(0,0)){throw 'Synthetic Ctrl+C failed'}
 @{syntheticOnly=$true;targetPid=18184;helperPid=$PID;consoleMembers=$ids;method='CTRL_C_EVENT';sent=$true} | ConvertTo-Json | Set-Content final-functional-repairs/review-console-stop.json
}finally{[void][SyntheticConsole]::FreeConsole()}
