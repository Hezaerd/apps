use std::ptr;

use windows_registry::CURRENT_USER;
use windows_sys::{
    Win32::UI::{
        HiDpi::{GetDpiForSystem, GetDpiForWindow},
        WindowsAndMessaging::FindWindowW,
    },
    w,
};

pub struct Mark {
    pub px: u32,
    pub black: &'static [u8],
    pub white: &'static [u8],
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Taskbar {
    pub light: bool,
    pub icon_px: u32,
}

impl Taskbar {
    /// Reads the Windows taskbar theme and the pixel size of a 16 logical pixel icon.
    pub fn current() -> Self {
        // SAFETY: The class name is NUL-terminated and the optional window name
        // is null. The taskbar handle is used only to query its DPI.
        let dpi = unsafe {
            let taskbar = FindWindowW(w!("Shell_TrayWnd"), ptr::null());
            if taskbar.is_null() {
                GetDpiForSystem()
            } else {
                GetDpiForWindow(taskbar)
            }
        };
        let light = CURRENT_USER
            .open(r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize")
            .and_then(|key| key.get_u32("SystemUsesLightTheme"))
            .is_ok_and(|value| value != 0);
        Self {
            light,
            icon_px: (16 * dpi).div_ceil(96),
        }
    }

    /// Selects the smallest mark at least as wide as the icon, or the largest mark.
    /// The marks must be sorted by ascending pixel size.
    ///
    /// # Panics
    ///
    /// Panics if the slice is empty.
    pub fn mark(&self, marks: &[Mark]) -> (u32, &'static [u8]) {
        let mark = marks
            .iter()
            .find(|mark| mark.px >= self.icon_px)
            .or_else(|| marks.last())
            .expect("at least one taskbar mark");
        let bytes = if self.light { mark.black } else { mark.white };
        (mark.px, bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MARKS: &[Mark] = &[
        Mark {
            px: 16,
            black: b"black 16",
            white: b"white 16",
        },
        Mark {
            px: 24,
            black: b"black 24",
            white: b"white 24",
        },
        Mark {
            px: 32,
            black: b"black 32",
            white: b"white 32",
        },
    ];

    #[test]
    fn mark_selects_size_and_color() {
        for (icon_px, light, expected_px, expected_bytes) in [
            (12, true, 16, b"black 16"),
            (24, true, 24, b"black 24"),
            (25, true, 32, b"black 32"),
            (40, true, 32, b"black 32"),
            (24, false, 24, b"white 24"),
        ] {
            assert_eq!(
                Taskbar { light, icon_px }.mark(MARKS),
                (expected_px, expected_bytes.as_slice()),
            );
        }
    }

    #[test]
    #[should_panic]
    fn mark_panics_without_sizes() {
        Taskbar {
            light: false,
            icon_px: 16,
        }
        .mark(&[]);
    }
}
