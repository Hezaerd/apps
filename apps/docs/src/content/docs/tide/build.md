---
title: Build
description: Build Tide from source.
---

Tide needs Windows 10 or 11 and a stable Rust toolchain. From the root of the repository:

```sh
cargo build --release -p tide
```

The executable is `target/release/tide.exe` at the root of the
[apps](https://github.com/Hezaerd/apps) repository.
