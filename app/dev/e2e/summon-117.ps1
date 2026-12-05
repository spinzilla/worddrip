# 117 全局快捷键测试用：查/最小化测试窗口，用系统级按键（keybd_event，和真按键走同一条路）。
# 非 ASCII 内容不要写进这个文件（PowerShell 5.1 按 ANSI 读无 BOM 脚本）。
param(
  [Parameter(Mandatory = $true)][string]$Action,
  [int]$ProcessId = 0,
  [string]$Keys = ''
)
Add-Type @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class Es117 {
  public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr lParam);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int max);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int cmd);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint from, uint to, bool attach);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] public static extern uint MapVirtualKey(uint code, uint type);
  [DllImport("user32.dll")] public static extern bool RegisterHotKey(IntPtr hWnd, int id, uint mods, uint vk);
  public static IntPtr Find(uint wanted) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((h, l) => {
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (pid == wanted && IsWindowVisible(h)) {
        var sb = new StringBuilder(256); GetWindowText(h, sb, 256);
        if (sb.ToString().Contains("WordDrip")) { found = h; return false; }
      }
      return true;
    }, IntPtr.Zero);
    return found;
  }
  public static bool Focus(IntPtr hWnd) {
    // The helper is not the foreground process, so Windows may reject a plain Activate().
    // Temporarily attach to the foreground thread while moving our own cover form forward.
    IntPtr foreground = GetForegroundWindow();
    uint ignored;
    uint foregroundThread = GetWindowThreadProcessId(foreground, out ignored);
    uint currentThread = GetCurrentThreadId();
    bool attached = foregroundThread != currentThread && AttachThreadInput(currentThread, foregroundThread, true);
    ShowWindow(hWnd, 9);
    BringWindowToTop(hWnd);
    bool ok = SetForegroundWindow(hWnd);
    if (attached) AttachThreadInput(currentThread, foregroundThread, false);
    return ok;
  }
}
'@

function Send-Combo([string]$combo) {
  $codes = @()
  foreach ($part in $combo.Split('+')) {
    switch ($part) {
      'Ctrl' { $codes += 0x11 }
      'Alt' { $codes += 0x12 }
      'Shift' { $codes += 0x10 }
      'Space' { $codes += 0x20 }
      'Esc' { $codes += 0x1B }
      'Enter' { $codes += 0x0D }
      default { $codes += [int][char]$part.ToUpper() }
    }
  }
  foreach ($c in $codes) { [Es117]::keybd_event([byte]$c, [byte][Es117]::MapVirtualKey($c, 0), 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 30 }
  [array]::Reverse($codes)
  foreach ($c in $codes) { [Es117]::keybd_event([byte]$c, [byte][Es117]::MapVirtualKey($c, 0), 2, [UIntPtr]::Zero); Start-Sleep -Milliseconds 30 }
}

if ($Action -eq 'hold') {
  # Another program owns Ctrl+Alt+Shift+J until this process is killed.
  $ok = [Es117]::RegisterHotKey([IntPtr]::Zero, 1, 0x0001 -bor 0x0002 -bor 0x0004, [int][char]'J')
  [Console]::Out.WriteLine("held $ok"); [Console]::Out.Flush()
  Start-Sleep -Seconds 120
  exit 0
}

$window = [Es117]::Find([uint32]$ProcessId)
if ($window -eq [IntPtr]::Zero) { [Console]::Error.WriteLine('window not found'); exit 2 }
if ($Action -eq 'minimize') { [void][Es117]::ShowWindow($window, 6) }
if ($Action -eq 'send') { Send-Combo $Keys }
if ($Action -eq 'type') {
  # Plain keys only go out while the test window is in front, never into someone else's window.
  if ([Es117]::GetForegroundWindow() -ne $window) { [Console]::Error.WriteLine('test window not in front'); exit 3 }
  foreach ($k in $Keys.Split(',')) { Send-Combo $k }
}
if ($Action -eq 'cover') {
  # Put another window (our own small form) in front, so the app is in the background but not minimized.
  Add-Type -AssemblyName System.Windows.Forms
  $form = New-Object System.Windows.Forms.Form
  $form.Text = 'es117-cover'; $form.TopMost = $true
  $form.Show()
  [void][Es117]::Focus($form.Handle)
  [System.Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 800; [System.Windows.Forms.Application]::DoEvents()
  $covered = [Es117]::GetForegroundWindow() -eq $form.Handle -and -not [Es117]::IsIconic($window)
  Send-Combo $Keys
  Start-Sleep -Milliseconds 800; [System.Windows.Forms.Application]::DoEvents()
  $form.TopMost = $false
  $front = [Es117]::GetForegroundWindow() -eq $window
  $form.Close()
  [Console]::Out.WriteLine((@{ covered = $covered; front = $front } | ConvertTo-Json -Compress)); exit 0
}
Start-Sleep -Milliseconds 900
[Console]::Out.WriteLine((@{ iconic = [Es117]::IsIconic($window); front = ([Es117]::GetForegroundWindow() -eq $window) } | ConvertTo-Json -Compress))
