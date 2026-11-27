param(
    [string]$Exe = (Join-Path $PSScriptRoot '../target/release/glint.exe'),
    [switch]$KeepPng
)

$ErrorActionPreference = 'Stop'
if ([Threading.Thread]::CurrentThread.ApartmentState -ne 'STA') {
    throw 'Run verify-windows.ps1 with powershell.exe -STA.'
}

Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;

public static class GlintTest {
    [StructLayout(LayoutKind.Sequential)]
    struct NativeRect { public int Left, Top, Right, Bottom; }

    public struct Rect { public int Left, Top, Right, Bottom; public uint Affinity; }

    [StructLayout(LayoutKind.Sequential)]
    struct MouseInput { public int X, Y; public uint Data, Flags, Time; public UIntPtr Extra; }

    [StructLayout(LayoutKind.Sequential)]
    struct KeyInput { public ushort Key, Scan; public uint Flags, Time; public UIntPtr Extra; }

    [StructLayout(LayoutKind.Explicit)]
    struct InputData {
        [FieldOffset(0)] public MouseInput Mouse;
        [FieldOffset(0)] public KeyInput Key;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct Input { public uint Type; public InputData Data; }

    [StructLayout(LayoutKind.Sequential)]
    struct Memory {
        public uint Size, PageFaults;
        public UIntPtr PeakWorkingSet, WorkingSet, PeakPagedPool, PagedPool;
        public UIntPtr PeakNonPagedPool, NonPagedPool, PageFile, PeakPageFile, PrivateUsage;
        public UIntPtr PrivateWorkingSet;
        public ulong SharedCommit;
    }

    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, System.Text.StringBuilder text, int length);
    [DllImport("user32.dll")] static extern bool GetWindowDisplayAffinity(IntPtr hwnd, out uint affinity);
    delegate bool WindowCallback(IntPtr hwnd, IntPtr data);
    [DllImport("user32.dll")] static extern bool EnumWindows(WindowCallback callback, IntPtr data);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll", SetLastError = true)] static extern bool GetWindowRect(IntPtr hwnd, out NativeRect rect);
    [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint size, Input[] input, int stride);
    [DllImport("user32.dll", SetLastError = true)] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr value);
    [DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber();
    [DllImport("psapi.dll", SetLastError = true)] static extern bool GetProcessMemoryInfo(IntPtr process, ref Memory memory, uint size);

    public static void UsePhysicalCoordinates() {
        if (SetThreadDpiAwarenessContext(new IntPtr(-4)) == IntPtr.Zero)
            throw new Win32Exception();
    }

    public static Rect[] VisibleWindows(int processId) {
        var windows = new List<Rect>();
        EnumWindows(delegate(IntPtr hwnd, IntPtr unused) {
            uint pid;
            GetWindowThreadProcessId(hwnd, out pid);
            if (pid == processId && IsWindowVisible(hwnd)) {
                var name = new System.Text.StringBuilder(64);
                GetClassName(hwnd, name, name.Capacity);
                if (name.ToString() == "Winit Thread Event Target") return true;
                NativeRect rect;
                if (GetWindowRect(hwnd, out rect)) {
                    uint affinity;
                    GetWindowDisplayAffinity(hwnd, out affinity);
                    windows.Add(new Rect { Left = rect.Left, Top = rect.Top, Right = rect.Right, Bottom = rect.Bottom, Affinity = affinity });
                }
            }
            return true;
        }, IntPtr.Zero);
        return windows.ToArray();
    }

    public static ulong PrivateWorkingSet(IntPtr process) {
        Memory memory = new Memory();
        memory.Size = (uint)Marshal.SizeOf(typeof(Memory));
        if (!GetProcessMemoryInfo(process, ref memory, memory.Size))
            throw new Win32Exception();
        return memory.PrivateWorkingSet.ToUInt64();
    }

    public static void Chord(params ushort[] keys) {
        var events = new Input[keys.Length * 2];
        for (int i = 0; i < keys.Length; i++) {
            uint flags = keys[i] == 0x2C || (keys[i] >= 0x25 && keys[i] <= 0x28) ? 1u : 0u;
            events[i] = new Input { Type = 1, Data = new InputData { Key = new KeyInput { Key = keys[i], Flags = flags } } };
            events[events.Length - i - 1] = new Input { Type = 1, Data = new InputData { Key = new KeyInput { Key = keys[i], Flags = flags | 2u } } };
        }
        Inject(events);
    }

    public static void Mouse(int x, int y, int left, int top, int width, int height, uint button) {
        Inject(new[] { MouseAt(x, y, left, top, width, height, button) });
    }

    static Input MouseAt(int x, int y, int left, int top, int width, int height, uint button) {
        const uint move = 0x0001;
        const uint noCoalesce = 0x2000;
        const uint virtualDesktop = 0x4000;
        const uint absolute = 0x8000;
        return new Input { Data = new InputData { Mouse = new MouseInput {
            X = (int)(((long)(x - left) * 65536 + width - 1) / width),
            Y = (int)(((long)(y - top) * 65536 + height - 1) / height),
            Flags = move | noCoalesce | virtualDesktop | absolute | button
        } } };
    }

    static void Inject(Input[] events) {
        if (SendInput((uint)events.Length, events, Marshal.SizeOf(typeof(Input))) != events.Length)
            throw new Win32Exception();
    }
}
"@

function Wait-For([string]$Name, [scriptblock]$Predicate) {
    $deadline = [Diagnostics.Stopwatch]::StartNew()
    do {
        $process.Refresh()
        if ($process.HasExited) { throw "Glint exited before $Name." }
        if (& $Predicate) { return }
        Start-Sleep -Milliseconds 25
    } while ($deadline.Elapsed.TotalSeconds -lt 12)
    throw "Timed out waiting for $Name."
}

function Read-AppLog {
    Get-Content -Raw -LiteralPath $log
}

function Start-Picker {
    $activation = [Diagnostics.Stopwatch]::StartNew()
    [GlintTest]::Chord($hotkey)
    Wait-For 'full-screen overlays' {
        $script:peak = [Math]::Max($script:peak, [GlintTest]::PrivateWorkingSet($process.Handle))
        $windows = @([GlintTest]::VisibleWindows($process.Id))
        if ($windows.Count -ne $displayCount) { return $false }
        foreach ($screen in $screens) {
            $b = $screen.Bounds
            $match = $windows | Where-Object { $_.Left -eq $b.Left -and $_.Top -eq $b.Top -and $_.Right -eq $b.Right -and $_.Bottom -eq $b.Bottom }
            if (!$match) { return $false }
        }
        return $true
    }
    $script:activations.Add($activation.ElapsedMilliseconds)
    if ([GlintTest]::VisibleWindows($process.Id) | Where-Object { $_.Affinity -ne 0x11 }) {
        throw 'A picker window did not have WDA_EXCLUDEFROMCAPTURE.'
    }
    Start-Sleep -Milliseconds 200
    $script:peak = [Math]::Max($script:peak, [GlintTest]::PrivateWorkingSet($process.Handle))
}

function Drag-Selection(
    [int]$FromX = $x,
    [int]$FromY = $y,
    [int]$ToX = ($x + $width),
    [int]$ToY = ($y + $height)
) {
    [GlintTest]::Mouse($FromX, $FromY, $virtual.Left, $virtual.Top, $virtual.Width, $virtual.Height, 2)
    try {
        Start-Sleep -Milliseconds 90
        [GlintTest]::Mouse($ToX, $ToY, $virtual.Left, $virtual.Top, $virtual.Width, $virtual.Height, 0)
        Start-Sleep -Milliseconds 75
    } finally {
        [GlintTest]::Mouse($ToX, $ToY, $virtual.Left, $virtual.Top, $virtual.Width, $virtual.Height, 4)
    }
    Start-Sleep -Milliseconds 150
    $script:peak = [Math]::Max($script:peak, [GlintTest]::PrivateWorkingSet($process.Handle))
}

function Assert-Hidden {
    Wait-For 'all overlays to hide' { @([GlintTest]::VisibleWindows($process.Id)).Count -eq 0 }
}

function Click-Toolbar([int]$Button, [int]$Edge = ($y + $height), [switch]$Above, [switch]$Padding) {
    $pattern = "Glint froze display \d+ at \($($display.Left), $($display.Top)\), \d+x\d+ pixels, scale ([\d.]+)"
    $frozen = [regex]::Match((Read-AppLog), $pattern)
    if (!$frozen.Success) { throw 'The selected display scale was missing from the Glint log.' }
    $scale = [double]::Parse($frozen.Groups[1].Value, [Globalization.CultureInfo]::InvariantCulture)
    $buttonSize = 30
    $barPadding = 4
    $gap = 8
    $barWidth = 3 * $buttonSize + 2 * $barPadding
    $barHeight = $buttonSize + 2 * $barPadding
    $barLeft = [Math]::Max($display.Left, $x + $width - $barWidth * $scale)
    $offsetX = if ($Padding) { $barPadding / 2 } else { $barPadding + $buttonSize * ($Button + 0.5) }
    $mouseX = [int][Math]::Round($barLeft + $offsetX * $scale)
    $centerOffset = ($gap + $barHeight / 2) * $scale
    $mouseY = if ($Above) { [int][Math]::Round($Edge - $centerOffset) } else { [int][Math]::Round($Edge + $centerOffset) }
    [GlintTest]::Mouse($mouseX, $mouseY, $virtual.Left, $virtual.Top, $virtual.Width, $virtual.Height, 2)
    try {
        Start-Sleep -Milliseconds 75
    } finally {
        [GlintTest]::Mouse($mouseX, $mouseY, $virtual.Left, $virtual.Top, $virtual.Width, $virtual.Height, 4)
    }
}

function Check-Copy(
    [string]$Label,
    [scriptblock]$Action,
    [int]$ExpectedWidth = $width,
    [int]$ExpectedHeight = $height,
    [scriptblock]$Select = { Drag-Selection }
) {
    Start-Picker
    & $Select
    $before = [GlintTest]::GetClipboardSequenceNumber()
    $logStart = (Read-AppLog).Length
    & $Action
    Wait-For "$Label clipboard write" {
        [GlintTest]::GetClipboardSequenceNumber() -ne $before -and
            (Read-AppLog).Substring($logStart) -match 'Glint copied \d+x\d+'
    }
    $image = [Windows.Forms.Clipboard]::GetImage()
    if (!$image) { throw "$Label did not copy an image." }
    try {
        if ($image.Width -ne $ExpectedWidth -or $image.Height -ne $ExpectedHeight) {
            throw "$Label copied $($image.Width)x$($image.Height). Expected ${ExpectedWidth}x${ExpectedHeight}."
        }
        Write-Output "$Label clipboard image: $($image.Width)x$($image.Height) physical pixels"
    } finally {
        $image.Dispose()
    }
    Assert-Hidden
}

function Check-Save(
    [string]$Label,
    [scriptblock]$Action,
    [scriptblock]$Select = { Drag-Selection }
) {
    Start-Picker
    & $Select
    $logStart = (Read-AppLog).Length
    & $Action
    Wait-For "$Label PNG save" { (Read-AppLog).Substring($logStart) -match 'Glint saved ' }
    $png = [regex]::Match((Read-AppLog).Substring($logStart), 'Glint saved ([^\r\n]+)').Groups[1].Value
    $pngs.Add($png)
    $saved = [Drawing.Image]::FromFile($png)
    try {
        if ($saved.Width -ne $width -or $saved.Height -ne $height) {
            throw "$Label saved $($saved.Width)x$($saved.Height). Expected ${width}x${height}."
        }
        Write-Output "$Label PNG: $($saved.Width)x$($saved.Height) physical pixels"
    } finally {
        $saved.Dispose()
    }
    Assert-Hidden
}

function Check-Close([string]$Label, [scriptblock]$Action) {
    Start-Picker
    Drag-Selection
    $before = [GlintTest]::GetClipboardSequenceNumber()
    & $Action
    Assert-Hidden
    if ([GlintTest]::GetClipboardSequenceNumber() -ne $before) {
        throw "$Label changed the clipboard."
    }
    Write-Output "${Label}: all overlays hidden, clipboard unchanged"
}

[GlintTest]::UsePhysicalCoordinates()
$screens = @([Windows.Forms.Screen]::AllScreens)
$displayCount = $screens.Count
$virtual = [Windows.Forms.SystemInformation]::VirtualScreen
$primary = [Windows.Forms.Screen]::PrimaryScreen.Bounds
$display = $primary
$x = $primary.Left + 120
$y = $primary.Top + 100
$width = 217
$height = 139
$log = New-TemporaryFile
$process = $null
$pngs = [Collections.Generic.List[string]]::new()
$script:peak = [uint64]0
$script:activations = [Collections.Generic.List[long]]::new()
try {
    $binary = (Resolve-Path -LiteralPath $Exe).Path
    $process = Start-Process -PassThru -WindowStyle Hidden -FilePath $binary -RedirectStandardError $log
    Wait-For 'tray and hotkey registration' { (Read-AppLog) -match 'Glint tray ready' }
    $hotkeyText = [regex]::Match((Read-AppLog), 'Glint hotkey: ([^\r\n]+)').Groups[1].Value
    [uint16[]]$hotkey = switch ($hotkeyText) {
        'Print Screen' { 0x2C }
        'Ctrl+Shift+S' { 0x11; 0x10; 0x53 }
        default { throw "Glint hotkey is $hotkeyText." }
    }
    Start-Sleep -Milliseconds 500
    if (@([GlintTest]::VisibleWindows($process.Id)).Count -ne 0) {
        throw 'Glint has a visible window while idle.'
    }
    $idle = [GlintTest]::PrivateWorkingSet($process.Handle)
    Write-Output "Active hotkey: $hotkeyText"
    Write-Output "Displays: $displayCount ($($primary.Width)x$($primary.Height) primary)"
    Check-Copy 'Enter' { [GlintTest]::Chord(@(0x0D)) }
    if ($displayCount -gt 1) {
        $display = ($screens | Where-Object { !$_.Primary } | Select-Object -First 1).Bounds
        $x = $display.Left + 120
        $y = $display.Top + 100
    }
    Check-Copy 'Ctrl+C' { [GlintTest]::Chord(@(0x11, 0x43)) }

    Check-Copy 'Ctrl+C after resize and move' { [GlintTest]::Chord(@(0x11, 0x43)) } ($width + 32) ($height + 21) {
        Drag-Selection
        $right = $x + $width
        $bottom = $y + $height
        Drag-Selection $right $bottom ($right + 27) ($bottom + 18)
        Drag-Selection ($x + 60) ($y + 50) ($x + 91) ($y + 73)
        $movedRight = $right + 27 + 31
        $movedBottom = $bottom + 18 + 23
        Drag-Selection $movedRight $movedBottom ($movedRight + 5) ($movedBottom + 3)
    }
    Check-Copy 'Ctrl+C after arrow nudge and growth' { [GlintTest]::Chord(@(0x11, 0x43)) } ($width + 2) $height {
        $right = $primary.Right - 1
        $top = $primary.Top + 100
        Drag-Selection ($right - $width) $top $right ($top + $height)
        [GlintTest]::Chord(@(0x10, 0x27))
        Start-Sleep -Milliseconds 100
        [GlintTest]::Chord(@(0x25))
        Start-Sleep -Milliseconds 100
        [GlintTest]::Chord(@(0x10, 0x27))
        Start-Sleep -Milliseconds 100
    }

    Check-Save 'Ctrl+S' { [GlintTest]::Chord(@(0x11, 0x53)) }
    Check-Close 'Escape' { [GlintTest]::Chord(@(0x1B)) }

    Check-Copy 'Toolbar Copy after clicking toolbar padding' {
        Click-Toolbar -Padding
        Click-Toolbar 0
    }
    $bottom = $display.Bottom - 1
    $top = $bottom - $height
    Check-Save 'Toolbar Save above selection' { Click-Toolbar 1 -Edge $top -Above } {
        Drag-Selection $x $top ($x + $width) $bottom
    }
    Check-Close 'Toolbar Close' { Click-Toolbar 2 }

    Start-Picker
    [GlintTest]::Chord(@(0x1B))
    Assert-Hidden
    Write-Output 'Escape before mouse input: all overlays hidden'
    Write-Output 'All picker windows matched physical display bounds and had capture exclusion'

    Start-Sleep -Milliseconds 500
    $returned = [GlintTest]::PrivateWorkingSet($process.Handle)
    Write-Output ('Private working set: {0:N2} MiB idle, {1:N2} MiB peak sampled during capture and picking, {2:N2} MiB after Escape' -f ($idle / 1MB), ($script:peak / 1MB), ($returned / 1MB))
    Write-Output ("Hotkey to full-screen windows (ms): " + ($script:activations -join ", "))
    Write-Output (Read-AppLog).Trim()
    if ($KeepPng) { $pngs | ForEach-Object { Write-Output "Saved PNG kept at $_" } }
} catch {
    Write-Output (Read-AppLog)
    throw
} finally {
    if ($process -and !$process.HasExited) { Stop-Process -Id $process.Id; $process.WaitForExit() }
    if ($pngs.Count -gt 0 -and !$KeepPng) { Remove-Item -LiteralPath $pngs.ToArray() }
    Remove-Item -LiteralPath $log -ErrorAction SilentlyContinue
}
