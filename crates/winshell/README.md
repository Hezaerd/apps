# winshell

`winshell` is a Windows-only Rust crate for start-at-sign-in settings and taskbar icon selection. It reads the taskbar theme and DPI and respects changes to startup settings made in Task Manager. It depends on no UI toolkit.

Apps in this repository depend on it through the workspace:

```toml
winshell = { workspace = true }
```

From outside the repository:

```toml
winshell = { git = "https://github.com/Hezaerd/apps", rev = "<commit>" }
```

## Autostart

Use a stable name for the Run entry. Read the current setting with `enabled()` and call `set()` when the user changes it.

```rust
use winshell::Autostart;

const AUTOSTART: Autostart = Autostart::new("Example Tray").args("--autostart");

let checked = AUTOSTART.enabled();

fn update_autostart(checked: bool) -> std::io::Result<()> {
    AUTOSTART.set(checked)
}
```

## Mark

Provide black and white artwork at each available pixel size.

```rust
use winshell::Mark;

fn mark_16(black_png: &'static [u8], white_png: &'static [u8]) -> Mark {
    Mark {
        px: 16,
        black: black_png,
        white: white_png,
    }
}
```

## Taskbar

Pass at least one mark, sorted by ascending pixel size. Decode the returned bytes with your app's image loader.

```rust
use winshell::{Mark, Taskbar};

fn taskbar_icon(marks: &[Mark]) -> (u32, &'static [u8]) {
    Taskbar::current().mark(marks)
}
```
