#![windows_subsystem = "windows"]

mod annotate;
mod autostart;
mod display;
mod features;
mod hotkey;
mod io;
mod log;
mod ocr;
mod package;
mod picker;
mod record;
mod settings;
mod shot;
mod snap;

use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::process::Command;
use std::ptr::null;

use picker::{Picker, State, Surface};
use rune::{
    App, AppSpec, DisplayTarget, KeyPolicy, NativeDisplayId, OverlayInput, OverlayLevel,
    OverlayOptions, OverlayPlacement, OverlaySpec, RunOptions, Tray, TrayEvent, TrayIcon, TrayItem,
    TraySpec, WindowSpec,
};
use windows_sys::Win32::Foundation::{
    ERROR_ALREADY_EXISTS, ERROR_FILE_NOT_FOUND, ERROR_INVALID_PARAMETER, GetLastError,
    WAIT_ABANDONED, WAIT_OBJECT_0, WAIT_TIMEOUT,
};
use windows_sys::Win32::System::Threading::{
    CreateEventW, CreateMutexW, EVENT_MODIFY_STATE, INFINITE, OpenEventW, OpenMutexW, OpenProcess,
    PROCESS_SYNCHRONIZE, SYNCHRONIZATION_SYNCHRONIZE, SetEvent, WaitForSingleObject,
};
use windows_sys::core::{PCWSTR, w};

const INSTANCE_MUTEX: PCWSTR = w!("Local\\Hezaerd.Aperture");
const QUIT_EVENT: PCWSTR = w!("Local\\Hezaerd.Aperture.Quit");
const PREFS: &str = "Aperture";

#[derive(Debug, PartialEq, Eq)]
enum Launch {
    Normal,
    Quit,
    Handoff { pid: u32, capture: bool },
}

impl Launch {
    fn parse(mut args: impl Iterator<Item = impl AsRef<str>>) -> Result<Self, &'static str> {
        match args.next().as_ref().map(AsRef::as_ref) {
            Some("--quit") => {
                if args.next().is_none() {
                    Ok(Self::Quit)
                } else {
                    Err("usage: aperture.exe --quit")
                }
            }
            Some("--handoff") => {
                let pid = args
                    .next()
                    .and_then(|arg| arg.as_ref().parse::<u32>().ok())
                    .filter(|&pid| pid != 0)
                    .ok_or("usage: aperture.exe --handoff <pid> [--capture]")?;
                let capture = match args.next().as_ref().map(AsRef::as_ref) {
                    None => false,
                    Some("--capture") if args.next().is_none() => true,
                    _ => return Err("usage: aperture.exe --handoff <pid> [--capture]"),
                };
                Ok(Self::Handoff { pid, capture })
            }
            Some("--capture") => Err("--capture requires --handoff <pid>"),
            _ => Ok(Self::Normal),
        }
    }
}

#[derive(Clone, Copy)]
enum TrayAction {
    Capture,
    OpenFolder,
    Settings,
    Quit,
}

const TRAY_MENU: &[(&str, &str, Option<TrayAction>)] = &[
    ("capture", "Capture", Some(TrayAction::Capture)),
    (
        "open-folder",
        "Open screenshots folder",
        Some(TrayAction::OpenFolder),
    ),
    ("settings", "Settings", Some(TrayAction::Settings)),
    ("", "", None),
    ("quit", "Quit", Some(TrayAction::Quit)),
];

fn tray_menu(recording: bool) -> Vec<TrayItem> {
    TRAY_MENU
        .iter()
        .map(|&(id, label, action)| match action {
            Some(TrayAction::Capture) if recording => TrayItem::action(id, "Stop recording"),
            Some(_) => TrayItem::action(id, label),
            None => TrayItem::Separator,
        })
        .collect()
}

fn tray_action(event: TrayEvent) -> Option<TrayAction> {
    match event {
        TrayEvent::Activate { .. } => Some(TrayAction::Capture),
        TrayEvent::Menu(id) => TRAY_MENU
            .iter()
            .find_map(|&(item, _, action)| (item == id).then_some(action).flatten()),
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

fn wait_for_handoff(pid: u32) -> std::io::Result<()> {
    let process = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, pid) };
    if process.is_null() {
        return match unsafe { GetLastError() } {
            ERROR_INVALID_PARAMETER => Ok(()),
            status => Err(std::io::Error::from_raw_os_error(status as i32)),
        };
    }
    let process = unsafe { OwnedHandle::from_raw_handle(process) };
    match unsafe { WaitForSingleObject(process.as_raw_handle(), 10_000) } {
        WAIT_OBJECT_0 => Ok(()),
        WAIT_TIMEOUT => Err(std::io::Error::new(
            std::io::ErrorKind::TimedOut,
            format!("Aperture process {pid} did not exit within 10 seconds"),
        )),
        _ => Err(std::io::Error::last_os_error()),
    }
}

fn spawn_handoff(capture: bool) -> std::io::Result<()> {
    let mut command = Command::new(std::env::current_exe()?);
    command.arg("--handoff").arg(std::process::id().to_string());
    if capture {
        command.arg("--capture");
    }
    command.spawn()?;
    Ok(())
}

/// The executable's icon resource that build.rs embeds.
const ICON_RESOURCE: u16 = 1;

fn tray_icon() -> TrayIcon {
    let pixels: &[u8; 32 * 32 * 4] = include_bytes!("../assets/brand/aperture-32.rgba");
    TrayIcon::rgba(32, 32, pixels.to_vec())
}

fn main() {
    let launch = match Launch::parse(std::env::args().skip(1)) {
        Ok(launch) => launch,
        Err(error) => {
            crate::log::log!("Aperture: {error}");
            std::process::exit(1);
        }
    };
    let capture = match launch {
        Launch::Normal => false,
        Launch::Quit => {
            if let Err(error) = request_quit() {
                crate::log::log!("Aperture could not quit: {error}");
                std::process::exit(1);
            }
            return;
        }
        Launch::Handoff { pid, capture } => {
            if let Err(error) = wait_for_handoff(pid) {
                crate::log::log!("Aperture could not take over from {pid}: {error}");
                std::process::exit(1);
            }
            capture
        }
    };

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
    let packaged = package::has_identity().inspect_err(|error| {
        crate::log::log!("Aperture could not check its package identity: {error}");
    });
    if instance.is_some() && matches!(packaged, Ok(true)) {
        package::request_borderless_access();
    }
    if let Launch::Handoff { pid, .. } = launch {
        crate::log::log!("Aperture took over from {pid}");
    }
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
    rune::set_app_icon_resource(ICON_RESOURCE);
    rune::run_windows_with(RunOptions { accessory: true }, move |displays| {
        if displays.iter().all(|display| display.id.is_none()) {
            let spec = AppSpec {
                scenes: &[
                    ("picking", |s| picker::sample(s, None)),
                    ("annotated", picker::sample_annotated),
                    ("selected", |s| {
                        picker::sample(s, Some(shot::Rect::between((128, 107), (476, 296))))
                    }),
                    #[cfg(feature = "tooling")]
                    ("selected-reduced", picker::sample_reduced),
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
                    #[cfg(feature = "tooling")]
                    ("text", picker::sample_text),
                    #[cfg(feature = "tooling")]
                    ("text-reading", picker::sample_text_reading),
                    #[cfg(feature = "tooling")]
                    ("text-copied", picker::sample_text_copied),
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
        state.borrow_mut().settings_window = Some(settings_window.clone());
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
                origin_px: monitor.position,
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
        let positions = state
            .borrow()
            .surfaces
            .iter()
            .map(|surface| surface.origin_px)
            .collect();
        display::watch(handle.clone(), positions);

        app = app.init(move || state);
        handle.update(move |state, tx| {
            let toggle = packaged.ok().and_then(|packaged| {
                let app = startup.clone();
                let settings = settings_window.clone();
                autostart::watch(packaged, move |value| {
                    let settings = settings.clone();
                    app.update(move |state, _| {
                        let mut desktop = state.borrow_mut();
                        desktop.startup = value;
                        settings.update(|_, _| {});
                    });
                })
                .inspect_err(|error| {
                    crate::log::log!(
                        "Aperture could not start the Start with Windows worker: {error}"
                    );
                })
                .ok()
            });
            let tooltip = {
                let mut desktop = state.borrow_mut();
                desktop.toggle_startup = toggle;
                desktop.bind_saved_hotkeys();
                desktop.tooltip()
            };
            let spec = TraySpec::new("app.aperture", "Aperture", tray_icon())
                .tooltip(tooltip)
                .menu(tray_menu(false));
            match Tray::new(spec, move |event| match tray_action(event) {
                Some(TrayAction::Capture) => startup.update(hotkey::capture),
                Some(TrayAction::OpenFolder) => {
                    startup.update(|_, tx| io::open_screenshots_folder(tx))
                }
                Some(TrayAction::Settings) => {
                    settings_window.update(settings::Settings::open);
                    settings_window.open();
                }
                Some(TrayAction::Quit) => startup.quit(),
                None => {}
            }) {
                Ok(active) => {
                    state.borrow_mut().tray = Some(active);
                    crate::log::log!("Aperture tray ready");
                }
                Err(error) => crate::log::log!("Aperture tray failed: {error}"),
            }
            if capture {
                hotkey::capture(state, tx);
            }
        });
        vec![WindowSpec::from_app("aperture", app).boxed()]
    });
}

#[cfg(test)]
mod tests {
    use super::{Launch, TrayEvent, TrayItem, tray_action, tray_menu};

    #[test]
    fn tray_menu_offers_capture_or_stop_and_leaves_startup_in_settings() {
        for (recording, label) in [(false, "Capture"), (true, "Stop recording")] {
            assert_eq!(
                tray_menu(recording),
                [
                    TrayItem::action("capture", label),
                    TrayItem::action("open-folder", "Open screenshots folder"),
                    TrayItem::action("settings", "Settings"),
                    TrayItem::Separator,
                    TrayItem::action("quit", "Quit"),
                ]
            );
        }
        assert!(tray_action(TrayEvent::Menu("autostart".into())).is_none());
    }

    #[test]
    fn parses_launch_and_leaves_rune_flags_for_rune() {
        for (args, expected) in [
            (&[][..], Launch::Normal),
            (
                &["--scene", "picking", "--snap", "shot.png"],
                Launch::Normal,
            ),
            (&["--quit"], Launch::Quit),
            (
                &["--handoff", "123"],
                Launch::Handoff {
                    pid: 123,
                    capture: false,
                },
            ),
            (
                &["--handoff", "123", "--capture"],
                Launch::Handoff {
                    pid: 123,
                    capture: true,
                },
            ),
        ] {
            assert_eq!(Launch::parse(args.iter()), Ok(expected), "{args:?}");
        }
    }

    #[test]
    fn rejects_invalid_handoffs_and_quit_arguments() {
        for args in [
            &["--handoff"][..],
            &["--handoff", "0"],
            &["--handoff", "-1"],
            &["--handoff", "4294967296"],
            &["--handoff", "abc"],
            &["--handoff", "123", "--quit"],
            &["--handoff", "123", "--capture", "--capture"],
            &["--capture"],
            &["--quit", "--capture"],
        ] {
            assert!(Launch::parse(args.iter()).is_err(), "{args:?}");
        }
    }
}
