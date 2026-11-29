---
title: Files and logs
description: Where Aperture keeps its preferences and its log.
---

| File        | Store build (clean install)                                                                               | Portable build                         |
| ----------- | --------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| Preferences | `%LOCALAPPDATA%\Packages\Hezaerd.ApertureScreenshot_s4cv0v618cbgy\LocalCache\Roaming\Aperture\prefs.json` | `%APPDATA%\Aperture\prefs.json`        |
| Log         | `%LOCALAPPDATA%\Packages\Hezaerd.ApertureScreenshot_s4cv0v618cbgy\LocalCache\Local\Aperture\aperture.log` | `%LOCALAPPDATA%\Aperture\aperture.log` |

Windows can reuse existing files from the portable paths when you switch to the Store build.

## When something fails

If capture, copy, save, or recording fails, Aperture shows a short notice. Press a capture hotkey to
dismiss a notice and start another capture. Open the log for details. At startup, Aperture moves
logs larger than 1 MiB to `aperture.old.log`, replacing the previous backup.
