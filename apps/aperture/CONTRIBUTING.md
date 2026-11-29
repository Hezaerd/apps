# Contributing to Aperture

Thanks for helping out. This guide covers how to report problems, suggest changes, and send code.

Everyone taking part must follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Report a bug

Search the [open issues](https://github.com/Hezaerd/apps/issues?q=is%3Aissue+label%3Aaperture) first. If nobody has reported it, open a new issue with:

- Your Aperture version and whether you use the Store or the portable build.
- Your Windows version and your display setup, such as monitor count, scaling, and HDR.
- The steps to reproduce the bug, what you expected, and what happened.
- The relevant lines from `aperture.log`. The [usage guide](docs/usage.md#files-and-logs) shows where to find it.

Check the log for anything private before you paste it.

## Suggest a feature

Open an issue that describes the problem you want to solve, not only the solution. For a large change, wait for a reply on the issue before you start coding. That way you won't build something that can't be merged.

## Send a pull request

1. Fork the repository and create a branch from `master`.
2. Make your change. Keep each pull request focused on one thing.
3. Run the checks below. CI runs the same ones.
4. Open a pull request that explains what changed and why. Link the issue it fixes.

Write commit messages in the [Conventional Commits](https://www.conventionalcommits.org/) style, such as `fix(picker): keep the toolbar on screen`.

If your change affects how Aperture looks or behaves, add a screenshot or a short recording to the pull request. Aperture can make both.

By contributing, you agree that your work is released under the [MIT License](LICENSE).

## Build Aperture

Aperture builds on Windows only. You need the MSVC Rust toolchain. `rust-toolchain.toml` at the root of the repository pins the version, and `rustup` installs it on the first build. The text recognition models are not in the repository. `scripts/fetch-models.ps1` downloads them into `models/` and checks their hashes. The build fails without them. Run the commands in this guide from `apps/aperture`.

```powershell
.\scripts\fetch-models.ps1
cargo build --release -p aperture
```

The release binary is `target/release/aperture.exe` at the root of the repository.

## Run the checks

```powershell
cargo fmt --check -p aperture
cargo clippy -p aperture --all-targets -- -D warnings
cargo test -p aperture
```

### Check it on the desktop

`scripts/verify-windows.ps1` drives the release binary with real keyboard and mouse input. It checks screenshot pixels, annotation shortcuts, text copying, recording files, UI Automation, settings, and display changes. It prints hotkey latency and the private working set. Put `ffprobe` on PATH for the H.264 check.

```powershell
powershell.exe -STA -File scripts/verify-windows.ps1
```

The script moves your mouse and replaces your clipboard while it runs.

### Render the picker without a display

A build with the `tooling` feature renders the picker scenes to PNG files:

```powershell
cargo build --release -p aperture --features tooling
..\..\target\release\aperture.exe --scene selected --snap ..\..\target\selected.png
```

The scenes are `picking`, `selected`, `selected-bottom`, `annotated`, `recording`, `recorded`, `text`, `text-reading`, and `text-copied`. The `selected-bottom` scene shows the toolbar above the selection. The `annotated` scene shows all four marks with Pen active. The `recording` scene shows the border and controls, and `recorded` shows the **Copied** pill. The `text` scene shows the Text mode toolbar. The `text-reading` and `text-copied` scenes show the **Reading text** and **Copied 3 lines** pills.

## Build the MSIX package

Install the Windows SDK with the packaging tools and use the x64 MSVC Rust toolchain. Run these commands from `apps/aperture`.

```powershell
.\scripts\fetch-models.ps1
cargo build --release -p aperture
.\scripts\package-msix.ps1
```

The MSIX is `apps/aperture/dist/aperture-<version>-x64.msix`.

To test the package locally, enable Windows Developer Mode. Local registration requires the x64 `Microsoft.VCLibs.140.00.UWPDesktop` framework, version `14.0.27323.0` or later. The Store installs that dependency for Store users.

Run these commands in Windows PowerShell after building the exe.

```powershell
.\scripts\package-msix.ps1 -StageOnly
Add-AppxPackage -Register (Resolve-Path .\dist\msix-layout\AppxManifest.xml)
```

To regenerate the package logos with resvg, run `uv run scripts/generate-msix-logos.py`. The packaging script uses the checked-in PNGs.

## Release a version

This section is for maintainers.

Bump `version` in `apps/aperture/Cargo.toml`. Use a numeric `x.y.z` version with a nonzero major version. Run `cargo build --release` to update `Cargo.lock`, then commit both files (`Cargo.lock` is at the repository root). Replace `<version>` with the new version and push the tag.

```powershell
git tag aperture-v<version>
git push origin aperture-v<version>
```

GitHub Actions publishes the portable exe and an unsigned `aperture-<version>-x64.msix` to the release. The Microsoft Store signs the package.

The `store` job in `.github/workflows/aperture-release.yml` submits each tagged build to the Microsoft Store for certification. It runs when the repository variable `STORE_PUBLISH` is `true` and needs the secrets `PARTNER_CENTER_TENANT_ID`, `PARTNER_CENTER_SELLER_ID`, `PARTNER_CENTER_CLIENT_ID`, and `PARTNER_CENTER_CLIENT_SECRET`. They come from a Microsoft Entra application that has the Manager role in Partner Center.
