$ErrorActionPreference = 'Stop'
Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class MemorBuildWindow {
    [DllImport("kernel32.dll")] public static extern IntPtr GetConsoleWindow();
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetWindowText(IntPtr window, StringBuilder text, int capacity);
}
'@

Write-Host 'Press any key to close. Closes after 7 seconds away from this window.'
$consoleWindow = [MemorBuildWindow]::GetConsoleWindow()
$away = [Diagnostics.Stopwatch]::new()
while ($true) {
    try {
        if ([Console]::KeyAvailable) {
            [void][Console]::ReadKey($true)
            break
        }
    } catch [InvalidOperationException] {
        # A non-interactive launcher can still use the timeout.
    }
    $foreground = [MemorBuildWindow]::GetForegroundWindow()
    $focused = $false
    if ($foreground -ne [IntPtr]::Zero -and ![MemorBuildWindow]::IsIconic($foreground)) {
        if ($foreground -eq $consoleWindow) {
            $focused = $true
        } else {
            # Windows Terminal owns the visible window for a ConPTY session.
            $title = [Text.StringBuilder]::new(256)
            [void][MemorBuildWindow]::GetWindowText($foreground, $title, $title.Capacity)
            $focused = $title.ToString() -like 'Memor - Portable Windows Builder*'
        }
    }
    if ($focused) {
        $away.Reset()
    } elseif (!$away.IsRunning) {
        $away.Start()
    } elseif ($away.Elapsed.TotalSeconds -ge 7) {
        break
    }
    Start-Sleep -Milliseconds 125
}
