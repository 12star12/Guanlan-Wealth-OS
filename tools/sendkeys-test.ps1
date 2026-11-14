# 用 Win32 SetForegroundWindow 激活观澜窗口，再发真实键盘输入
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class Win {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int n);
}
"@
$proc = Get-Process -Name electron -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if (-not $proc) {
  Write-Output "NO_WINDOW"
  exit
}
[Win]::ShowWindow($proc.MainWindowHandle, 9) | Out-Null
[Win]::SetForegroundWindow($proc.MainWindowHandle) | Out-Null
Start-Sleep -Milliseconds 800
$shell = New-Object -ComObject WScript.Shell
$shell.SendKeys('60000')
Start-Sleep -Milliseconds 400
$shell.SendKeys('{ENTER}')
Write-Output ("SENT to PID " + $proc.Id + " title=" + $proc.MainWindowTitle)
