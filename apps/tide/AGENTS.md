# Tide

Tide is a Windows tray volume mixer built with Rune. Clicking the tray icon opens a pop-up with master volume and one row per app that plays sound. It is open source under MIT, so keep README.md short and written for people who might use Tide.

## Layout

- `src/audio.rs` is the only module that calls WASAPI. It runs on its own COM thread, takes `Command`s over a channel, and publishes `Snapshot`s to the UI.
- `src/ui.rs` holds the pop-up state and view. `src/tray.rs` owns the tray icon and its menu. `src/theme.rs` holds the light and dark tokens. `src/icon.rs` extracts app icons and accent colours. `winshell` manages "Start with Windows" and selects the taskbar mark for `src/tray.rs`.
- `assets/` holds the tray marks and the app icon. Use `scripts/generate-wave.py` to regenerate the tray PNGs and app ICO.
- `installer/tide.iss` defines the per-user Windows installer.
- Tide lives in the `apps` monorepo. Rune is pinned to one git rev in the root `Cargo.toml`, together with the `[patch.crates-io]` block. Change all of them together, and check every app when you do.

## Rules

- Never call WASAPI from the UI thread. Listing sessions sometimes takes over 200 ms.
- While the pop-up is closed, the audio thread does no polling. While it is open, it refreshes the app list once a second and reads peaks about 30 times a second.
- One row per program. Group sessions by process image path, and apply volume and mute to every session in the group.
- Apps keep the order in which they were first seen. Don't sort rows by activity.
- Comments only for `// SAFETY:` notes and a non-obvious why.

## Verification

Run these before calling a change done:

```sh
cargo fmt --check -p tide
cargo clippy -p tide --all-targets -- -D warnings
cargo test -p tide
```

For a change to the audio thread, also run `cargo test -p tide -- --ignored`. It changes one app's volume on the real default output device and restores it.

For a change that affects the tray or the pop-up, build the release binary and run `scripts/verify-windows.ps1` with Tide closed. It uses the real mouse and keyboard, and pins the tray icon if Windows hid it in the overflow menu. It checks that the pop-up opens and closes, prints how long each open took, and saves a capture to `target/verify/popup.png` at the repository root. Look at the capture.

Write commits as Conventional Commits (`feat: …`, `fix: …`, `docs: …`, `chore: …`).

## Releasing

Bump `version` in `apps/tide/Cargo.toml` and run `cargo build -p tide` to update the root `Cargo.lock`.
Commit the version bump and push a tag `tide-vX.Y.Z` that matches the version.
The Tide Release workflow builds and publishes the installer and portable executable.
