#![windows_subsystem = "windows"]

mod annotate;
mod autostart;
mod hotkey;
mod io;
mod picker;
mod settings;
mod shot;

use std::os::windows::io::{FromRawHandle, OwnedHandle};
use std::ptr::null;

use picker::{Picker, State, Surface};
use rune::{
    App, AppSpec, DisplayTarget, KeyPolicy, NativeDisplayId, OverlayInput, OverlayLevel,
    OverlayOptions, OverlayPlacement, OverlaySpec, RunOptions, Tray, TrayEvent, TrayIcon, TrayItem,
    TraySpec, WindowSpec,
};
use windows_sys::Win32::Foundation::{ERROR_ALREADY_EXISTS, GetLastError};
use windows_sys::Win32::System::Threading::CreateMutexW;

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

fn tray_menu() -> Vec<TrayItem> {
    let autostart = autostart::enabled();
    TRAY_MENU
        .iter()
        .map(|&(id, label, kind)| match kind {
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
    let name: Vec<u16> = "Local\\Hezaerd.Aperture\0".encode_utf16().collect();
    let handle = unsafe { CreateMutexW(null(), 0, name.as_ptr()) };
    let status = unsafe { GetLastError() };
    if handle.is_null() {
        return Err(std::io::Error::from_raw_os_error(status as i32));
    }
    let handle = unsafe { OwnedHandle::from_raw_handle(handle) };
    Ok((status != ERROR_ALREADY_EXISTS).then_some(handle))
}

fn tray_icon() -> TrayIcon {
    let pixels: &[u8; 32 * 32 * 4] = include_bytes!("../assets/brand/aperture-32.rgba");
    TrayIcon::rgba(32, 32, pixels.to_vec())
}

fn main() {
    let _instance = if rune::is_headless() {
        None
    } else {
        match instance_mutex() {
            Ok(Some(handle)) => Some(handle),
            Ok(None) => {
                eprintln!("Aperture is already running in this session");
                return;
            }
            Err(error) => {
                eprintln!("Aperture could not check for another instance: {error}");
                return;
            }
        }
    };

    rune::run_windows_with(RunOptions { accessory: true }, |displays| {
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
        .allow_unmodified_shortcuts();
        let (settings_window, _) = app.window(settings::window(state.clone()));
        for monitor in displays {
            let (Some(id), Some(NativeDisplayId::Windows(native))) =
                (monitor.id.clone(), monitor.native_id())
            else {
                continue;
            };
            let display = native as u32;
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
                },
            );
            state
                .borrow_mut()
                .surfaces
                .push(Surface { display, overlay });
        }

        let handle = app.handle();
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
                .menu(tray_menu());
            match Tray::new(spec, move |event| match tray_action(event) {
                Some(TrayAction::Capture) => startup.update(hotkey::capture),
                Some(TrayAction::OpenFolder) => startup.update(|_, tx| {
                    let result = io::screenshots_dir()
                        .and_then(|dir| tx.open_path(dir).map_err(std::io::Error::other));
                    if let Err(error) = result {
                        eprintln!("Aperture could not open the screenshots folder: {error}");
                    }
                }),
                Some(TrayAction::Settings) => {
                    settings_window.update(settings::Settings::sync);
                    settings_window.open();
                }
                Some(TrayAction::ToggleAutostart) => startup.update(|state, _| {
                    if let Err(error) = autostart::set(!autostart::enabled()) {
                        eprintln!("Aperture could not change Start with Windows: {error}");
                    }
                    if let Some(tray) = &state.borrow().tray {
                        tray.set_menu(tray_menu());
                    }
                }),
                Some(TrayAction::Quit) => startup.quit(),
                None => {}
            }) {
                Ok(active) => {
                    state.borrow_mut().tray = Some(active);
                    eprintln!("Aperture tray ready");
                }
                Err(error) => eprintln!("Aperture tray failed: {error}"),
            }
        });
        vec![WindowSpec::from_app("aperture", app).boxed()]
    });
}
