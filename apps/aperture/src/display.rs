use std::cell::Cell;
use std::io;
use std::ptr::{null, null_mut};

use rune::AppHandle;
use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::UI::HiDpi::{
    DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2, SetThreadDpiAwarenessContext,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DispatchMessageW, GetMessageW, KillTimer, MSG, RegisterClassW,
    SetTimer, WM_DISPLAYCHANGE, WM_DPICHANGED, WM_TIMER, WNDCLASSW, WS_POPUP,
};
use windows_sys::core::w;

use crate::picker::State;

thread_local! {
    static TIMER: Cell<usize> = const { Cell::new(0) };
}

pub fn watch(app: AppHandle<State>, positions: Vec<(i32, i32)>) {
    let worker = std::thread::Builder::new()
        .name("aperture-displays".into())
        .spawn(move || {
            if let Err(error) = message_loop(app, positions) {
                crate::log::log!("Aperture display watcher failed: {error}");
            }
        });
    if let Err(error) = worker {
        crate::log::log!("Aperture could not start the display watcher: {error}");
    }
}

fn message_loop(app: AppHandle<State>, positions: Vec<(i32, i32)>) -> io::Result<()> {
    let class = w!("ApertureDisplayWatcher");
    let instance = unsafe { GetModuleHandleW(null()) };
    if unsafe { SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) }.is_null()
        || unsafe {
            RegisterClassW(&WNDCLASSW {
                lpfnWndProc: Some(window_proc),
                hInstance: instance,
                lpszClassName: class,
                ..Default::default()
            })
        } == 0
    {
        return Err(io::Error::last_os_error());
    }

    // WM_DISPLAYCHANGE is a broadcast to top-level windows. WM_DPICHANGED is per window.
    for (x, y) in positions {
        if unsafe {
            CreateWindowExW(
                0,
                class,
                null(),
                WS_POPUP,
                x,
                y,
                1,
                1,
                null_mut(),
                null_mut(),
                instance,
                null(),
            )
        }
        .is_null()
        {
            return Err(io::Error::last_os_error());
        }
    }

    let mut message = MSG::default();
    loop {
        match unsafe { GetMessageW(&mut message, null_mut(), 0, 0) } {
            -1 => return Err(io::Error::last_os_error()),
            0 => return Ok(()),
            _ if message.message == WM_TIMER
                && message.hwnd.is_null()
                && message.wParam == TIMER.get() =>
            {
                unsafe { KillTimer(null_mut(), TIMER.replace(0)) };
                app.update(|state, _| state.borrow_mut().displays_changed());
            }
            _ => {
                unsafe { DispatchMessageW(&message) };
            }
        };
    }
}

unsafe extern "system" fn window_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    if matches!(msg, WM_DISPLAYCHANGE | WM_DPICHANGED) {
        let previous = TIMER.replace(0);
        if previous != 0 {
            unsafe { KillTimer(null_mut(), previous) };
        }
        let timer = unsafe { SetTimer(null_mut(), 0, 500, None) };
        TIMER.set(timer);
        if timer == 0 {
            crate::log::log!(
                "Aperture could not debounce a display change: {}",
                io::Error::last_os_error()
            );
        }
        return 0;
    }
    unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
}
