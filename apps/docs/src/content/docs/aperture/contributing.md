---
title: Contributing
description: Report a bug, suggest a feature, or send a pull request.
---

Bug reports, ideas, and pull requests are welcome. Everyone taking part must follow the
[Code of Conduct](https://github.com/Hezaerd/apps/blob/master/apps/aperture/CODE_OF_CONDUCT.md).

## Report a bug

Search the
[open issues](https://github.com/Hezaerd/apps/issues?q=is%3Aissue+label%3Aaperture) first. If
nobody has reported it, open a new issue with:

- Your Aperture version and whether you use the Store or the portable build.
- Your Windows version and your display setup, such as monitor count, scaling, and HDR.
- The steps to reproduce the bug, what you expected, and what happened.
- The relevant lines from `aperture.log`. [Files and logs](/aperture/files-and-logs/) shows where to
  find it. Check the log for anything private before you paste it.

## Send a pull request

1. Fork the repository and create a branch from `master`.
2. Make your change. Keep each pull request focused on one thing.
3. Run the checks. CI runs the same ones.
4. Open a pull request that explains what changed and why. Link the issue it fixes.

Write commit messages in the [Conventional Commits](https://www.conventionalcommits.org/) style,
such as `fix(picker): keep the toolbar on screen`.

## Build Aperture

Aperture builds on Windows only, with the MSVC Rust toolchain. The text recognition models are not in
the repository: `scripts/fetch-models.ps1` downloads them into `models/` and checks their hashes, and
the build fails without them. Run these from `apps/aperture`:

```powershell
.\scripts\fetch-models.ps1
cargo fmt --check -p aperture
cargo clippy -p aperture --all-targets -- -D warnings
cargo test -p aperture
cargo build --release -p aperture
```

The full guide is
[CONTRIBUTING.md](https://github.com/Hezaerd/apps/blob/master/apps/aperture/CONTRIBUTING.md).
