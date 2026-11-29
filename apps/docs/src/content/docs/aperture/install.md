---
title: Install
description: From the Microsoft Store, or as a portable build.
---

Get **Aperture Screenshot** from the
[Microsoft Store](https://apps.microsoft.com/detail/9PGSC4JFQMQS). It requires Windows 11 version
24H2 or later on x64.

For a portable build, download `aperture-<version>.exe` from the
[Releases page](https://github.com/Hezaerd/apps/releases?q=aperture&expanded=true).

## Start, stop, and remove Aperture

In **Settings > General**, turn on **Start with Windows** to open Aperture in the tray when you sign
in. If Windows controls startup for the Store build, the switch opens
**Windows Settings > Apps > Startup**. Choose **Quit** from the tray menu to exit Aperture. Aperture
allows one instance per Windows session.

Run `aperture.exe --quit` to close the Store build. For the portable build, pass `--quit` to the exe
you downloaded.

If you installed Aperture with the old installer, uninstall it before switching to the Store build.
To remove Aperture, uninstall it from **Settings > Apps**.
