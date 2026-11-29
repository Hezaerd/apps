param(
    [string]$Exe = (Join-Path $PSScriptRoot '../../../target/release/aperture.exe'),
    [switch]$KeepPng
)

$ErrorActionPreference = 'Stop'
if ([Threading.Thread]::CurrentThread.ApartmentState -ne 'STA') {
    throw 'Run verify-windows.ps1 with powershell.exe -STA.'
}

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName PresentationCore
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;

public static class ApertureTest {
    [StructLayout(LayoutKind.Sequential)]
    struct NativeRect { public int Left, Top, Right, Bottom; }

    [StructLayout(LayoutKind.Sequential)]
    public struct Point { public int X, Y; }

    [StructLayout(LayoutKind.Sequential)]
    struct NotifyIconIdentifier { public uint Size; public IntPtr Window; public uint Id; public Guid Guid; }

    public struct Rect {
        public int Left, Top, Right, Bottom;
        public uint Affinity;
        public IntPtr Hwnd;
        public int Width { get { return Right - Left; } }
        public int Height { get { return Bottom - Top; } }
    }

    public struct Display { public string DeviceName; public Rect Bounds; public bool Primary; }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct MonitorInfo {
        public uint Size;
        public NativeRect Monitor, Work;
        public uint Flags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string DeviceName;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct DisplayMode {
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string DeviceName;
        public ushort SpecVersion, DriverVersion, Size, DriverExtra;
        public uint Fields;
        public int X, Y;
        public uint Orientation, FixedOutput;
        public short Color, Duplex, YResolution, TTOption, Collate;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string FormName;
        public ushort LogPixels;
        public uint BitsPerPixel, Width, Height, DisplayFlags, Frequency;
        public uint ICMMethod, ICMIntent, MediaType, DitherType, Reserved1, Reserved2, PanningWidth, PanningHeight;
    }

    public struct MenuItem { public int Left, Top, Right, Bottom; public bool Checked; }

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
    delegate bool MonitorCallback(IntPtr monitor, IntPtr dc, IntPtr rect, IntPtr data);
    [DllImport("user32.dll")] static extern bool EnumWindows(WindowCallback callback, IntPtr data);
    [DllImport("user32.dll")] static extern bool EnumDisplayMonitors(IntPtr dc, IntPtr rect, MonitorCallback callback, IntPtr data);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool GetMonitorInfo(IntPtr monitor, ref MonitorInfo info);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool EnumDisplaySettingsEx(string device, int index, ref DisplayMode mode, uint flags);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int ChangeDisplaySettingsEx(string device, ref DisplayMode mode, IntPtr hwnd, uint flags, IntPtr data);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
    [DllImport("user32.dll")] static extern IntPtr GetShellWindow();
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr hwnd, uint attribute, out NativeRect rect, int size);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string name, string title);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessageTimeout(IntPtr hwnd, uint message, IntPtr wParam, IntPtr lParam, uint flags, uint milliseconds, out IntPtr result);
    [DllImport("user32.dll")] static extern bool GetMenuItemRect(IntPtr hwnd, IntPtr menu, uint item, out NativeRect rect);
    [DllImport("user32.dll")] static extern uint GetMenuState(IntPtr menu, uint item, uint flags);
    [DllImport("shell32.dll")] static extern int Shell_NotifyIconGetRect(ref NotifyIconIdentifier icon, out NativeRect rect);
    [DllImport("user32.dll", SetLastError = true)] static extern bool GetWindowRect(IntPtr hwnd, out NativeRect rect);
    [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint size, Input[] input, int stride);
    [DllImport("user32.dll", SetLastError = true)] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr value);
    [DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber();
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("psapi.dll", SetLastError = true)] static extern bool GetProcessMemoryInfo(IntPtr process, ref Memory memory, uint size);

    public static void UsePhysicalCoordinates() {
        if (SetThreadDpiAwarenessContext(new IntPtr(-4)) == IntPtr.Zero)
            throw new Win32Exception();
    }

    public static Rect ExtendedFrame(IntPtr hwnd) {
        NativeRect rect;
        int result = DwmGetWindowAttribute(hwnd, 9, out rect, Marshal.SizeOf(typeof(NativeRect)));
        if (result < 0) Marshal.ThrowExceptionForHR(result);
        return new Rect { Left = rect.Left, Top = rect.Top, Right = rect.Right, Bottom = rect.Bottom };
    }

    public static Point? BareDesktopPoint(Rect display) {
        var shell = GetShellWindow();
        var name = new System.Text.StringBuilder(32);
        for (int y = display.Top + 16; y < display.Bottom - 16; y += 32) {
            for (int x = display.Left + 16; x < display.Right - 16; x += 32) {
                var point = new Point { X = x, Y = y };
                var root = GetAncestor(WindowFromPoint(point), 2);
                if (root == IntPtr.Zero || root == shell) return point;
                GetClassName(root, name, name.Capacity);
                if (name.ToString() == "WorkerW") return point;
            }
        }
        return null;
    }

    public static Display[] Displays() {
        var displays = new List<Display>();
        bool ok = EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, delegate(IntPtr monitor, IntPtr dc, IntPtr rect, IntPtr data) {
            var info = new MonitorInfo { Size = (uint)Marshal.SizeOf(typeof(MonitorInfo)) };
            if (!GetMonitorInfo(monitor, ref info)) return false;
            displays.Add(new Display {
                DeviceName = info.DeviceName,
                Bounds = new Rect { Left = info.Monitor.Left, Top = info.Monitor.Top, Right = info.Monitor.Right, Bottom = info.Monitor.Bottom },
                Primary = (info.Flags & 1) != 0
            });
            return true;
        }, IntPtr.Zero);
        if (!ok) throw new InvalidOperationException("Could not enumerate display bounds.");
        return displays.ToArray();
    }

    public static DisplayMode CurrentMode(string device) {
        var mode = new DisplayMode { Size = (ushort)Marshal.SizeOf(typeof(DisplayMode)) };
        if (!EnumDisplaySettingsEx(device, -1, ref mode, 0))
            throw new InvalidOperationException("Could not read the display mode for " + device);
        return mode;
    }

    public static DisplayMode AlternateMode(string device, DisplayMode original) {
        const uint position = 0x20;
        const uint test = 2;
        DisplayMode fallback = new DisplayMode();
        for (int i = 0; ; i++) {
            var mode = new DisplayMode { Size = original.Size };
            if (!EnumDisplaySettingsEx(device, i, ref mode, 0)) break;
            if (mode.Width == original.Width && mode.Height == original.Height) continue;
            mode.Fields |= position;
            mode.X = original.X;
            mode.Y = original.Y;
            bool preferred = mode.Width == 1600 && mode.Height == 900;
            if ((preferred || fallback.Size == 0) &&
                ChangeDisplaySettingsEx(device, ref mode, IntPtr.Zero, test, IntPtr.Zero) == 0) {
                if (preferred) return mode;
                fallback = mode;
            }
        }
        if (fallback.Size != 0) return fallback;
        throw new InvalidOperationException("No alternate resolution is supported on " + device);
    }

    public static void ApplyMode(string device, DisplayMode mode, ushort[] captureKeys) {
        int result = ChangeDisplaySettingsEx(device, ref mode, IntPtr.Zero, 0, IntPtr.Zero);
        if (result != 0)
            throw new InvalidOperationException("Changing display mode on " + device + " returned " + result + ".");
        if (captureKeys != null) Chord(captureKeys);
    }

    public static Rect? TrayIconRect(int processId) {
        var icon = new NotifyIconIdentifier { Size = (uint)Marshal.SizeOf(typeof(NotifyIconIdentifier)), Id = 1 };
        while ((icon.Window = FindWindowEx(new IntPtr(-3), icon.Window, "RuneTray", null)) != IntPtr.Zero) {
            uint pid;
            GetWindowThreadProcessId(icon.Window, out pid);
            if (pid != processId) continue;
            NativeRect rect;
            if (Shell_NotifyIconGetRect(ref icon, out rect) >= 0 && rect.Right > rect.Left && rect.Bottom > rect.Top)
                return new Rect { Left = rect.Left, Top = rect.Top, Right = rect.Right, Bottom = rect.Bottom };
        }
        return null;
    }

    public static MenuItem? TrayMenuItem(int processId, uint item) {
        const uint getMenuHandle = 0x01E1;
        const uint byPosition = 0x0400;
        const uint isChecked = 0x0008;
        const uint abortIfHung = 0x0002;
        MenuItem? result = null;
        EnumWindows(delegate(IntPtr hwnd, IntPtr unused) {
            uint pid;
            GetWindowThreadProcessId(hwnd, out pid);
            if (pid != processId || !IsWindowVisible(hwnd)) return true;
            var name = new System.Text.StringBuilder(64);
            GetClassName(hwnd, name, name.Capacity);
            if (name.ToString() != "#32768") return true;
            IntPtr menu;
            if (SendMessageTimeout(hwnd, getMenuHandle, IntPtr.Zero, IntPtr.Zero, abortIfHung, 250, out menu) == IntPtr.Zero || menu == IntPtr.Zero)
                return true;
            NativeRect rect;
            uint state = GetMenuState(menu, item, byPosition);
            if (state == uint.MaxValue || !GetMenuItemRect(IntPtr.Zero, menu, item, out rect)) return true;
            result = new MenuItem { Left = rect.Left, Top = rect.Top, Right = rect.Right, Bottom = rect.Bottom, Checked = (state & isChecked) != 0 };
            return false;
        }, IntPtr.Zero);
        return result;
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
                    windows.Add(new Rect { Left = rect.Left, Top = rect.Top, Right = rect.Right, Bottom = rect.Bottom, Affinity = affinity, Hwnd = hwnd });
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

    public static void CheckFrame(byte[] pixels, int[] colors, HashSet<int> seen) {
        for (int offset = 0; offset < pixels.Length; offset += 4) {
            if (pixels[offset + 3] == 0) continue;
            int color = BitConverter.ToInt32(pixels, offset);
            if (Array.IndexOf(colors, color) < 0)
                throw new InvalidOperationException("Unexpected GIF pixel #" + color.ToString("X8") + " at pixel " + offset / 4 + ".");
            seen.Add(color);
        }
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
        if ($process.HasExited) { throw "Aperture exited before $Name." }
        if (& $Predicate) { return }
        Start-Sleep -Milliseconds 25
    } while ($deadline.Elapsed.TotalSeconds -lt 12)
    throw "Timed out waiting for $Name."
}

function Read-LogFile([string]$Path) {
    @(Get-Content -Raw -Encoding UTF8 -LiteralPath $Path) -join ''
}

function Read-AppLog {
    if (!$handoffMarker) { return (Read-LogFile $stderrLog) }
    $text = Read-LogFile $appLog
    $entry = $text.LastIndexOf($handoffMarker)
    if ($entry -lt 0) { throw "Missing log entry $handoffMarker." }
    $text.Substring($text.LastIndexOf("`n", $entry) + 1)
}

function Start-Picker([scriptblock]$Activate) {
    $activation = [Diagnostics.Stopwatch]::StartNew()
    if ($Activate) { & $Activate }
    else { [ApertureTest]::Chord($hotkey) }
    Wait-For 'full-screen overlays' {
        $script:peak = [Math]::Max($script:peak, [ApertureTest]::PrivateWorkingSet($process.Handle))
        $windows = @([ApertureTest]::VisibleWindows($process.Id))
        if ($windows.Count -ne $displayCount) { return $false }
        foreach ($screen in $screens) {
            $b = $screen.Bounds
            $match = $windows | Where-Object { $_.Left -eq $b.Left -and $_.Top -eq $b.Top -and $_.Right -eq $b.Right -and $_.Bottom -eq $b.Bottom }
            if (!$match) { return $false }
        }
        return $true
    }
    if (!$Activate) { $script:activations.Add($activation.ElapsedMilliseconds) }
    if ([ApertureTest]::VisibleWindows($process.Id) | Where-Object { $_.Affinity -ne 0x11 }) {
        throw 'A picker window did not have WDA_EXCLUDEFROMCAPTURE.'
    }
    Start-Sleep -Milliseconds 200
    $script:peak = [Math]::Max($script:peak, [ApertureTest]::PrivateWorkingSet($process.Handle))
}

function Click-At([int]$X, [int]$Y, [switch]$Right) {
    $down = if ($Right) { 8 } else { 2 }
    $up = if ($Right) { 16 } else { 4 }
    [ApertureTest]::Mouse($X, $Y, $virtual.Left, $virtual.Top, $virtual.Width, $virtual.Height, $down)
    try {
        Start-Sleep -Milliseconds 75
    } finally {
        [ApertureTest]::Mouse($X, $Y, $virtual.Left, $virtual.Top, $virtual.Width, $virtual.Height, $up)
    }
}

function Get-TrayIcon {
    # Windows names the icon after its tooltip, and after a tooltip change it puts the first tooltip before the new one.
    $tooltip = "Aperture | $(Last-Hotkeys)"
    $root = [Windows.Automation.AutomationElement]::RootElement
    $buttons = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ClassNameProperty, 'SystemTray.NormalButton')
    # A search of every window takes a second, so only the taskbar and its overflow are searched.
    foreach ($class in 'TopLevelWindowForOverflowXamlIsland', 'Shell_TrayWnd') {
        $window = $root.FindFirst([Windows.Automation.TreeScope]::Children, [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ClassNameProperty, $class))
        if (!$window) { continue }
        $icon = $window.FindAll([Windows.Automation.TreeScope]::Descendants, $buttons) |
            Where-Object { $_.Current.Name.EndsWith($tooltip) } | Select-Object -First 1
        if ($icon) { return $icon }
    }
}

function Click-Tray([switch]$Right) {
    $root = [Windows.Automation.AutomationElement]::RootElement
    $trayClass = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ClassNameProperty, 'Shell_TrayWnd')
    $buttonId = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::AutomationIdProperty, 'SystemTrayIcon')
    $buttonClass = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ClassNameProperty, 'SystemTray.NormalButton')
    $state = @{}
    Wait-For 'the Aperture icon to rest in the notification area' {
        $icon = Get-TrayIcon
        if (!$icon -or $icon.Current.IsOffscreen) {
            # One toggle closes an overflow that was still open, so another follows.
            if (!$state.Toggled -or $state.Toggled.Elapsed.TotalSeconds -ge 2) {
                $tray = $root.FindFirst([Windows.Automation.TreeScope]::Children, $trayClass)
                $overflow = if ($tray) {
                    $tray.FindFirst([Windows.Automation.TreeScope]::Descendants, [Windows.Automation.AndCondition]::new($buttonId, $buttonClass))
                }
                if ($overflow) {
                    $bounds = $overflow.Current.BoundingRectangle
                    Click-At ([int]($bounds.Left + $bounds.Width / 2)) ([int]($bounds.Top + $bounds.Height / 2))
                } else {
                    [ApertureTest]::Chord(@(0x5B, 0x42))
                    Start-Sleep -Milliseconds 150
                    [ApertureTest]::Chord(@(0x0D))
                }
                $state.Toggled = [Diagnostics.Stopwatch]::StartNew()
            }
            $state.Bounds = $null
            return $false
        }
        # The overflow drops a click while it slides in, and it closes when a hiding picker moves the foreground.
        $bounds = $icon.Current.BoundingRectangle
        if ($bounds -ne $state.Bounds) {
            $state.Bounds = $bounds
            $state.Resting = [Diagnostics.Stopwatch]::StartNew()
        }
        $state.Resting.Elapsed.TotalMilliseconds -ge 400
    }
    $rect = [ApertureTest]::TrayIconRect($process.Id)
    if (!$rect) { throw 'Shell_NotifyIconGetRect did not find the Aperture tray icon.' }
    Click-At ([int](($rect.Left + $rect.Right) / 2)) ([int](($rect.Top + $rect.Bottom) / 2)) -Right:$Right
}

function Select-TrayMenu([int]$Item) {
    Click-Tray -Right
    Wait-For 'the Aperture context menu' { $null -ne [ApertureTest]::TrayMenuItem($process.Id, 2) }
    $rect = [ApertureTest]::TrayMenuItem($process.Id, $Item)
    if (!$rect) { throw "The Aperture context menu did not have an item at position $Item." }
    Click-At ([int](($rect.Left + $rect.Right) / 2)) ([int](($rect.Top + $rect.Bottom) / 2))
}

function Last-Hotkeys {
    $found = [regex]::Matches((Read-AppLog), 'Aperture hotkeys: ([^\r\n]+)')
    if ($found.Count -gt 0) { $found[$found.Count - 1].Groups[1].Value }
}

function Find-SettingsWindow {
    $name = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty, 'Aperture Settings')
    $owner = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ProcessIdProperty, $process.Id)
    [Windows.Automation.AutomationElement]::RootElement.FindFirst([Windows.Automation.TreeScope]::Children, [Windows.Automation.AndCondition]::new($name, $owner))
}

function Open-Settings {
    Select-TrayMenu 2
    Wait-For 'the Settings window' { $null -ne (Find-SettingsWindow) }
}

function Close-Settings {
    (Find-SettingsWindow).GetCurrentPattern([Windows.Automation.WindowPattern]::Pattern).Close()
    Wait-For 'the Settings window to close' { @([ApertureTest]::VisibleWindows($process.Id)).Count -eq 0 }
}

function Find-SettingsControl([string]$Name) {
    $match = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty, $Name)
    $script:control = $null
    Wait-For "the $Name control" {
        $script:control = (Find-SettingsWindow).FindFirst([Windows.Automation.TreeScope]::Descendants, $match)
        $null -ne $script:control
    }
    $script:control
}

function Startup-Checked {
    (Find-SettingsControl 'Start with Windows').GetCurrentPattern([Windows.Automation.TogglePattern]::Pattern).Current.ToggleState -eq [Windows.Automation.ToggleState]::On
}

function Click-Element($Element) {
    $bounds = $Element.Current.BoundingRectangle
    Click-At ([int]($bounds.Left + $bounds.Width / 2)) ([int]($bounds.Top + $bounds.Height / 2))
}

function Find-ScreenshotsWindow {
    foreach ($window in $shell.Windows()) {
        if ($window.HWND -notin $existingWindows -and $window.LocationURL -like 'file:*' -and
            ([uri]$window.LocationURL).LocalPath -eq $screenshots) {
            return $window
        }
    }
}

function Drag-Selection(
    [int]$FromX = $x,
    [int]$FromY = $y,
    [int]$ToX = ($x + $width),
    [int]$ToY = ($y + $height)
) {
    Drag-Path @(@($FromX, $FromY), @($ToX, $ToY))
}

function Drag-Path([array]$Points) {
    $start = $Points[0]
    $end = $Points[-1]
    [ApertureTest]::Mouse($start[0], $start[1], $virtual.Left, $virtual.Top, $virtual.Width, $virtual.Height, 2)
    try {
        Start-Sleep -Milliseconds 90
        for ($i = 1; $i -lt $Points.Count; $i++) {
            $point = $Points[$i]
            [ApertureTest]::Mouse($point[0], $point[1], $virtual.Left, $virtual.Top, $virtual.Width, $virtual.Height, 0)
            Start-Sleep -Milliseconds 75
        }
    } finally {
        [ApertureTest]::Mouse($end[0], $end[1], $virtual.Left, $virtual.Top, $virtual.Width, $virtual.Height, 4)
    }
    Start-Sleep -Milliseconds 150
    $script:peak = [Math]::Max($script:peak, [ApertureTest]::PrivateWorkingSet($process.Handle))
}

function Assert-Hidden {
    Wait-For 'all overlays to hide' { @([ApertureTest]::VisibleWindows($process.Id)).Count -eq 0 }
}

function Find-ApertureElement([string]$Name, [switch]$IncludeOffscreen) {
    $match = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty, $Name)
    foreach ($window in [ApertureTest]::VisibleWindows($process.Id)) {
        try {
            $element = [Windows.Automation.AutomationElement]::FromHandle($window.Hwnd)
            $control = $element.FindFirst([Windows.Automation.TreeScope]::Descendants, $match)
            if ($control -and ($IncludeOffscreen -or !$control.Current.IsOffscreen)) { return $control }
        } catch [Windows.Automation.ElementNotAvailableException] {
            continue
        }
    }
}

function Assert-Notice([string]$Label, [string]$NoticeName) {
    Wait-For "$Label $NoticeName notice in UI Automation" { $null -ne (Find-ApertureElement $NoticeName) }
    Write-Output "$Label notice: $NoticeName was visible in UI Automation"
}

function Test-ModeSelected([string]$Name) {
    $segment = Find-ApertureElement $Name
    if (!$segment) { return $false }
    $pattern = $segment.GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern)
    $pattern.Current.IsSelected
}

function Get-DisplayScale {
    $pattern = "Aperture froze display \d+ at \($($display.Left), $($display.Top)\), \d+x\d+ pixels, scale ([\d.]+)"
    $frozen = [regex]::Match((Read-AppLog), $pattern)
    if (!$frozen.Success) { throw 'The selected display scale was missing from the Aperture log.' }
    [double]::Parse($frozen.Groups[1].Value, [Globalization.CultureInfo]::InvariantCulture)
}

function Click-Toolbar(
    [ValidateSet('GIF', 'Pen', 'Line', 'Arrow', 'Box', 'Redact', 'Color', 'Undo', 'Copy', 'Save', 'Record', 'Close')]
    [string]$Button,
    [int]$Edge = ($y + $height),
    [switch]$Above,
    [switch]$Padding
) {
    $scale = Get-DisplayScale
    $buttonSize = 30
    $barPadding = 4
    $gap = 8
    $buttons = if ($Button -eq 'Record') { @('Screenshot', 'GIF', 'Video', 'Text', 'Record', 'Close') }
               else { @('Screenshot', 'GIF', 'Video', 'Text', 'Pen', 'Line', 'Arrow', 'Box', 'Redact', 'Color', 'Undo', 'Copy', 'Save', 'Close') }
    $barWidth = $buttons.Count * $buttonSize + 2 * $barPadding
    $barHeight = $buttonSize + 2 * $barPadding
    $barLeft = [Math]::Max($display.Left, $x + $width - $barWidth * $scale)
    $offsetX = if ($Padding) { $barPadding / 2 } else { $barPadding + $buttonSize * ([array]::IndexOf($buttons, $Button) + 0.5) }
    $mouseX = [int][Math]::Round($barLeft + $offsetX * $scale)
    $centerOffset = ($gap + $barHeight / 2) * $scale
    $mouseY = if ($Above) { [int][Math]::Round($Edge - $centerOffset) } else { [int][Math]::Round($Edge + $centerOffset) }
    Click-At $mouseX $mouseY
    Start-Sleep -Milliseconds 100
}

function Check-Copy(
    [string]$Label,
    [scriptblock]$Action,
    [int]$ExpectedWidth = $width,
    [int]$ExpectedHeight = $height,
    [scriptblock]$Select = { Drag-Selection },
    [scriptblock]$Inspect = {},
    [switch]$CheckNotice,
    [switch]$AlreadyOpen
) {
    if ($AlreadyOpen) { Start-Picker {} }
    else { Start-Picker }
    & $Select
    $before = [ApertureTest]::GetClipboardSequenceNumber()
    $logStart = (Read-AppLog).Length
    & $Action
    Wait-For "$Label clipboard write" {
        [ApertureTest]::GetClipboardSequenceNumber() -ne $before -and
            (Read-AppLog).Substring($logStart) -match 'Aperture copied \d+x\d+'
    }
    if ($CheckNotice) { Assert-Notice $Label 'Copied' }
    $image = [Windows.Forms.Clipboard]::GetImage()
    if (!$image) { throw "$Label did not copy an image." }
    try {
        if ($image.Width -ne $ExpectedWidth -or $image.Height -ne $ExpectedHeight) {
            throw "$Label copied $($image.Width)x$($image.Height). Expected ${ExpectedWidth}x${ExpectedHeight}."
        }
        & $Inspect $image
        Write-Output "$Label clipboard image: $($image.Width)x$($image.Height) physical pixels"
    } finally {
        $image.Dispose()
    }
    Assert-Hidden
}

function Check-Text {
    $expected = 'Aperture copies text'
    $fixture = [Windows.Forms.Form]::new()
    $font = [Drawing.Font]::new('Segoe UI', 36, [Drawing.GraphicsUnit]::Pixel)
    try {
        $fixture.StartPosition = 'Manual'
        $fixture.FormBorderStyle = 'None'
        $fixture.ShowInTaskbar = $false
        $fixture.TopMost = $true
        $fixture.BackColor = [Drawing.Color]::White
        $fixture.Bounds = [Drawing.Rectangle]::new(($primary.Left + 100), ($primary.Top + 100), 480, 140)
        $label = [Windows.Forms.Label]::new()
        $label.Dock = 'Fill'
        $label.TextAlign = 'MiddleCenter'
        $label.Font = $font
        $label.Text = $expected
        $fixture.Controls.Add($label)
        $fixture.Show()
        $fixture.Refresh()
        [Windows.Forms.Application]::DoEvents()

        Start-Picker
        $bounds = [ApertureTest]::ExtendedFrame($fixture.Handle)
        Drag-Selection ($bounds.Left + 5) ($bounds.Top + 5) ($bounds.Right - 5) ($bounds.Bottom - 5)
        [ApertureTest]::Chord(@(0x54))
        Wait-For 'T to check the Text segment' { Test-ModeSelected 'Text' }
        $before = [ApertureTest]::GetClipboardSequenceNumber()
        [ApertureTest]::Chord(@(0x0D))
        Assert-Notice 'Text Enter' 'Copied 1 line'
        Wait-For 'Text Enter clipboard write' {
            [ApertureTest]::GetClipboardSequenceNumber() -ne $before
        }
        $actual = [Windows.Forms.Clipboard]::GetText()
        if ($actual -cne $expected) { throw "Text Enter copied '$actual'. Expected '$expected'." }
        Write-Output "Text Enter clipboard text: $actual"
        Assert-Hidden
    } finally {
        $fixture.Dispose()
        $font.Dispose()
    }
}

function Move-PickerPointer([int]$X, [int]$Y, [string]$Label) {
    [ApertureTest]::Mouse($X, $Y, $virtual.Left, $virtual.Top, $virtual.Width, $virtual.Height, 0)
    Wait-For "$Label hover preview" { $null -ne (Find-ApertureElement $Label) }
    if (Find-ApertureElement 'Copy') { throw 'The toolbar appeared before the hover target was selected.' }
}

function Check-WindowSnap {
    $fixture = [Windows.Forms.Form]::new()
    try {
        $fixture.Text = 'Aperture window snap fixture'
        $fixture.StartPosition = 'Manual'
        $fixture.TopMost = $true
        $fixture.BackColor = [Drawing.Color]::RoyalBlue
        $fixture.Bounds = [Drawing.Rectangle]::new(($primary.Left + 100), ($primary.Top + 100), 313, 227)
        $fixture.Show()
        $fixture.Refresh()
        $bounds = [ApertureTest]::ExtendedFrame($fixture.Handle)
        $middleX = [int][Math]::Floor($bounds.Width / 2)
        $middleY = [int][Math]::Floor($bounds.Height / 2)
        $pointerX = $bounds.Left + $middleX
        $pointerY = $bounds.Top + $middleY
        $times = [char]0x00d7
        $windowLabel = "Window $($bounds.Width) $times $($bounds.Height) px"
        $enter = { [ApertureTest]::Chord(@(0x0D)) }
        $inspect = {
            param($image)
            Assert-Pixel $image $middleX $middleY $fixture.BackColor 'Center of snapped window' 2
        }
        $moveAway = {
            [ApertureTest]::Mouse(($primary.Left + 20), ($primary.Top + 20), $virtual.Left, $virtual.Top, $virtual.Width, $virtual.Height, 0)
        }
        & $moveAway
        Check-Copy 'Window hover and click, DWM bounds' $enter $bounds.Width $bounds.Height {
            Move-PickerPointer $pointerX $pointerY $windowLabel
            Click-At $pointerX $pointerY
        } $inspect
        & $moveAway
        Check-Copy 'Window hover and Space, DWM bounds' $enter $bounds.Width $bounds.Height {
            Move-PickerPointer $pointerX $pointerY $windowLabel
            [ApertureTest]::Chord(@(0x20))
            Wait-For 'the toolbar after pressing Space' { $null -ne (Find-ApertureElement 'Copy') }
        } $inspect

        foreach ($screen in $screens) {
            $bounds = $screen.Bounds
            $point = [ApertureTest]::BareDesktopPoint($bounds)
            if ($null -eq $point) { continue }
            $displayLabel = "Display $($bounds.Width) $times $($bounds.Height) px"
            Check-Copy 'Bare desktop hover and click' $enter $bounds.Width $bounds.Height {
                Move-PickerPointer $point.X $point.Y $displayLabel
                Click-At $point.X $point.Y
            }
            return
        }
        throw 'No bare desktop point was visible on any display for the display snap check.'
    } finally {
        $fixture.Dispose()
    }
}

function Check-Save(
    [string]$Label,
    [scriptblock]$Action,
    [scriptblock]$Select = { Drag-Selection },
    [scriptblock]$Inspect = {},
    [switch]$CheckNotice
) {
    Start-Picker
    & $Select
    $logStart = (Read-AppLog).Length
    & $Action
    Wait-For "$Label PNG save" { (Read-AppLog).Substring($logStart) -match 'Aperture saved ' }
    $png = [regex]::Match((Read-AppLog).Substring($logStart), 'Aperture saved ([^\r\n]+)').Groups[1].Value
    $pngs.Add($png)
    if ($CheckNotice) {
        Assert-Notice $Label 'Saved'
        Wait-For 'the saved PNG message in aperture.log' {
            Select-String -LiteralPath $appLog -Encoding UTF8 -Pattern " Aperture saved $png" -SimpleMatch -Quiet
        }
        Write-Output 'Log file: the completed PNG save reached aperture.log'
    }
    if ((Split-Path -Parent $png) -ne $screenshots -or
        (Split-Path -Leaf $png) -cnotmatch '^Aperture \d{4}-\d{2}-\d{2} at \d{2}\.\d{2}\.\d{2}( \(([2-9]|\d{2,})\))?\.png$') {
        throw "PNG was saved to an unexpected path: $png"
    }
    $saved = [Drawing.Image]::FromFile($png)
    try {
        if ($saved.Width -ne $width -or $saved.Height -ne $height) {
            throw "$Label saved $($saved.Width)x$($saved.Height). Expected ${width}x${height}."
        }
        & $Inspect $saved
        Write-Output "$Label PNG: $($saved.Width)x$($saved.Height) physical pixels in the Pictures known folder, named $(Split-Path -Leaf $png)"
    } finally {
        $saved.Dispose()
    }
    Assert-Hidden
}

function Assert-Pixel([Drawing.Bitmap]$Image, [int]$X, [int]$Y, [Drawing.Color]$Expected, [string]$Label, [int]$Tolerance = 0) {
    $pixel = $Image.GetPixel($X, $Y)
    foreach ($channel in @('R', 'G', 'B')) {
        if ([Math]::Abs([int]$pixel.$channel - [int]$Expected.$channel) -gt $Tolerance) {
            throw "$Label at ($X, $Y) was $pixel. Expected $Expected within $Tolerance per channel."
        }
    }
}

function Check-Annotations {
    $background = [Drawing.Color]::FromArgb(25, 76, 112)
    $red = [Drawing.Color]::FromArgb(255, 48, 56)
    $yellow = [Drawing.Color]::FromArgb(255, 219, 66)
    $green = [Drawing.Color]::FromArgb(63, 214, 110)
    $fixture = [Windows.Forms.Form]::new()
    try {
        $fixture.StartPosition = 'Manual'
        $fixture.FormBorderStyle = 'None'
        $fixture.ShowInTaskbar = $false
        $fixture.TopMost = $true
        $fixture.BackColor = $background
        $fixture.Bounds = [Drawing.Rectangle]::new(($x - 16), ($y - 16), ($width + 32), ($height + 32))
        $fixture.Show()
        [Windows.Forms.Application]::DoEvents()

        # Copy closes the picker. The fixture holds the same desktop pixels across captures.
        $reference = @{}
        Check-Copy 'Unmarked reference' { [ApertureTest]::Chord(@(0x11, 0x43)) } -Inspect {
            param($image)
            Assert-Pixel $image 40 40 $background 'Reference box interior' 2
            Assert-Pixel $image 155 116 $background 'Reference undone line midpoint' 2
            $reference.Interior = $image.GetPixel(40, 40)
            $reference.Undone = $image.GetPixel(155, 116)
        }
        Check-Copy 'Ctrl+C after drawing and Ctrl+Z' {
            [ApertureTest]::Chord(@(0x11, 0x43))
        } -Select {
            Drag-Selection
            Click-Toolbar Box
            Drag-Selection ($x + 22) ($y + 24) ($x + 78) ($y + 66)
            Click-Toolbar Arrow
            Drag-Selection ($x + 110) ($y + 35) ($x + 192) ($y + 35)
            Click-Toolbar Pen
            Drag-Path @(
                @(($x + 24), ($y + 98)), @(($x + 46), ($y + 98)),
                @(($x + 46), ($y + 118)), @(($x + 76), ($y + 118))
            )
            Click-Toolbar Line
            Drag-Selection ($x + 110) ($y + 80) ($x + 195) ($y + 80)
            Drag-Selection ($x + 110) ($y + 116) ($x + 195) ($y + 116)
            [ApertureTest]::Chord(@(0x11, 0x5A))
            Start-Sleep -Milliseconds 100
        } -Inspect {
            param($image)
            Assert-Pixel $image 50 24 $red 'Box top outline' 8
            Assert-Pixel $image 78 46 $red 'Box right outline' 8
            Assert-Pixel $image 145 35 $red 'Arrow shaft' 8
            Assert-Pixel $image 35 98 $red 'Pen first segment' 8
            Assert-Pixel $image 46 108 $red 'Pen second segment' 8
            Assert-Pixel $image 155 80 $red 'Kept line midpoint' 8
            Assert-Pixel $image 40 40 $reference.Interior 'Box interior'
            Assert-Pixel $image 155 116 $reference.Undone 'Undone line midpoint'
        }
        Write-Output 'Annotation clipboard pixels: box outline, arrow shaft, pen path, and kept line were red. Box interior and undone line matched the unmarked reference.'

        Check-Copy 'Enter after keyboard annotations' { [ApertureTest]::Chord(@(0x0D)) } -Select {
            [ApertureTest]::Chord(@(0x42))
            Start-Sleep -Milliseconds 100
            Drag-Selection
            Drag-Selection ($x + 22) ($y + 24) ($x + 78) ($y + 66)
            [ApertureTest]::Chord(@(0x47))
            [ApertureTest]::Chord(@(0x33))
            [ApertureTest]::Chord(@(0x50))
            Start-Sleep -Milliseconds 100
            Drag-Path @(
                @(($x + 24), ($y + 98)), @(($x + 46), ($y + 98)),
                @(($x + 46), ($y + 118)), @(($x + 76), ($y + 118))
            )
            [ApertureTest]::Chord(@(0x11, 0x5A))
            Start-Sleep -Milliseconds 100
            [ApertureTest]::Chord(@(0x11, 0x59))
            Start-Sleep -Milliseconds 100
        } -Inspect {
            param($image)
            Assert-Pixel $image 50 24 $red 'Box drawn with B' 8
            Assert-Pixel $image 78 46 $red 'Box right outline' 8
            Assert-Pixel $image 35 98 $green 'Redone green pen first segment' 8
            Assert-Pixel $image 46 108 $green 'Redone green pen second segment' 8
        }
        Write-Output 'Keyboard annotation pixels: B drew a red box before the mode switch. 3 set green, P drew the pen path, and Ctrl+Z then Ctrl+Y restored it.'

        Check-Save 'Toolbar Save after drawing' { Click-Toolbar Save } -Select {
            Drag-Selection
            Click-Toolbar Line
            Drag-Selection ($x + 110) ($y + 80) ($x + 195) ($y + 80)
            Click-Toolbar Undo
            Click-Toolbar Color
            Drag-Selection ($x + 110) ($y + 116) ($x + 195) ($y + 116)
        } -Inspect {
            param($image)
            Assert-Pixel $image 155 80 $background 'Line removed by toolbar Undo' 2
            Assert-Pixel $image 155 116 $yellow 'Saved yellow line midpoint' 8
        }
        Write-Output 'Annotation PNG pixels: toolbar Undo removed the first line and the saved line was yellow.'
    } finally {
        $fixture.Dispose()
    }
}

function Check-Redaction {
    $fixture = [Windows.Forms.Form]::new()
    $pattern = [Drawing.Bitmap]::new($width, $height)
    $reference = @{ Image = $null }
    try {
        $dark = [Drawing.Color]::FromArgb(16, 32, 48)
        $light = [Drawing.Color]::FromArgb(240, 224, 208)
        $middle = [Drawing.Color]::FromArgb(128, 96, 64)
        for ($row = 0; $row -lt $height; $row++) {
            for ($col = 0; $col -lt $width; $col++) {
                $color = if (($col + $row) % 2 -eq 0) { $dark }
                         elseif ($col -lt 89) { $light }
                         else { $middle }
                $pattern.SetPixel($col, $row, $color)
            }
        }
        $fixture.StartPosition = 'Manual'
        $fixture.FormBorderStyle = 'None'
        $fixture.ShowInTaskbar = $false
        $fixture.TopMost = $true
        $fixture.BackgroundImage = $pattern
        $fixture.BackgroundImageLayout = 'None'
        $fixture.Bounds = [Drawing.Rectangle]::new($x, $y, $width, $height)
        $fixture.Show()
        [Windows.Forms.Application]::DoEvents()

        $copy = { [ApertureTest]::Chord(@(0x11, 0x43)) }
        Check-Copy 'Redaction reference' $copy -Inspect {
            param($image)
            Assert-Pixel $image 50 50 $dark 'Checkerboard dark pixel' 2
            Assert-Pixel $image 51 50 $light 'Checkerboard light pixel' 2
            Assert-Pixel $image 99 50 $middle 'Checkerboard middle pixel' 2
            $reference.Image = $image.Clone()
        }
        $scale = Get-DisplayScale
        $block = [Math]::Max(4, [int][Math]::Round(10 * $scale, [MidpointRounding]::AwayFromZero))
        $gridX = $display.Left - $x
        $gridY = $display.Top - $y
        $left = 29
        $top = 23
        $right = 174
        $bottom = 111
        $firstCol = $gridX + $block * [int][Math]::Floor(($left - $gridX) / $block)
        $firstRow = $gridY + $block * [int][Math]::Floor(($top - $gridY) / $block)
        $draw = { Drag-Selection ($x + $left) ($y + $top) ($x + $right) ($y + $bottom) }
        $selectRedact = {
            Drag-Selection
            [ApertureTest]::Chord(@(0x58))
            Start-Sleep -Milliseconds 100
            & $draw
        }
        $inspectRedacted = {
            param($image)
            for ($row = $firstRow; $row -lt $bottom; $row += $block) {
                for ($col = $firstCol; $col -lt $right; $col += $block) {
                    $r = $g = $b = 0
                    for ($j = $row; $j -lt $row + $block; $j++) {
                        for ($i = $col; $i -lt $col + $block; $i++) {
                            $pixel = $reference.Image.GetPixel($i, $j)
                            $r += $pixel.R
                            $g += $pixel.G
                            $b += $pixel.B
                        }
                    }
                    $mean = [Drawing.Color]::FromArgb(
                        [int][Math]::Round($r / ($block * $block)),
                        [int][Math]::Round($g / ($block * $block)),
                        [int][Math]::Round($b / ($block * $block)))
                    $fillLeft = [Math]::Max($col, $left)
                    $fillTop = [Math]::Max($row, $top)
                    $fill = $image.GetPixel($fillLeft, $fillTop)
                    Assert-Pixel $image $fillLeft $fillTop $mean 'Redaction block mean' 1
                    for ($j = $fillTop; $j -lt [Math]::Min($row + $block, $bottom); $j++) {
                        for ($i = $fillLeft; $i -lt [Math]::Min($col + $block, $right); $i++) {
                            Assert-Pixel $image $i $j $fill 'Uniform redaction block'
                        }
                    }
                }
            }
            Assert-Pixel $image ($left - 1) $top ($reference.Image.GetPixel(($left - 1), $top)) 'Pixel beside redaction'
            Assert-Pixel $image $right $bottom ($reference.Image.GetPixel($right, $bottom)) 'Pixel outside redaction'
        }
        Check-Copy 'X after drawing a redaction' $copy -Select $selectRedact -Inspect $inspectRedacted
        Write-Output 'Redaction clipboard pixels: every block was uniform and matched the checkerboard mean within one per channel.'

        Check-Copy 'Ctrl+Z after drawing a redaction' $copy -Select {
            & $selectRedact
            [ApertureTest]::Chord(@(0x11, 0x5A))
        } -Inspect {
            param($image)
            for ($row = $top; $row -lt $bottom; $row++) {
                for ($col = $left; $col -lt $right; $col++) {
                    Assert-Pixel $image $col $row ($reference.Image.GetPixel($col, $row)) 'Undo restored checkerboard detail'
                }
            }
        }
        Write-Output 'Redaction undo: Ctrl+Z restored every checkerboard pixel in the copied area.'

        Check-Save 'Toolbar Save after redacting' { Click-Toolbar Save } -Select {
            Drag-Selection
            Click-Toolbar Redact
            & $draw
        } -Inspect $inspectRedacted
        Write-Output 'Redaction PNG pixels: the toolbar Redact button produced the same block averages.'
    } finally {
        if ($reference.Image) { $reference.Image.Dispose() }
        $fixture.Dispose()
        $pattern.Dispose()
    }
}

function Check-Close([string]$Label, [scriptblock]$Action) {
    Start-Picker
    Drag-Selection
    $before = [ApertureTest]::GetClipboardSequenceNumber()
    & $Action
    Assert-Hidden
    if ([ApertureTest]::GetClipboardSequenceNumber() -ne $before) {
        throw "$Label changed the clipboard."
    }
    Write-Output "${Label}: all overlays hidden, clipboard unchanged"
}

function Assert-RecordingFrames([string]$Path, [int]$Width, [int]$Height, [array]$Colors) {
    $data = [IO.File]::ReadAllBytes($Path)
    $gifWidth = [BitConverter]::ToUInt16($data, 6)
    $gifHeight = [BitConverter]::ToUInt16($data, 8)
    if ($gifWidth -ne $Width -or $gifHeight -ne $Height) {
        throw "GIF dimensions were ${gifWidth}x${gifHeight}. Expected ${Width}x${Height} physical pixels."
    }
    $stream = [IO.MemoryStream]::new($data)
    try {
        $gif = [Windows.Media.Imaging.GifBitmapDecoder]::new($stream, 'PreservePixelFormat', 'OnLoad')
        if ($gif.Frames.Count -lt 2) { throw 'Expected more than one GIF frame.' }
        $seen = [Collections.Generic.HashSet[int]]::new()
        [int[]]$palette = @($Colors | ForEach-Object { $_.ToArgb() })
        foreach ($frame in $gif.Frames) {
            $image = [Windows.Media.Imaging.FormatConvertedBitmap]::new($frame, [Windows.Media.PixelFormats]::Bgra32, $null, 0)
            $stride = $image.PixelWidth * 4
            $pixels = [byte[]]::new($stride * $image.PixelHeight)
            $image.CopyPixels($pixels, $stride, 0)
            [ApertureTest]::CheckFrame($pixels, $palette, $seen)
        }
        if ($seen.Count -ne $Colors.Count) { throw 'The GIF did not show both fixture colors.' }
        Write-Output "GIF: ${gifWidth}x${gifHeight} physical pixels, $($gif.Frames.Count) frames, only fixture colors in every frame"
    } finally {
        $stream.Dispose()
    }
}

function Check-Recording {
    $display = $primary
    $x = $display.Left + 120
    $y = $display.Top + 100
    $existing = @(Get-ChildItem -LiteralPath $screenshots -File -Filter '*.gif*' | ForEach-Object FullName)
    $newGifs = { Get-ChildItem -LiteralPath $screenshots -File -Filter 'Aperture *.gif' | Where-Object FullName -NotIn $existing }
    $newParts = { Get-ChildItem -LiteralPath $screenshots -File -Filter 'Aperture *.gif.part' | Where-Object FullName -NotIn $existing }
    $colors = @([Drawing.Color]::FromArgb(25, 76, 112), [Drawing.Color]::FromArgb(39, 124, 87))
    $fixture = [Windows.Forms.Form]::new()
    try {
        $fixture.StartPosition = 'Manual'
        $fixture.FormBorderStyle = 'None'
        $fixture.ShowInTaskbar = $false
        $fixture.TopMost = $true
        $fixture.Bounds = [Drawing.Rectangle]::FromLTRB($display.Left, $display.Top, $display.Right, $display.Bottom)
        $fixture.BackColor = $colors[0]
        $fixture.Show()
        Click-At $x $y
        [Windows.Forms.Application]::DoEvents()
        $foreground = [ApertureTest]::GetForegroundWindow()
        if ($foreground -ne $fixture.Handle) { throw 'The recording fixture did not take the foreground.' }

        Start-Picker
        $scale = Get-DisplayScale
        # Leave too little space above and below the drag for the recording pill.
        $left = $display.Left + 32
        $right = [Math]::Min($display.Right - 32, $left + [int][Math]::Ceiling(330 * $scale))
        $top = $display.Top + 2
        $bottom = $display.Bottom - 2
        Drag-Selection $left $top $right $bottom
        Wait-For 'the checked Screenshot segment' { Test-ModeSelected 'Screenshot' }
        Click-Element (Find-ApertureElement 'GIF')
        Wait-For 'clicking GIF to check its segment' { Test-ModeSelected 'GIF' }
        [ApertureTest]::Chord(@(0x10, 0x09))
        Wait-For 'Shift+Tab to check the Screenshot segment' { Test-ModeSelected 'Screenshot' }
        [ApertureTest]::Chord(@(0x09))
        Wait-For 'Tab to check the GIF segment' { Test-ModeSelected 'GIF' }
        [ApertureTest]::Chord(@(0x53))
        Wait-For 'S to check the Screenshot segment' { Test-ModeSelected 'Screenshot' }
        [ApertureTest]::Mouse(($left - 12), $y, $virtual.Left, $virtual.Top, $virtual.Width, $virtual.Height, 0)
        [ApertureTest]::Chord(@(0x47))
        Wait-For 'the GIF toolbar to replace Copy with Record' {
            (Test-ModeSelected 'GIF') -and $null -ne (Find-ApertureElement 'Record')
        }
        if ((Find-ApertureElement 'Pen' -IncludeOffscreen) -or (Find-ApertureElement 'Save' -IncludeOffscreen)) {
            throw 'GIF mode exposed Pen or Save in UI Automation.'
        }
        Write-Output 'Mode switch: Tab and Shift+Tab changed the checked segment. G selected GIF, with Record and no Pen or Save in UI Automation.'
        if (Find-ApertureElement 'Redact' -IncludeOffscreen) {
            throw 'GIF mode exposed Redact in UI Automation.'
        }
        Write-Output 'Redaction visibility: GIF mode had no Redact button in UI Automation.'
        [ApertureTest]::Chord(@(0x0D))
        Wait-For 'the active GIF part file' { @(& $newParts).Count -eq 1 }
        Wait-For 'the foreground to return to the recording fixture' {
            [Windows.Forms.Application]::DoEvents()
            [ApertureTest]::GetForegroundWindow() -eq $foreground
        }
        Write-Output 'GIF recording: the pre-picker window regained the foreground'

        for ($i = 0; $i -lt 8; $i++) {
            $fixture.BackColor = $colors[$i % $colors.Count]
            $fixture.Update()
            [Windows.Forms.Application]::DoEvents()
            Start-Sleep -Milliseconds 250
        }
        $clipboard = [ApertureTest]::GetClipboardSequenceNumber()
        [ApertureTest]::Chord($hotkey)
        Wait-For 'the GIF save and clipboard write' {
            @(& $newGifs).Count -eq 1 -and [ApertureTest]::GetClipboardSequenceNumber() -ne $clipboard
        }
        $gif = & $newGifs
        $files = [Windows.Forms.Clipboard]::GetFileDropList()
        if ($files -notcontains $gif.FullName) { throw "The clipboard file drop list did not contain $($gif.FullName)." }
        if (@(& $newParts).Count -ne 0) { throw 'A GIF part file remained after stop.' }
        Assert-RecordingFrames $gif.FullName ($right - $left) ($bottom - $top) $colors
        Write-Output 'GIF stop hotkey: the saved GIF was on the clipboard as a file and no part file remained'
        Assert-Hidden

        Start-Picker
        Drag-Selection
        Click-Toolbar GIF
        Click-Toolbar Record
        Wait-For 'the second active GIF part file' { @(& $newParts).Count -eq 1 }
        $pillLeft = [Math]::Max($display.Left, $x + $width - 260 * $scale)
        $discardX = [int][Math]::Round($pillLeft + 222 * $scale)
        $discardY = [int][Math]::Round($y + $height + 27 * $scale)
        # The pill sits on a click-through window that takes the mouse only once the pointer rests on a button.
        [ApertureTest]::Mouse($discardX, $discardY, $virtual.Left, $virtual.Top, $virtual.Width, $virtual.Height, 0)
        Start-Sleep -Milliseconds 300
        Click-At $discardX $discardY
        Assert-Hidden
        $remaining = @(& $newGifs)
        if ($remaining.Count -ne 1 -or $remaining[0].FullName -ne $gif.FullName -or @(& $newParts).Count -ne 0) {
            throw 'Discard left a new GIF or part file.'
        }
        Write-Output 'GIF Discard: no new GIF or part file remained'
    } finally {
        $fixture.Dispose()
        & $newGifs | Remove-Item
    }
}

function Check-Video {
    $evenWidth = $width - ($width % 2)
    $evenHeight = $height - ($height % 2)
    $existing = @(Get-ChildItem -LiteralPath $screenshots -File -Filter '*.mp4*' | ForEach-Object FullName)
    $newVideos = { Get-ChildItem -LiteralPath $screenshots -File -Filter 'Aperture *.mp4' | Where-Object FullName -NotIn $existing }
    $newParts = { Get-ChildItem -LiteralPath $screenshots -File -Filter 'Aperture *.mp4.part' | Where-Object FullName -NotIn $existing }
    try {
        Start-Picker
        [ApertureTest]::Chord(@(0x56))
        Drag-Selection $x $y ($x + $evenWidth) ($y + $evenHeight)
        [ApertureTest]::Chord(@(0x0D))
        Wait-For 'the active MP4 part file' { @(& $newParts).Count -eq 1 }
        Wait-For 'the video timer to reach 0:02' { $null -ne (Find-ApertureElement '0:02') }
        $clipboard = [ApertureTest]::GetClipboardSequenceNumber()
        [ApertureTest]::Chord($hotkey)
        Wait-For 'the MP4 save and clipboard write' {
            @(& $newVideos).Count -eq 1 -and [ApertureTest]::GetClipboardSequenceNumber() -ne $clipboard
        }
        $video = & $newVideos
        if ([Windows.Forms.Clipboard]::GetFileDropList() -notcontains $video.FullName) {
            throw "The clipboard file drop list did not contain $($video.FullName)."
        }
        if (@(& $newParts).Count -ne 0) { throw 'An MP4 part file remained after stop.' }
        $culture = [Globalization.CultureInfo]::InvariantCulture
        $size = if ($video.Length -ge 1000000) { ($video.Length / 1000000).ToString('0.0', $culture) + ' MB' }
                elseif ($video.Length -ge 1000) { ($video.Length / 1000).ToString('0.0', $culture) + ' KB' }
                else { "$($video.Length) B" }
        Assert-Notice 'MP4' "Copied $size"
        $info = & ffprobe -v error -select_streams v:0 -show_entries stream=codec_name,width,height,duration -of json $video.FullName
        if ($LASTEXITCODE -ne 0) { throw 'ffprobe could not read the saved MP4.' }
        $stream = (($info -join [Environment]::NewLine) | ConvertFrom-Json).streams[0]
        if ($stream.codec_name -ne 'h264' -or $stream.width -ne $evenWidth -or $stream.height -ne $evenHeight) {
            throw "Expected H.264 at ${evenWidth}x${evenHeight}, got $($stream.codec_name) at $($stream.width)x$($stream.height)."
        }
        if ([double]$stream.duration -lt 1.5 -or [double]$stream.duration -gt 3.5) {
            throw "Expected roughly 2 seconds of video, got $($stream.duration)."
        }
        Write-Output "MP4 stop hotkey: H.264 at ${evenWidth}x${evenHeight}, $($stream.duration) s, file on clipboard, no part file remained"
        Assert-Hidden
    } finally {
        & $newVideos | Remove-Item
    }
}

function Update-DisplayBounds {
    $script:screens = @([ApertureTest]::Displays())
    $script:displayCount = $screens.Count
    $bounds = $screens.Bounds
    $left = ($bounds.Left | Measure-Object -Minimum).Minimum
    $top = ($bounds.Top | Measure-Object -Minimum).Minimum
    $right = ($bounds.Right | Measure-Object -Maximum).Maximum
    $bottom = ($bounds.Bottom | Measure-Object -Maximum).Maximum
    $script:virtual = [Drawing.Rectangle]::FromLTRB($left, $top, $right, $bottom)
    $script:primary = ($screens | Where-Object Primary).Bounds
}

function Get-ApertureProcesses {
    Get-Process -Name aperture -ErrorAction SilentlyContinue | Where-Object SessionId -EQ $sessionId
}

function Stop-Aperture($App, [string]$Path) {
    if ($App.HasExited) { return }
    $request = $null
    try {
        $request = Start-Process -FilePath $Path -ArgumentList '--quit' -PassThru -WindowStyle Hidden
    } catch {
        Write-Verbose "Could not ask $Path to quit. $($_.Exception.Message)"
    }
    if (!$App.WaitForExit(5000)) {
        Stop-Process -InputObject $App -Force
        $App.WaitForExit()
    }
    if ($request -and !$request.HasExited -and !$request.WaitForExit(1000)) {
        Stop-Process -InputObject $request -Force
        $request.WaitForExit()
    }
}

function Wait-ForHandoff($OldProcess) {
    if (!$OldProcess.WaitForExit(12000) -or $OldProcess.ExitCode -ne 0) {
        throw "Aperture process $($OldProcess.Id) did not exit cleanly for the display handoff."
    }
    if (@([ApertureTest]::VisibleWindows($OldProcess.Id)).Count -ne 0) {
        throw 'The old process left a visible window after the display handoff.'
    }
    $marker = "Aperture took over from $($OldProcess.Id)"
    $deadline = [Diagnostics.Stopwatch]::StartNew()
    do {
        $text = Read-LogFile $appLog
        $entry = $text.LastIndexOf($marker)
        $next = Get-ApertureProcesses | Where-Object { $_.Path -eq $binary -and $_.Id -ne $OldProcess.Id }
        if ($next -and $entry -ge 0 -and $text.Substring($entry) -match 'Aperture tray ready') {
            # Retain the handle so the exit code stays readable after the next handoff.
            $null = $next.Handle
            $script:process = $next
            $script:handoffMarker = $marker
            return
        }
        Start-Sleep -Milliseconds 25
    } while ($deadline.Elapsed.TotalSeconds -lt 12)
    throw "Aperture did not log a tray-ready handoff from $($OldProcess.Id) or start a new process."
}

function Check-DisplayCopy([string]$Device, $Mode, [string]$Label, [switch]$AlreadyOpen) {
    Update-DisplayBounds
    $display = ($screens | Where-Object DeviceName -EQ $Device).Bounds
    if ($display.Width -ne $Mode.Width -or $display.Height -ne $Mode.Height) {
        throw "$Device has bounds $($display.Width)x$($display.Height). Expected $($Mode.Width)x$($Mode.Height)."
    }
    $x = $display.Left + 120
    $y = $display.Top + 100
    Check-Copy $Label { [ApertureTest]::Chord(@(0x11, 0x43)) } -AlreadyOpen:$AlreadyOpen
}

function Check-DisplayChanges {
    $secondary = $screens | Where-Object { !$_.Primary } | Select-Object -First 1
    if (!$secondary) { throw 'Display-change verification requires a secondary display.' }
    $device = $secondary.DeviceName
    $original = [ApertureTest]::CurrentMode($device)
    $alternate = [ApertureTest]::AlternateMode($device, $original)
    try {
        foreach ($case in @(
            @{ Label = 'Idle resolution change'; Mode = $alternate; Picking = $false },
            @{ Label = 'Restored resolution'; Mode = $original; Picking = $false },
            @{ Label = 'Resolution change with picker open'; Mode = $alternate; Picking = $true },
            @{ Label = 'Capture-time display mismatch'; Mode = $original; Capture = $true }
        )) {
            if ($case.Picking) { Start-Picker }
            $old = $process
            $before = Read-LogFile $appLog
            $keys = if ($case.Capture) { $hotkey } else { $null }
            [ApertureTest]::ApplyMode($device, $case.Mode, $keys)
            Wait-ForHandoff $old
            $currentLog = Read-LogFile $appLog
            if (!$currentLog.StartsWith($before)) {
                $previousLog = Join-Path (Split-Path -Parent $appLog) 'aperture.old.log'
                $currentLog = (Read-LogFile $previousLog) + $currentLog
            }
            $sinceChange = $currentLog.Substring($before.Length)
            if ($sinceChange -notmatch 'Aperture displays changed; relaunching') {
                throw "Missing relaunch log for $($case.Label)."
            }
            Write-Output "$($case.Label): $($case.Mode.Width)x$($case.Mode.Height), PID $($old.Id) to $($process.Id)"
            if ($case.Capture -and $sinceChange -match 'Aperture frozen displays no longer match the picker') {
                Check-DisplayCopy $device $case.Mode 'Handoff replayed the capture hotkey' -AlreadyOpen
            } else {
                if ($case.Capture) {
                    Write-Output 'Capture-time fallback inconclusive: the display event won the race with the hotkey'
                }
                if (@([ApertureTest]::VisibleWindows($process.Id)).Count -ne 0) {
                    throw "Aperture showed a window without a capture after $($case.Label)."
                }
                Check-DisplayCopy $device $case.Mode $case.Label
            }
        }
    } finally {
        $current = [ApertureTest]::CurrentMode($device)
        if ($current.Width -ne $original.Width -or $current.Height -ne $original.Height -or
            $current.X -ne $original.X -or $current.Y -ne $original.Y -or
            $current.Frequency -ne $original.Frequency -or $current.Orientation -ne $original.Orientation) {
            [ApertureTest]::ApplyMode($device, $original, $null)
        }
        Update-DisplayBounds
    }
}

[ApertureTest]::UsePhysicalCoordinates()
Update-DisplayBounds
$sessionId = (Get-Process -Id $PID).SessionId
$previousApps = @()
$previousPrefsDir = $env:RUNE_PREFS_DIR
$display = $primary
$x = $primary.Left + 120
$y = $primary.Top + 100
$width = 217
$height = 139
$stderrLog = New-TemporaryFile
$handoffMarker = $null
$prefsDir = Join-Path ([IO.Path]::GetTempPath()) ('aperture-prefs-' + [guid]::NewGuid())
$process = $null
$duplicate = $null
$runKey = $null
$originalKind = $null
$runValueSaved = $false
$approvalKey = $null
$approvalKind = $null
$shell = $null
$existingWindows = @()
$folderRequested = $false
$pngs = [Collections.Generic.List[string]]::new()
$script:peak = [uint64]0
$script:activations = [Collections.Generic.List[long]]::new()
try {
    $binary = (Resolve-Path -LiteralPath $Exe).Path
    $previousApps = @(Get-ApertureProcesses | ForEach-Object {
        if (!$_.Path) { throw "Cannot read the executable path for Aperture process $($_.Id)." }
        @{ Process = $_; Path = $_.Path }
    })
    foreach ($app in $previousApps) {
        Stop-Aperture $app.Process $app.Path
    }
    $runKey = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Software\Microsoft\Windows\CurrentVersion\Run', $true)
    if (!$runKey) { throw 'The current user Run key is unavailable.' }
    if ($runKey.GetValueNames() -contains 'Aperture') {
        $originalKind = $runKey.GetValueKind('Aperture')
        $originalValue = $runKey.GetValue('Aperture', $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
    }
    $approvalKey = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run', $true)
    if ($approvalKey -and $approvalKey.GetValueNames() -contains 'Aperture') {
        $approvalValue = $approvalKey.GetValue('Aperture', $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
        $approvalKind = $approvalKey.GetValueKind('Aperture')
    }
    $runValueSaved = $true
    $runKey.SetValue('Aperture', '"C:\Different install\aperture.exe"', [Microsoft.Win32.RegistryValueKind]::String)

    $env:RUNE_PREFS_DIR = $prefsDir
    $process = Start-Process -PassThru -WindowStyle Hidden -FilePath $binary -RedirectStandardError $stderrLog
    Wait-For 'tray and hotkey registration' { (Read-AppLog) -match 'Aperture tray ready' }
    $trayLine = [regex]::Match((Read-AppLog), '(?m)^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3} Aperture tray ready\r?$').Value.TrimEnd()
    if (!$trayLine) { throw 'The tray ready message on stderr had no timestamp.' }
    $appLog = Join-Path $env:LOCALAPPDATA 'Aperture\aperture.log'
    Wait-For 'the timestamped tray ready message in aperture.log' {
        (Test-Path -LiteralPath $appLog) -and
            (Select-String -LiteralPath $appLog -Encoding UTF8 -SimpleMatch $trayLine -Quiet)
    }
    Write-Output 'Log file: the timestamped tray ready message reached both stderr and aperture.log'
    $hotkeyText = Last-Hotkeys
    if ($hotkeyText -notmatch 'Ctrl\+Shift\+S') { throw "Aperture hotkeys are $hotkeyText. Expected Ctrl+Shift+S among them." }
    [uint16[]]$hotkey = switch (($hotkeyText -split ', ')[0]) {
        'Print Screen' { 0x2C }
        'Ctrl+Shift+S' { 0x11; 0x10; 0x53 }
        default { throw "Aperture hotkeys are $hotkeyText." }
    }
    Start-Sleep -Milliseconds 500
    if (@([ApertureTest]::VisibleWindows($process.Id)).Count -ne 0) {
        throw 'Aperture has a visible window while idle.'
    }
    $idle = [ApertureTest]::PrivateWorkingSet($process.Handle)
    Write-Output "Active hotkeys: $hotkeyText"
    Write-Output "Displays: $displayCount ($($primary.Width)x$($primary.Height) primary)"

    $duplicateStart = [Diagnostics.ProcessStartInfo]::new($binary)
    $duplicateStart.UseShellExecute = $false
    $duplicateStart.CreateNoWindow = $true
    $duplicateStart.RedirectStandardError = $true
    $duplicate = [Diagnostics.Process]::Start($duplicateStart)
    if (!$duplicate.WaitForExit(2000) -or ($duplicate.ExitTime - $duplicate.StartTime).TotalSeconds -gt 2) {
        throw 'The second Aperture instance did not exit within 2 seconds.'
    }
    $duplicateMessage = $duplicate.StandardError.ReadToEnd()
    if ($duplicate.ExitCode -ne 0 -or $duplicateMessage -notmatch 'Aperture is already running in this session') {
        throw "Expected a successful duplicate exit with an already-running log. Exit code: $($duplicate.ExitCode). Log: $duplicateMessage"
    }
    $process.Refresh()
    if ($process.HasExited) { throw 'The first Aperture instance exited after launching a second instance.' }
    Write-Output 'Single instance: the second launch exited within 2 seconds and the first stayed running'

    Start-Picker { Click-Tray }
    [ApertureTest]::Chord(@(0x1B))
    Assert-Hidden
    Write-Output 'Primary tray click: full-screen overlays appeared and Escape hid them'

    Start-Picker { Select-TrayMenu 0 }
    [ApertureTest]::Chord(@(0x1B))
    Assert-Hidden
    Write-Output 'Tray Capture: full-screen overlays appeared and Escape hid them'

    Open-Settings
    if (Startup-Checked) { throw 'Start with Windows was on for a stale executable path.' }
    Click-Element (Find-SettingsControl 'Start with Windows')
    $expectedCommand = '"' + $binary + '"'
    Wait-For 'the quoted Aperture Run value and cleared startup approval' {
        $runKey.GetValue('Aperture') -ceq $expectedCommand -and
            $runKey.GetValueKind('Aperture') -eq [Microsoft.Win32.RegistryValueKind]::String -and
            (!$approvalKey -or $approvalKey.GetValueNames() -notcontains 'Aperture')
    }
    Wait-For 'Start with Windows to show on' { Startup-Checked }
    Click-Element (Find-SettingsControl 'Start with Windows')
    Wait-For 'removal of the Aperture Run value' { $runKey.GetValueNames() -notcontains 'Aperture' }
    Wait-For 'Start with Windows to show off' { !(Startup-Checked) }
    Close-Settings
    Write-Output 'Start with Windows: a stale path showed unchecked, toggling on wrote the quoted exe path, and toggling off deleted the value'

    $pictures = [Environment]::GetFolderPath([Environment+SpecialFolder]::MyPictures, [Environment+SpecialFolderOption]::DoNotVerify)
    $screenshots = Join-Path $pictures 'Aperture'
    $shell = New-Object -ComObject Shell.Application
    $existingWindows = @($shell.Windows() | ForEach-Object { $_.HWND })
    $folderRequested = $true
    Select-TrayMenu 1
    Wait-For 'a new Explorer window on the screenshots folder' { $null -ne (Find-ScreenshotsWindow) }
    (Find-ScreenshotsWindow).Quit()
    Wait-For 'the screenshots Explorer window to close' { $null -eq (Find-ScreenshotsWindow) }
    $folderRequested = $false
    Write-Output 'Open screenshots folder: Explorer opened on the folder and the test closed the window'

    Open-Settings
    Click-Element (Find-SettingsControl 'Shortcuts')
    Click-Element (Find-SettingsControl 'Capture secondary shortcut')
    Start-Sleep -Milliseconds 200
    [ApertureTest]::Chord(@(0x11, 0x12, 0x47))
    Wait-For 'the Ctrl+Alt+G rebind' { (Last-Hotkeys) -match '^(Print Screen, )?Ctrl\+Alt\+G$' }
    $prefsFile = Join-Path $prefsDir 'Aperture\prefs.json'
    $saved = Get-Content -Raw -LiteralPath $prefsFile | ConvertFrom-Json
    if ($saved.capture_hotkey_2 -ne 'ctrl+alt+g') { throw "Saved second hotkey is $($saved.capture_hotkey_2)." }
    Close-Settings
    [ApertureTest]::Chord(@(0x11, 0x10, 0x53))
    Start-Sleep -Milliseconds 500
    if (@([ApertureTest]::VisibleWindows($process.Id)).Count -ne 0) { throw 'The released Ctrl+Shift+S still opened the picker.' }
    Start-Picker { [ApertureTest]::Chord(@(0x11, 0x12, 0x47)) }
    [ApertureTest]::Chord(@(0x1B))
    Assert-Hidden
    Open-Settings
    Click-Element (Find-SettingsControl 'Shortcuts')
    Click-Element (Find-SettingsControl 'Reset Capture')
    Wait-For 'the Ctrl+Shift+S restore' { (Last-Hotkeys) -eq $hotkeyText }
    Click-Element (Find-SettingsControl 'Recording')
    Click-Element (Find-SettingsControl 'GIF stop after 5 minutes')
    Wait-For 'the 5 minute GIF limit to be saved' {
        $saved = Get-Content -Raw -LiteralPath $prefsFile | ConvertFrom-Json
        $saved.gif_limit_seconds -eq 300
    }
    Close-Settings
    Write-Output 'Settings: recording Ctrl+Alt+G replaced Ctrl+Shift+S, saved it, and opened the picker; Reset Capture restored it'
    Write-Output 'Settings: Stop after saved the 5 minute GIF limit'

    Check-Copy 'Enter' { [ApertureTest]::Chord(@(0x0D)) } -CheckNotice
    if ($displayCount -gt 1) {
        $display = ($screens | Where-Object { !$_.Primary } | Select-Object -First 1).Bounds
        $x = $display.Left + 120
        $y = $display.Top + 100
    }
    Check-Copy 'Ctrl+C' { [ApertureTest]::Chord(@(0x11, 0x43)) }

    Check-Copy 'Ctrl+C after resize and move' { [ApertureTest]::Chord(@(0x11, 0x43)) } ($width + 32) ($height + 21) {
        Drag-Selection
        $right = $x + $width
        $bottom = $y + $height
        Drag-Selection $right $bottom ($right + 27) ($bottom + 18)
        Drag-Selection ($x + 60) ($y + 50) ($x + 91) ($y + 73)
        $movedRight = $right + 27 + 31
        $movedBottom = $bottom + 18 + 23
        Drag-Selection $movedRight $movedBottom ($movedRight + 5) ($movedBottom + 3)
    }
    Check-Copy 'Ctrl+C after arrow nudge and growth' { [ApertureTest]::Chord(@(0x11, 0x43)) } ($width + 2) $height {
        $right = $primary.Right - 1
        $top = $primary.Top + 100
        Drag-Selection ($right - $width) $top $right ($top + $height)
        [ApertureTest]::Chord(@(0x10, 0x27))
        Start-Sleep -Milliseconds 100
        [ApertureTest]::Chord(@(0x25))
        Start-Sleep -Milliseconds 100
        [ApertureTest]::Chord(@(0x10, 0x27))
        Start-Sleep -Milliseconds 100
    }

    Check-Save 'Ctrl+S' { [ApertureTest]::Chord(@(0x11, 0x53)) } -CheckNotice
    Check-Close 'Second Escape after dropping Pen' {
        [ApertureTest]::Chord(@(0x50))
        Start-Sleep -Milliseconds 100
        [ApertureTest]::Chord(@(0x1B))
        Start-Sleep -Milliseconds 100
        if (@([ApertureTest]::VisibleWindows($process.Id)).Count -ne $displayCount) {
            throw 'The first Escape closed the picker with Pen active.'
        }
        [ApertureTest]::Chord(@(0x1B))
    }

    Check-Copy 'Toolbar Copy after clicking toolbar padding' {
        Click-Toolbar -Padding
        Click-Toolbar Copy
    }
    $bottom = $display.Bottom - 1
    $top = $bottom - $height
    Check-Save 'Toolbar Save above selection' { Click-Toolbar Save -Edge $top -Above } {
        Drag-Selection $x $top ($x + $width) $bottom
    }
    Check-Close 'Toolbar Close' { Click-Toolbar Close }
    Check-Annotations
    Check-Redaction
    Check-Text
    Check-Recording
    Check-Video

    Start-Picker
    [ApertureTest]::Chord(@(0x1B))
    Assert-Hidden
    Write-Output 'Escape before mouse input: all overlays hidden'
    Write-Output 'All picker windows matched physical display bounds and had capture exclusion'

    Start-Sleep -Milliseconds 500
    $returned = [ApertureTest]::PrivateWorkingSet($process.Handle)
    Write-Output ('Private working set: {0:N2} MiB idle, {1:N2} MiB peak sampled during capture and picking, {2:N2} MiB after Escape' -f ($idle / 1MB), ($script:peak / 1MB), ($returned / 1MB))
    Write-Output ("Hotkey to full-screen windows (ms): " + ($script:activations -join ", "))
    $enumeration = [regex]::Matches((Read-AppLog), 'Aperture enumerated \d+ windows in (\d+) us') |
        ForEach-Object { $_.Groups[1].Value }
    Write-Output ("Window enumeration (us): " + ($enumeration -join ", "))
    Check-WindowSnap
    Check-DisplayChanges

    $parts = { @(Get-ChildItem -LiteralPath $screenshots -File -Filter 'Aperture *.gif.part') }
    $existing = (& $parts).Count
    Start-Picker
    Drag-Selection
    Click-Toolbar GIF
    Click-Toolbar Record
    Wait-For 'the GIF part file before Quit' { (& $parts).Count -eq $existing + 1 }
    Select-TrayMenu 4
    if (!$process.WaitForExit(5000) -or $process.ExitCode -ne 0) { throw 'Tray Quit did not exit Aperture successfully.' }
    if ((& $parts).Count -ne $existing) { throw 'Quit during a recording left a GIF part file.' }
    Write-Output 'Tray Quit during a recording: Aperture exited successfully and no part file remained'
    Write-Output (Read-AppLog).Trim()
    if ($KeepPng) { $pngs | ForEach-Object { Write-Output "Saved PNG kept at $_" } }
} catch {
    Write-Output (Read-AppLog)
    throw
} finally {
    try {
        try {
            if ($process) {
                while ($appProcess = Get-ApertureProcesses | Where-Object Path -EQ $binary | Select-Object -First 1) {
                    Stop-Aperture $appProcess $binary
                }
            }
        } finally {
            try {
                if ($runKey) {
                    try {
                        if ($runValueSaved) {
                            if ($null -ne $originalKind) { $runKey.SetValue('Aperture', $originalValue, $originalKind) }
                            else { $runKey.DeleteValue('Aperture', $false) }
                        }
                    } finally {
                        $runKey.Dispose()
                    }
                }
            } finally {
                if ($approvalKey) {
                    try {
                        if ($null -ne $approvalKind) { $approvalKey.SetValue('Aperture', $approvalValue, $approvalKind) }
                    } finally {
                        $approvalKey.Dispose()
                    }
                }
            }
            if ($folderRequested) {
                $window = Find-ScreenshotsWindow
                if ($window) { $window.Quit() }
            }
            if ($pngs.Count -gt 0 -and !$KeepPng) { Remove-Item -LiteralPath $pngs.ToArray() }
            Remove-Item -LiteralPath $stderrLog -ErrorAction SilentlyContinue
            Remove-Item -LiteralPath $prefsDir -Recurse -ErrorAction SilentlyContinue
        }
    } finally {
        $env:RUNE_PREFS_DIR = $previousPrefsDir
        foreach ($app in $previousApps) {
            if ($app.Process.HasExited) {
                Start-Process -FilePath $app.Path -WindowStyle Hidden
                Write-Output "Stopped and restarted $($app.Path)"
            }
        }
    }
}
