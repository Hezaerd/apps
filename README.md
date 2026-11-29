# apps

Small, fast tools for Windows, written in Rust with [Rune](https://github.com/anomalyco/rune).

| App | What it does | Get it |
| --- | --- | --- |
| [Aperture](apps/aperture) | Screenshots, annotations, GIF and MP4 recording, and text copying from the screen | [Microsoft Store](https://apps.microsoft.com/detail/9PGSC4JFQMQS) · [Releases](https://github.com/Hezaerd/apps/releases?q=aperture&expanded=true) |
| [Tide](apps/tide) | A tray volume mixer with one slider per app | [Releases](https://github.com/Hezaerd/apps/releases?q=tide&expanded=true) |

Shared crates:

- [`winshell`](crates/winshell): start with Windows, and taskbar theme and DPI, for tray apps.

## Layout

```
Cargo.toml            the workspace: Rune's rev, its [patch.crates-io] block, shared dependencies
rust-toolchain.toml   one toolchain for everything
apps/<name>/          one folder per app, with its own README, assets, installer and scripts
crates/<name>/        code shared between apps
```

Rune is pinned once, in the root `Cargo.toml`. When you bump it, change the `rune` and `rune-kit`
entries and every line of `[patch.crates-io]` together, then check every app.

## Build

Everything builds on Windows with the MSVC toolchain. `rust-toolchain.toml` pins the version.

```powershell
cargo build --release -p tide
```

Binaries land in `target/release/` at the root. Some apps need a setup step first, such as
Aperture's text recognition models; see each app's README or CONTRIBUTING guide.

## Releases

Each app is versioned on its own and released by pushing a tag named after it, such as
`aperture-v1.0.2` or `tide-v0.3.0`. The tag must match the version in that app's `Cargo.toml`.

## License

[MIT](LICENSE)
