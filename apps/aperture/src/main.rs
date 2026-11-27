#![windows_subsystem = "windows"]

mod io;
mod picker;
mod shot;

use picker::{Picker, State, Surface};
use rune::{
    App, AppSpec, DisplayTarget, KeyPolicy, NativeDisplayId, OverlayInput, OverlayLevel,
    OverlayOptions, OverlayPlacement, OverlaySpec, RunOptions, Tray, TrayEvent, TrayIcon, TrayItem,
    TraySpec, Tx, WindowSpec,
};

fn capture(state: &mut State, _: &mut Tx) {
    state.borrow_mut().begin();
}

fn tray_icon() -> TrayIcon {
    let mut pixels = Vec::with_capacity(32 * 32 * 4);
    for y in 0..32 {
        for x in 0..32 {
            let (x, y) = (x.min(31 - x), y.min(31 - y));
            let bracket = (5..=7).contains(&x) && (5..=12).contains(&y)
                || (5..=7).contains(&y) && (5..=12).contains(&x);
            let center = (14..=17).contains(&x) && y >= 14;
            pixels.extend_from_slice(if bracket || center {
                &[122, 231, 198, 255]
            } else {
                &[0; 4]
            });
        }
    }
    TrayIcon::rgba(32, 32, pixels)
}

fn main() {
    rune::run_windows_with(RunOptions { accessory: true }, |displays| {
        if displays.iter().all(|display| display.id.is_none()) {
            let spec = AppSpec {
                scenes: &[
                    ("picking", |s| picker::sample(s, None)),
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
                ..AppSpec::new("Glint", (640.0, 360.0), Picker::default, picker::view)
            };
            return vec![WindowSpec::from_app("glint", App::new(spec)).boxed()];
        }

        let state = State::default();
        let mut app = App::new(AppSpec::new(
            "Glint",
            (1.0, 1.0),
            State::default,
            picker::idle_view,
        ))
        .windowless()
        .allow_unmodified_shortcuts()
        .global_shortcut("printscreen", capture);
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
                OverlaySpec::new("Glint Picker", size, picker::view)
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
            let failures = startup.take_shortcut_errors();
            let shortcut = if failures.is_empty() {
                "Print Screen"
            } else {
                for error in failures {
                    eprintln!("Glint Print Screen registration failed: {error}");
                }
                match startup
                    .register_shortcut("ctrl+shift+s".parse().expect("valid shortcut"), capture)
                {
                    Ok(_) => "Ctrl+Shift+S",
                    Err(error) => {
                        eprintln!("Glint Ctrl+Shift+S registration failed: {error}");
                        "Unavailable"
                    }
                }
            };
            eprintln!("Glint hotkey: {shortcut}");
            let spec = TraySpec::new("app.glint", "Glint", tray_icon())
                .tooltip(format!("Glint | {shortcut}"))
                .menu(vec![TrayItem::action("quit", "Quit")]);
            match Tray::new(spec, move |event| {
                if matches!(event, TrayEvent::Menu(id) if id == "quit") {
                    startup.quit();
                }
            }) {
                Ok(active) => {
                    state.borrow_mut().tray = Some(active);
                    eprintln!("Glint tray ready");
                }
                Err(error) => eprintln!("Glint tray failed: {error}"),
            }
        });
        vec![WindowSpec::from_app("glint", app).boxed()]
    });
}
