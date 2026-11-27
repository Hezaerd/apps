# <img src="assets/brand/aperture-logo.png" width="280" alt="Aperture">

Aperture is a screenshot tool for Windows, written in Rust on the [Rune](https://github.com/anomalyco/rune) UI framework. It stays in the system tray. When you press the hotkey, every display freezes, you drag a region, and Aperture copies or saves that region.

## Use it

1. Run `aperture.exe`. An Aperture icon appears in the tray.
2. Click the tray icon, choose **Capture** from its right-click menu, or press `Print Screen` to freeze the screens. If another app owns `Print Screen`, Aperture tries `Ctrl+Shift+S`. Hover over the tray icon to see the active hotkey.
3. Drag a rectangle. The label above the rectangle shows its size in physical pixels.
4. To annotate the screenshot, choose **Pen**, **Line**, **Arrow**, or **Box** in the toolbar, then drag to draw. Click the color swatch to cycle through red, yellow, green, blue, and white. Click **Undo** or press `Ctrl+Z` to remove the last mark. Click the active tool again to return to moving and resizing the selection.
5. Choose an action from the toolbar beside the selection. Copied and saved screenshots include the marks inside the selection.
	- Click **Copy** or press `Enter` or `Ctrl+C` to copy the region to the clipboard.
	- Click **Save** or press `Ctrl+S` to save the region as a PNG file in `%USERPROFILE%\Pictures\aperture`.
	- Click **Close** or press `Escape` to close the picker without copying.

To make `Print Screen` the hotkey, turn off **Use the Print screen key to open screen capture** in **Settings > Accessibility > Keyboard**, then restart Aperture.

Right-click the tray icon and choose **Open screenshots folder** to find your saved PNGs. Select **Start with Windows** to have Aperture launch when you sign in, or select it again to turn it off. Choose **Quit** to exit Aperture. Aperture allows one instance per Windows session.

## Build it

You need the MSVC Rust toolchain. `rust-toolchain.toml` pins the version.

```powershell
cargo build --release
cargo test
```

The release binary is `target/release/aperture.exe`.

## Check it on the desktop

`scripts/verify-windows.ps1` runs the release binary and sends real keyboard and mouse input. Then it checks that the clipboard image and the saved PNG match the dragged rectangle. It also prints the hotkey latency and the private working set of the process.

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

The scenes are `picking`, `selected`, `selected-bottom`, and `annotated`. The `selected-bottom` scene shows the toolbar above the selection. The `annotated` scene shows all four marks with Pen active.
