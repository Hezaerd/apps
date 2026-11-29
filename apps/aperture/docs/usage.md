# Using Aperture

## Capture

Press `Print Screen` or `Ctrl+Shift+S`, or click the tray icon. Point at a window to preview it, then click or press `Space` to select it. Click the bare desktop to select the whole display, or drag to select a custom region. Press `Enter` to copy the screenshot. Choose **GIF** or **Video** first to record, or **Text** to copy the text.

The table lists the picker defaults. Change the bindings in **Settings > Shortcuts**. The arrow keys for moving and resizing are fixed.

| Default keys | Action |
| --- | --- |
| `S`, `G`, `V`, `T` | Switch to Screenshot, GIF, Video, or Text |
| `Tab`, `Shift+Tab` | Cycle modes forward or backward |
| `Space` | Select the hovered window or display |
| `Enter` | Copy the screenshot, start recording, or copy text in the selected mode |
| `Ctrl+C` | Copy the screenshot or text in the selected mode |
| `Ctrl+S` | Save the screenshot as a PNG |
| `P`, `L`, `A`, `B`, `X` | Select Pen, Line, Arrow, Box, or Redact. Press again to move or resize. |
| `1` to `5` | Pick red, yellow, green, blue, or white |
| `Ctrl+Z`, `Ctrl+Shift+Z` or `Ctrl+Y` | Undo or redo an annotation |
| Arrow keys, `Shift` + arrow keys | Move or resize the selection by one pixel |
| `Esc` | Drop the active tool or close the picker |

Drag to draw with Pen, Line, Arrow, or Box, or pixelate an area with Redact. Click the color swatch to cycle drawing colors. Copied and saved screenshots include your marks.

Select a region, switch to **Text**, and press `Enter` or `Ctrl+C`. Aperture shows **Reading text** while it reads the region. It copies the result as plain text and shows how many lines it copied.

Text mode uses the machine learning runtime built into Windows 11 version 24H2 and later. On older versions of Windows, the portable build shows **Text copy failed**.

Click **Stop**, press either capture hotkey, or click the tray icon to finish recording. Aperture also stops at the time limit in **Settings**. Click **Discard** to delete the recording.

## Find your captures

Aperture saves PNGs, GIFs, and MP4s in the `Aperture` subfolder of your Windows Pictures folder. It copies completed recordings to the clipboard as files. Click the **Saved** or recording **Copied** notice to select the file in Explorer.

Right-click the tray icon and choose **Open screenshots folder** to find your saved captures.

## Start, stop, and remove Aperture

In **Settings > General**, turn on **Start with Windows** to open Aperture in the tray when you sign in. If Windows controls startup for the Store build, the switch opens **Windows Settings > Apps > Startup**. Choose **Quit** from the tray menu to exit Aperture. Aperture allows one instance per Windows session.

Run `aperture.exe --quit` to close the Store build. For the portable build, pass `--quit` to the exe you downloaded.

If you installed Aperture with the old installer, uninstall it before switching to the Store build. To remove Aperture, uninstall it from **Settings > Apps**.

## Change shortcuts and tools

Open **Shortcuts** in Settings. The **Capture** row sets the two keys that work anywhere, `Print Screen` and `Ctrl+Shift+S` by default. Each row has a primary and secondary binding. Click a box and press the new keys. Press `Escape` or click away to cancel. Press `Backspace` to clear the binding. The reset button restores both defaults.

A capture hotkey needs `Ctrl`, `Alt`, or the Windows key, unless it is `Print Screen` or a function key. Capture hotkeys, picker shortcuts, and the fixed arrow keys each need a unique chord. Disabled tools keep their shortcuts reserved.

If another app owns a hotkey, Aperture can't use it, and **Settings** shows why under that hotkey's box. To let Aperture use `Print Screen`, turn off **Use the Print screen key to open screen capture** in Windows **Settings > Accessibility > Keyboard**, then record `Print Screen` again in the **Capture** row.

In **Settings > Tools**, turn off GIF, Video, Text, or individual annotation tools. The picker uses those choices the next time you start a capture. Screenshot mode is always on.

## Change recording settings

Right-click the tray icon and choose **Settings**. Under **Recording**, set the frame rate and time limit for each format.

- **GIF** supports 10, 15, or 30 fps and a limit of 30 seconds, 1 minute, or 5 minutes. The defaults are 15 fps and 1 minute.
- **Video** supports 30 or 60 fps and a limit of 5, 15, or 60 minutes. The defaults are 30 fps and 15 minutes.

**Show the cursor** is on by default for each format. Set it separately for GIF and Video. Changes apply the next time you start recording.

## Files and logs

| File | Store build (clean install) | Portable build |
| --- | --- | --- |
| Preferences | `%LOCALAPPDATA%\Packages\Hezaerd.ApertureScreenshot_s4cv0v618cbgy\LocalCache\Roaming\Aperture\prefs.json` | `%APPDATA%\Aperture\prefs.json` |
| Log | `%LOCALAPPDATA%\Packages\Hezaerd.ApertureScreenshot_s4cv0v618cbgy\LocalCache\Local\Aperture\aperture.log` | `%LOCALAPPDATA%\Aperture\aperture.log` |

Windows can reuse existing files from the portable paths when you switch to the Store build.

If capture, copy, save, or recording fails, Aperture shows a short notice. Press a capture hotkey to dismiss a notice and start another capture. Open the log for details. At startup, Aperture moves logs larger than 1 MiB to `aperture.old.log`, replacing the previous backup.
