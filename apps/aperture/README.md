# <img src="assets/brand/aperture-logo.png" width="280" alt="Aperture">

Aperture is a screenshot tool for Windows, written in Rust on the [Rune](https://github.com/anomalyco/rune) UI framework. It stays in the system tray. When you press the hotkey, every display freezes, you drag a region, and Aperture can copy it, save it, or record it as a GIF.

Aperture follows display changes automatically.

## Install it

Download and run `aperture-<version>-setup.exe` from the [Releases page](https://github.com/Hezaerd/aperture/releases). Setup installs Aperture for your Windows account without an administrator prompt.

To remove Aperture, uninstall it from **Settings > Apps**.

## Use it

1. Run `aperture.exe`. An Aperture icon appears in the tray.
2. Click the tray icon, choose **Capture** from its right-click menu, or press `Print Screen` or `Ctrl+Shift+S` to freeze the screens. Hover over the tray icon to see the active hotkeys.
3. Drag a rectangle. The label above the rectangle shows its size in physical pixels.
4. To annotate the screenshot, choose **Pen**, **Line**, **Arrow**, or **Box** in the toolbar, then drag to draw. Click the color swatch to cycle through red, yellow, green, blue, and white. Click **Undo** or press `Ctrl+Z` to remove the last mark. Click the active tool again to return to moving and resizing the selection.
5. Choose an action from the toolbar beside the selection. Copied and saved screenshots include the marks inside the selection.
	- Click **Copy** or press `Enter` or `Ctrl+C` to copy the region to the clipboard. The **Copied** notice stays beside the selection for about a second and a half.
	- Click **Save** or press `Ctrl+S` to save the region as a PNG. The **Saved** notice appears when the file is ready and stays for three seconds. Click it to select the PNG in Explorer.
	- Click **Record** or press `R` to unfreeze the screens and start recording the region. The GIF skips any marks you drew.
	- Click **Close** or press `Escape` to close the picker without copying.

While you record, keep using your apps as usual. The pill beside the region shows the elapsed time and file size. Click **Stop**, press either capture hotkey, or click the tray icon to finish. Aperture also stops at the time limit you set in **Settings**. Click **Discard** to delete the recording.

Aperture saves the GIF in the screenshots folder and copies it to your clipboard as a file. Paste it into Explorer or a chat app that accepts files. Click the **Copied** pill to select the GIF in Explorer.

Aperture saves PNGs and GIFs in the `Aperture` subfolder of your Windows Pictures folder, wherever Windows stores it. File names use local time, such as `Aperture 2026-11-27 at 14.03.22.png`. If a name is taken, Aperture adds ` (2)`, ` (3)`, and so on.

If capture, copy, save, or recording fails, Aperture shows a short notice. Press a capture hotkey to dismiss a notice and start another capture. For details, open `%LOCALAPPDATA%\Aperture\aperture.log`. At startup, Aperture moves logs larger than 1 MiB to `aperture.old.log`, replacing the previous backup.

Right-click the tray icon and choose **Open screenshots folder** to find your saved PNGs and GIFs. Select **Start with Windows** to have Aperture launch when you sign in, or select it again to turn it off. Choose **Quit** to exit Aperture. Aperture allows one instance per Windows session.

Run `aperture.exe --quit` to close a running Aperture.

## Change the hotkeys

Right-click the tray icon and choose **Settings**. Aperture holds two hotkeys at once, `Print Screen` and `Ctrl+Shift+S` by default. To change one, click its box and press the new keys. Press `Escape` to cancel, or `Backspace` to remove the hotkey. The button beside each box puts its default back. Aperture saves your hotkeys in `%APPDATA%\Aperture\prefs.json`.

A hotkey needs `Ctrl`, `Alt`, or the Windows key, unless it is `Print Screen` or a function key. Aperture refuses `Ctrl+C`, `Ctrl+S`, and `Ctrl+Z` because it uses them while you select a region.

If another app owns a hotkey, Aperture can't use it, and **Settings** shows why under that hotkey's box. To let Aperture use `Print Screen`, turn off **Use the Print screen key to open screen capture** in Windows **Settings > Accessibility > Keyboard**, then click **Use Print Screen** in Aperture's **Settings**.

## Change recording settings

Right-click the tray icon and choose **Settings**. Under **Recording**, set the frame rate and time limit for each format.

- **GIF** supports 10, 15, or 30 fps and a limit of 30 seconds, 1 minute, or 5 minutes. The defaults are 15 fps and 1 minute.
- **Video** supports 30 or 60 fps and a limit of 5, 15, or 60 minutes. The defaults are 30 fps and 15 minutes.

**Show the cursor** applies to both formats and is on by default. Changes apply the next time you start recording.

## Build it

You need the MSVC Rust toolchain. `rust-toolchain.toml` pins the version.

```powershell
cargo build --release
cargo test
```

The release binary is `target/release/aperture.exe`.

## Release it

Bump `version` in `Cargo.toml`. Run `cargo build --release` to update `Cargo.lock`, then commit both files. Replace `<version>` with the new version and push the tag.

```powershell
git tag v<version>
git push origin v<version>
```

GitHub Actions publishes the installer and the portable exe to the release.

To build the installer locally, install Inno Setup 6 and add its folder to your PATH. Run `cargo build --release`, then run the compiler from the repository root.

```powershell
iscc installer\aperture.iss
```

The installer is `dist/aperture-<version>-setup.exe`.

## Check it on the desktop

`scripts/verify-windows.ps1` runs the release binary and sends real keyboard and mouse input. It checks that the copied image, saved PNG, and recorded GIF match the dragged rectangle. It checks the **Saved** and **Copied** notices through Windows UI Automation, the PNG name and folder, and the timestamped log file. It also checks that recording restores focus, keeps the overlay out of the GIF, copies the GIF as a file, and leaves no part file after **Discard** or after **Quit** during a recording. The script changes a hotkey and the GIF time limit through **Settings** and checks both in a temporary preferences folder. It prints the hotkey latency and the private working set of the process.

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
