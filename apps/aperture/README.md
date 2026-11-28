# <img src="assets/brand/aperture-logo.png" width="280" alt="Aperture">

Aperture is a screenshot tool for Windows, written in Rust on the [Rune](https://github.com/anomalyco/rune) UI framework. It stays in the system tray. When you press the hotkey, every display freezes, you drag a region, and Aperture can copy it, save it, or record it as a GIF or MP4.

Aperture follows display changes automatically.

## Install it

Install **Aperture Screenshot** from the Microsoft Store. The Store build requires Windows 11 version 24H2 or later and comes as an x64 package.

If you installed Aperture with the old installer, uninstall it before switching to the Store build. For portable use, download `aperture-<version>.exe` from the [Releases page](https://github.com/Hezaerd/aperture/releases).

To remove Aperture, uninstall it from **Settings > Apps**.

## Use it

Press `Print Screen` or `Ctrl+Shift+S`, or click the tray icon. Point at a window to preview it, then click or press `Space` to select it. Click the bare desktop to select the whole display, or drag to select a custom region. Press `Enter` to copy, or choose **GIF** or **Video** first to record.

The table lists the picker defaults. Change the bindings in **Settings > Shortcuts**. The arrow keys for moving and resizing are fixed.

| Default keys | Action |
| --- | --- |
| `S`, `G`, `V` | Switch to Screenshot, GIF, or Video |
| `Tab`, `Shift+Tab` | Cycle modes forward or backward |
| `Space` | Select the hovered window or display |
| `Enter` | Copy the screenshot or start recording in the selected format |
| `Ctrl+C`, `Ctrl+S` | Copy the screenshot or save it as a PNG |
| `P`, `L`, `A`, `B`, `X` | Select Pen, Line, Arrow, Box, or Redact. Press again to move or resize. |
| `1` to `5` | Pick red, yellow, green, blue, or white |
| `Ctrl+Z`, `Ctrl+Shift+Z` or `Ctrl+Y` | Undo or redo an annotation |
| Arrow keys, `Shift` + arrow keys | Move or resize the selection by one pixel |
| `Esc` | Drop the active tool or close the picker |

Drag to draw with Pen, Line, Arrow, or Box, or pixelate an area with Redact. Click the color swatch to cycle drawing colors. Copied and saved screenshots include your marks.

Click **Stop**, press either capture hotkey, or click the tray icon to finish recording. Aperture also stops at the time limit in **Settings**. Click **Discard** to delete the recording.

Aperture saves PNGs, GIFs, and MP4s in the `Aperture` subfolder of your Windows Pictures folder. It copies completed recordings to the clipboard as files. Click the **Saved** or recording **Copied** notice to select the file in Explorer.

If capture, copy, save, or recording fails, Aperture shows a short notice. Press a capture hotkey to dismiss a notice and start another capture. Open the log for details.

- Store build log on a clean install is at `%LOCALAPPDATA%\Packages\Hezaerd.ApertureScreenshot_s4cv0v618cbgy\LocalCache\Local\Aperture\aperture.log`.
- Portable build log is at `%LOCALAPPDATA%\Aperture\aperture.log`.

At startup, Aperture moves logs larger than 1 MiB to `aperture.old.log`, replacing the previous backup.

Right-click the tray icon and choose **Open screenshots folder** to find your saved captures. In **Settings > General**, turn on **Start with Windows** to open Aperture in the tray when you sign in. If Windows controls startup for the Store build, the switch opens **Windows Settings > Apps > Startup**. Choose **Quit** to exit Aperture. Aperture allows one instance per Windows session.

Run `aperture.exe --quit` to close the Store build. For the portable build, pass `--quit` to the exe you downloaded.

## Change shortcuts and tools

Open **Shortcuts** in Settings. The **Capture** row sets the two keys that work anywhere, `Print Screen` and `Ctrl+Shift+S` by default. Each row has a primary and secondary binding. Click a box and press the new keys. Press `Escape` or click away to cancel. Press `Backspace` to clear the binding. The reset button restores both defaults.

- Store build preferences on a clean install are at `%LOCALAPPDATA%\Packages\Hezaerd.ApertureScreenshot_s4cv0v618cbgy\LocalCache\Roaming\Aperture\prefs.json`.
- Portable build preferences are at `%APPDATA%\Aperture\prefs.json`.

Windows can reuse existing files from the portable paths when you switch to the Store build.

A capture hotkey needs `Ctrl`, `Alt`, or the Windows key, unless it is `Print Screen` or a function key. Capture hotkeys, picker shortcuts, and the fixed arrow keys each need a unique chord. Disabled tools keep their shortcuts reserved.

If another app owns a hotkey, Aperture can't use it, and **Settings** shows why under that hotkey's box. To let Aperture use `Print Screen`, turn off **Use the Print screen key to open screen capture** in Windows **Settings > Accessibility > Keyboard**, then record `Print Screen` again in the **Capture** row.

In **Settings > Tools**, turn off GIF, Video, or individual annotation tools. The picker uses those choices the next time you start a capture. Screenshot mode is always on.

## Change recording settings

Right-click the tray icon and choose **Settings**. Under **Recording**, set the frame rate and time limit for each format.

- **GIF** supports 10, 15, or 30 fps and a limit of 30 seconds, 1 minute, or 5 minutes. The defaults are 15 fps and 1 minute.
- **Video** supports 30 or 60 fps and a limit of 5, 15, or 60 minutes. The defaults are 30 fps and 15 minutes.

**Show the cursor** is on by default for each format. Set it separately for GIF and Video. Changes apply the next time you start recording.

## Build it

You need the MSVC Rust toolchain. `rust-toolchain.toml` pins the version.

```powershell
cargo build --release
cargo test
```

The release binary is `target/release/aperture.exe`.

## Release it

Bump `version` in `Cargo.toml`. Use a numeric `x.y.z` version with a nonzero major version. Run `cargo build --release` to update `Cargo.lock`, then commit both files. Replace `<version>` with the new version and push the tag.

```powershell
git tag v<version>
git push origin v<version>
```

GitHub Actions publishes the portable exe and an unsigned `aperture-<version>-x64.msix` to the release. The Microsoft Store signs the package.

The first Store submission is manual. Upload the MSIX to Partner Center for **Aperture Screenshot**. After that submission is published, the `store` job can submit each tagged build for certification. It runs when the repository variable `STORE_PUBLISH` is `true` and needs the secrets `PARTNER_CENTER_TENANT_ID`, `PARTNER_CENTER_SELLER_ID`, `PARTNER_CENTER_CLIENT_ID`, and `PARTNER_CENTER_CLIENT_SECRET`. They come from a Microsoft Entra application that has the Manager role in Partner Center.

To build the MSIX locally, install the Windows SDK with the packaging tools and use the x64 MSVC Rust toolchain. Run these commands from the repository root.

```powershell
cargo build --release
.\scripts\package-msix.ps1
```

The MSIX is `dist/aperture-<version>-x64.msix`.

To test the package locally, enable Windows Developer Mode. Local registration requires the x64 `Microsoft.VCLibs.140.00.UWPDesktop` framework, version `14.0.27323.0` or later. The Store installs that dependency for Store users.

Run these commands in Windows PowerShell after building the exe.

```powershell
.\scripts\package-msix.ps1 -StageOnly
Add-AppxPackage -Register (Resolve-Path .\dist\msix-layout\AppxManifest.xml)
```

To regenerate the package logos with resvg, run `uv run scripts/generate-msix-logos.py`. The packaging script uses the checked-in PNGs.

## Check it on the desktop

`scripts/verify-windows.ps1` drives the release binary with real keyboard and mouse input. It checks screenshot pixels, annotation shortcuts, recording files, UI Automation, settings, and display changes. It prints hotkey latency and the private working set. Put `ffprobe` on PATH for the H.264 check.

```powershell
powershell.exe -STA -File scripts/verify-windows.ps1
```

The script moves your mouse and replaces your clipboard while it runs.

## Render the picker without a display

A build with the `tooling` feature renders the picker scenes to PNG files:

```powershell
cargo build --release --features tooling
target/release/aperture.exe --scene selected --snap target/selected.png
```

The scenes are `picking`, `selected`, `selected-bottom`, `annotated`, `recording`, and `recorded`. The `selected-bottom` scene shows the toolbar above the selection. The `annotated` scene shows all four marks with Pen active. The `recording` scene shows the border and controls, and `recorded` shows the **Copied** pill.
