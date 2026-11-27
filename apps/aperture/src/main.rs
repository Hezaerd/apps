#![windows_subsystem = "windows"]

mod annotate;
mod hotkey;
mod io;
mod log;
mod picker;
mod record;
mod settings;
mod shot;

use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::ptr::null;

use picker::{Picker, State, Surface};
use rune::{
    App, AppSpec, DisplayTarget, KeyPolicy, NativeDisplayId, OverlayInput, OverlayLevel,
    OverlayOptions, OverlayPlacement, OverlaySpec, RunOptions, Tray, TrayEvent, TrayIcon, TrayItem,
    TraySpec, WindowSpec,
};
use windows_sys::Win32::Foundation::{
    ERROR_ALREADY_EXISTS, ERROR_FILE_NOT_FOUND, GetLastError, WAIT_ABANDONED, WAIT_OBJECT_0,
    WAIT_TIMEOUT,
};
use windows_sys::Win32::System::Threading::{
    CreateEventW, CreateMutexW, EVENT_MODIFY_STATE, INFINITE, OpenEventW, OpenMutexW,
    SYNCHRONIZATION_SYNCHRONIZE, SetEvent, WaitForSingleObject,
};
use windows_sys::core::{PCWSTR, w};
use winshell::Autostart;

const AUTOSTART: Autostart = Autostart::new("Aperture");
const INSTANCE_MUTEX: PCWSTR = w!("Local\\Hezaerd.Aperture");
const QUIT_EVENT: PCWSTR = w!("Local\\Hezaerd.Aperture.Quit");
const PREFS: &str = "Aperture";

#[derive(Clone, Copy)]
enum TrayAction {
    Capture,
    OpenFolder,
    Settings,
    ToggleAutostart,
    Quit,
}

#[derive(Clone, Copy)]
enum TrayKind {
    Action(TrayAction),
    Check(TrayAction),
    Separator,
}

const TRAY_MENU: &[(&str, &str, TrayKind)] = &[
    ("capture", "Capture", TrayKind::Action(TrayAction::Capture)),
    (
        "open-folder",
        "Open screenshots folder",
        TrayKind::Action(TrayAction::OpenFolder),
    ),
    (
        "autostart",
        "Start with Windows",
        TrayKind::Check(TrayAction::ToggleAutostart),
    ),
    (
        "settings",
        "Settings",
        TrayKind::Action(TrayAction::Settings),
    ),
    ("", "", TrayKind::Separator),
    ("quit", "Quit", TrayKind::Action(TrayAction::Quit)),
];

fn tray_menu(recording: bool) -> Vec<TrayItem> {
    let autostart = AUTOSTART.enabled();
    TRAY_MENU
        .iter()
        .map(|&(id, label, kind)| match kind {
            TrayKind::Action(TrayAction::Capture) if recording => {
                TrayItem::action(id, "Stop recording")
            }
            TrayKind::Action(_) => TrayItem::action(id, label),
            TrayKind::Check(_) => TrayItem::check(id, label, autostart),
            TrayKind::Separator => TrayItem::Separator,
        })
        .collect()
}

fn tray_action(event: TrayEvent) -> Option<TrayAction> {
    match event {
        TrayEvent::Activate { .. } => Some(TrayAction::Capture),
        TrayEvent::Menu(id) => TRAY_MENU.iter().find_map(|&(item, _, kind)| match kind {
            TrayKind::Action(action) | TrayKind::Check(action) if item == id => Some(action),
            _ => None,
        }),
        _ => None,
    }
}

fn instance_mutex() -> std::io::Result<Option<OwnedHandle>> {
    let handle = unsafe { CreateMutexW(null(), 1, INSTANCE_MUTEX) };
    let status = unsafe { GetLastError() };
    if handle.is_null() {
        return Err(std::io::Error::from_raw_os_error(status as i32));
    }
    let handle = unsafe { OwnedHandle::from_raw_handle(handle) };
    Ok((status != ERROR_ALREADY_EXISTS).then_some(handle))
}

fn request_quit() -> std::io::Result<()> {
    let event = unsafe { OpenEventW(EVENT_MODIFY_STATE, 0, QUIT_EVENT) };
    if event.is_null() {
        return match unsafe { GetLastError() } {
            ERROR_FILE_NOT_FOUND => Ok(()),
            status => Err(std::io::Error::from_raw_os_error(status as i32)),
        };
    }
    let event = unsafe { OwnedHandle::from_raw_handle(event) };

    let instance = unsafe { OpenMutexW(SYNCHRONIZATION_SYNCHRONIZE, 0, INSTANCE_MUTEX) };
    if instance.is_null() {
        return match unsafe { GetLastError() } {
            ERROR_FILE_NOT_FOUND => Ok(()),
            status => Err(std::io::Error::from_raw_os_error(status as i32)),
        };
    }
    let instance = unsafe { OwnedHandle::from_raw_handle(instance) };

    if unsafe { SetEvent(event.as_raw_handle()) } == 0 {
        return Err(std::io::Error::last_os_error());
    }
    match unsafe { WaitForSingleObject(instance.as_raw_handle(), 10_000) } {
        WAIT_OBJECT_0 | WAIT_ABANDONED => Ok(()),
        WAIT_TIMEOUT => Err(std::io::Error::new(
            std::io::ErrorKind::TimedOut,
            "Aperture did not exit within 10 seconds",
        )),
        _ => Err(std::io::Error::last_os_error()),
    }
}

fn tray_icon() -> TrayIcon {
    let pixels: &[u8; 32 * 32 * 4] = include_bytes!("../assets/brand/aperture-32.rgba");
    TrayIcon::rgba(32, 32, pixels.to_vec())
}

fn main() {
    if std::env::args().nth(1).as_deref() == Some("--quit") {
        if let Err(error) = request_quit() {
            crate::log::log!("Aperture could not quit: {error}");
            std::process::exit(1);
        }
        return;
    }

    let instance = if rune::is_headless() {
        None
    } else {
        match instance_mutex() {
            Ok(Some(handle)) => Some(handle),
            Ok(None) => {
                crate::log::log!("Aperture is already running in this session");
                return;
            }
            Err(error) => {
                crate::log::log!("Aperture could not check for another instance: {error}");
                return;
            }
        }
    };

    let _logger = log::start();
    let quit_event = if instance.is_some() {
        let event = unsafe { CreateEventW(null(), 0, 0, QUIT_EVENT) };
        if event.is_null() {
            let error = std::io::Error::last_os_error();
            crate::log::log!("Aperture could not create its quit event: {error}");
            return;
        }
        Some(unsafe { OwnedHandle::from_raw_handle(event) })
    } else {
        None
    };
    rune::run_windows_with(RunOptions { accessory: true }, move |displays| {
        if displays.iter().all(|display| display.id.is_none()) {
            let spec = AppSpec {
                scenes: &[
                    ("picking", |s| picker::sample(s, None)),
                    ("annotated", picker::sample_annotated),
                    ("selected", |s| {
                        picker::sample(s, Some(shot::Rect::between((128, 107), (476, 296))))
                    }),
                    ("selected-bottom", |s| {
                        picker::sample(
                            s,
                            Some(shot::Rect::between((128, 107), (476, picker::SCENE_SIZE.1))),
                        )
                    }),
                    #[cfg(feature = "tooling")]
                    ("recording", picker::sample_recording),
                    #[cfg(feature = "tooling")]
                    ("recorded", picker::sample_recorded),
                ],
                ..AppSpec::new("Aperture", (640.0, 360.0), Picker::default, picker::view)
            };
            let mut app = App::new(spec);
            app.window(settings::window(State::default()));
            return vec![WindowSpec::from_app("aperture", app).boxed()];
        }

        let state = State::default();
        let mut app = App::new(AppSpec::new(
            "Aperture",
            (1.0, 1.0),
            State::default,
            picker::idle_view,
        ))
        .windowless()
        .allow_unmodified_shortcuts()
        .on_quit(|state, _| state.borrow_mut().discard_recording());
        let (settings_window, _) = app.window(settings::window(state.clone()));
        for monitor in displays {
            let (Some(id), Some(NativeDisplayId::Windows(native))) =
                (monitor.id.clone(), monitor.native_id())
            else {
                continue;
            };
            let display = native as u32;
            let recorder_display = id.clone();
            let scale = monitor.scale;
            let size = (
                (f64::from(monitor.size.0) / scale) as f32,
                (f64::from(monitor.size.1) / scale) as f32,
            );
            let overlay = app.overlay(
                OverlaySpec::new("Aperture Picker", size, picker::view)
                    .options(OverlayOptions {
                        display: DisplayTarget::Id(id),
                        placement: Some(OverlayPlacement::FullScreen),
                        level: OverlayLevel::AboveStatus,
                        input: OverlayInput::All,
                        exclude_from_capture: true,
                        keys: KeyPolicy::OnDemand,
                        prewarm: true,
                        ..Default::default()
                    })
                    .renderer(rune::RendererKind::Cpu)
                    .release_gpu_when_hidden()
                    .on_key(picker::key),
                Picker {
                    desktop: state.clone(),
                    display,
                    #[cfg(feature = "tooling")]
                    preview: None,
                },
            );
            let recorder = app.overlay(
                OverlaySpec::new("Aperture Recorder", size, picker::recorder_view)
                    .options(OverlayOptions {
                        display: DisplayTarget::Id(recorder_display),
                        placement: Some(OverlayPlacement::FullScreen),
                        level: OverlayLevel::AboveStatus,
                        input: OverlayInput::Regions,
                        exclude_from_capture: true,
                        ..Default::default()
                    })
                    .renderer(rune::RendererKind::Cpu)
                    .release_gpu_when_hidden()
                    .poll(picker::poll),
                Picker {
                    desktop: state.clone(),
                    display,
                    #[cfg(feature = "tooling")]
                    preview: None,
                },
            );
            state.borrow_mut().surfaces.push(Surface {
                display,
                size_px: monitor.size,
                scale,
                overlay,
                recorder,
            });
        }

        let handle = app.handle();
        if let Some(event) = quit_event {
            let app = handle.clone();
            std::thread::spawn(move || {
                if unsafe { WaitForSingleObject(event.as_raw_handle(), INFINITE) } == WAIT_OBJECT_0
                {
                    app.quit();
                } else {
                    let error = std::io::Error::last_os_error();
                    crate::log::log!("Aperture could not wait for a quit request: {error}");
                }
            });
        }
        state.borrow_mut().app = Some(handle.clone());
        let startup = handle.clone();

        app = app.init(move || state);
        handle.update(move |state, _| {
            let tooltip = {
                let mut desktop = state.borrow_mut();
                desktop.bind_saved_hotkeys();
                desktop.tooltip()
            };
            let spec = TraySpec::new("app.aperture", "Aperture", tray_icon())
                .tooltip(tooltip)
                .menu(tray_menu(false));
            match Tray::new(spec, move |event| match tray_action(event) {
                Some(TrayAction::Capture) => startup.update(hotkey::capture),
                Some(TrayAction::OpenFolder) => startup.update(|_, tx| {
                    let result = io::screenshots_dir()
                        .and_then(|dir| tx.open_path(dir).map_err(std::io::Error::other));
                    if let Err(error) = result {
                        crate::log::log!("Aperture could not open the screenshots folder: {error}");
                    }
                }),
                Some(TrayAction::Settings) => {
                    settings_window.update(settings::Settings::sync);
                    settings_window.open();
                }
                Some(TrayAction::ToggleAutostart) => startup.update(|state, _| {
                    if let Err(error) = AUTOSTART.set(!AUTOSTART.enabled()) {
                        crate::log::log!("Aperture could not change Start with Windows: {error}");
                    }
                    state.borrow().update_tray_menu();
                }),
                Some(TrayAction::Quit) => startup.quit(),
                None => {}
            }) {
                Ok(active) => {
                    state.borrow_mut().tray = Some(active);
                    crate::log::log!("Aperture tray ready");
                }
                Err(error) => crate::log::log!("Aperture tray failed: {error}"),
            }
        });
        vec![WindowSpec::from_app("aperture", app).boxed()]
    });
}
