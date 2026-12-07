# Close only the native file dialog owned by this test's launcher.
param([int]$LauncherId, [string]$Title, [string]$Screenshot)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class TestPicker {
    [StructLayout(LayoutKind.Sequential)]
    public struct Rect { public int Left, Top, Right, Bottom; }
    [DllImport("user32.dll")]
    public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")]
    public static extern bool GetWindowRect(IntPtr window, out Rect rect);
    [DllImport("user32.dll")]
    public static extern bool PrintWindow(IntPtr window, IntPtr hdc, uint flags);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, string title);
    [DllImport("user32.dll")]
    public static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
    [DllImport("user32.dll")]
    public static extern bool PostMessage(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);
}
'@
[void][TestPicker]::SetProcessDPIAware()
Add-Type -AssemblyName System.Drawing
for ($i = 0; $i -lt 100; $i++) {
    $window = [IntPtr]::Zero
    while (($window = [TestPicker]::FindWindowEx([IntPtr]::Zero, $window, '#32770', $Title)) -ne [IntPtr]::Zero) {
        $ownerId = [uint32]0
        [void][TestPicker]::GetWindowThreadProcessId($window, [ref]$ownerId)
        if ($ownerId -eq $LauncherId -and [TestPicker]::IsWindowVisible($window)) {
            $rect = New-Object TestPicker+Rect
            if (![TestPicker]::GetWindowRect($window, [ref]$rect)) { throw 'Could not read picker bounds.' }
            $bitmap = [Drawing.Bitmap]::new($rect.Right - $rect.Left, $rect.Bottom - $rect.Top)
            try {
                $graphics = [Drawing.Graphics]::FromImage($bitmap)
                try {
                    $hdc = $graphics.GetHdc()
                    try {
                        if (![TestPicker]::PrintWindow($window, $hdc, 2)) { throw 'Could not capture the picker.' }
                    } finally { $graphics.ReleaseHdc($hdc) }
                } finally { $graphics.Dispose() }
                $bitmap.Save($Screenshot, [Drawing.Imaging.ImageFormat]::Png)
            } finally { $bitmap.Dispose() }
            if (![TestPicker]::PostMessage($window, 0x10, [IntPtr]::Zero, [IntPtr]::Zero)) { throw 'Could not dismiss the picker.' }
            for ($j = 0; $j -lt 50; $j++) {
                if (![TestPicker]::IsWindowVisible($window)) { exit 0 }
                Start-Sleep -Milliseconds 100
            }
            throw 'The picker did not close.'
        }
    }
    Start-Sleep -Milliseconds 100
}
throw 'The launcher did not show the requested native file dialog.'
