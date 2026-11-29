use windows_sys::Win32::Foundation::{HWND, LPARAM, RECT};
use windows_sys::Win32::Graphics::Dwm::{
    DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS, DwmGetWindowAttribute,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GWL_EXSTYLE, GetClassNameW, GetShellWindow, GetWindowLongW,
    GetWindowThreadProcessId, IsIconic, IsWindowVisible, WS_EX_APPWINDOW, WS_EX_TOOLWINDOW,
};

use crate::shot::{Point, Rect, Shot};

pub struct SnapTarget {
    pub rect_px: Rect,
}

pub fn target_at(targets: &[SnapTarget], display_rect: Rect, (x, y): Point) -> Rect {
    targets
        .iter()
        .map(|target| target.rect_px)
        .find(|rect| (rect.min.0..rect.max.0).contains(&x) && (rect.min.1..rect.max.1).contains(&y))
        .unwrap_or(display_rect)
}

struct WindowFacts {
    visible: bool,
    minimized: bool,
    cloaked: bool,
    ex_style: u32,
    own_process: bool,
}

impl WindowFacts {
    fn eligible(&self) -> bool {
        self.visible
            && !self.minimized
            && !self.cloaked
            && !self.own_process
            && (self.ex_style & WS_EX_TOOLWINDOW == 0 || self.ex_style & WS_EX_APPWINDOW != 0)
    }
}

pub fn enumerate() -> Vec<RECT> {
    let mut windows = Vec::new();
    // EnumWindows calls back synchronously with the same state pointer for each window.
    unsafe { EnumWindows(Some(visit), &mut windows as *mut Vec<RECT> as LPARAM) };
    windows
}

unsafe extern "system" fn visit(window: HWND, data: LPARAM) -> i32 {
    if let Some(bounds) = visible_bounds(window) {
        unsafe { &mut *(data as *mut Vec<RECT>) }.push(bounds);
    }
    1
}

fn visible_bounds(window: HWND) -> Option<RECT> {
    let visible = unsafe { IsWindowVisible(window) } != 0;
    let mut pid = 0;
    unsafe { GetWindowThreadProcessId(window, &mut pid) };
    let mut cloak = 0u32;
    if visible && unsafe { dwm_attribute(window, DWMWA_CLOAKED as u32, &mut cloak) } < 0 {
        return None;
    }
    let facts = WindowFacts {
        visible,
        minimized: unsafe { IsIconic(window) } != 0,
        cloaked: cloak != 0,
        ex_style: unsafe { GetWindowLongW(window, GWL_EXSTYLE) } as u32,
        own_process: pid == std::process::id(),
    };
    if !facts.eligible() || window == unsafe { GetShellWindow() } {
        return None;
    }
    let mut class = [0u16; 32];
    let len = unsafe { GetClassNameW(window, class.as_mut_ptr(), class.len() as i32) } as usize;
    // Explorer can put its desktop behind the shell window in a separate wallpaper host.
    if class[..len].iter().copied().eq("WorkerW".encode_utf16()) {
        return None;
    }
    let mut bounds = RECT::default();
    (unsafe { dwm_attribute(window, DWMWA_EXTENDED_FRAME_BOUNDS as u32, &mut bounds) } >= 0
        && bounds.left < bounds.right
        && bounds.top < bounds.bottom)
        .then_some(bounds)
}

unsafe fn dwm_attribute<T>(window: HWND, attribute: u32, value: &mut T) -> i32 {
    unsafe {
        DwmGetWindowAttribute(
            window,
            attribute,
            (value as *mut T).cast(),
            size_of::<T>() as u32,
        )
    }
}

pub fn for_display(windows: &[RECT], shot: &Shot) -> Vec<SnapTarget> {
    let (left, top) = shot.origin_px;
    let (width, height) = shot.size_px;
    let local = |edge, origin, limit| (i64::from(edge) - i64::from(origin)).clamp(0, limit) as u32;
    windows
        .iter()
        .filter_map(|bounds| {
            let x = |edge| local(edge, left, i64::from(width));
            let y = |edge| local(edge, top, i64::from(height));
            let rect_px = Rect {
                min: (x(bounds.left), y(bounds.top)),
                max: (x(bounds.right), y(bounds.bottom)),
            };
            (rect_px.min.0 < rect_px.max.0 && rect_px.min.1 < rect_px.max.1)
                .then_some(SnapTarget { rect_px })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picks_the_front_window_or_falls_back_to_the_display() {
        let display = Rect::between((0, 0), (100, 100));
        let front = Rect::between((10, 10), (40, 40));
        let back = Rect::between((20, 20), (70, 70));
        let targets = [SnapTarget { rect_px: front }, SnapTarget { rect_px: back }];
        assert_eq!(target_at(&targets, display, (30, 30)), front);
        assert_eq!(target_at(&targets, display, (40, 30)), back);
        assert_eq!(target_at(&targets, display, (70, 30)), display);
    }

    #[test]
    fn picks_only_the_part_of_a_window_on_the_display() {
        let shot = Shot {
            display: 1,
            origin_px: (-100, 50),
            size_px: (100, 100),
            scale: 1.75,
        };
        let windows = [
            RECT {
                left: -20,
                top: -10,
                right: 50,
                bottom: 80,
            },
            RECT {
                left: 0,
                top: 50,
                right: 50,
                bottom: 150,
            },
        ];
        let display = Rect::between((0, 0), shot.size_px);
        let targets = for_display(&windows, &shot);
        assert_eq!(targets.len(), 1);
        assert_eq!(
            target_at(&targets, display, (80, 0)),
            Rect::between((80, 0), (100, 30))
        );
        assert_eq!(target_at(&targets, display, (79, 0)), display);
    }

    #[test]
    fn excludes_windows_that_cannot_be_picked() {
        let app = WindowFacts {
            visible: true,
            minimized: false,
            cloaked: false,
            ex_style: WS_EX_APPWINDOW | WS_EX_TOOLWINDOW,
            own_process: false,
        };
        assert!(app.eligible());
        for excluded in [
            WindowFacts {
                own_process: true,
                ..app
            },
            WindowFacts {
                cloaked: true,
                ..app
            },
            WindowFacts {
                minimized: true,
                ..app
            },
            WindowFacts {
                visible: false,
                ..app
            },
            WindowFacts {
                ex_style: WS_EX_TOOLWINDOW,
                ..app
            },
        ] {
            assert!(!excluded.eligible());
        }
    }
}
