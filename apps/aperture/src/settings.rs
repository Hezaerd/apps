use rune::prefs::{Prefs, PrefsError};
use rune::{
    App, AppSpec, CpuFirst, Cx, El, Mods, PhysicalKeyCode, Shortcut, ShortcutError, Tx,
    WindowOptions, WindowSpec, col, row, text,
};
use rune_kit::{
    Button, ButtonVariant, Kit, SegmentedControl, ShortcutRecorder, ShortcutRecorderState, Switch,
    shortcut_error_message,
};

use crate::PREFS;
use crate::hotkey::{self, Binding, SLOTS};
use crate::picker::State;
use crate::record::{CURSOR_KEY, FPS_CHOICES, FPS_KEY, LIMIT_CHOICES, LIMIT_KEY, Options};

const WIDTH: f32 = 460.0;
const HEIGHT: f32 = 400.0;
const PRINT_SCREEN_HELP: &str = "Windows uses Print Screen for its own capture tool. Turn off \
    Use the Print screen key to open screen capture in Settings > Accessibility > Keyboard.";
const NO_HOTKEY: &str = "No hotkey is set. Click the Aperture tray icon to capture.";

#[derive(Default)]
pub struct Settings {
    desktop: State,
    recorders: [ShortcutRecorderState; 2],
    notices: [Option<String>; 2],
    #[cfg(test)]
    prefs_path: std::path::PathBuf,
}

impl Settings {
    /// Shows the hotkeys Aperture holds now and drops any unfinished recording. A hotkey that
    /// couldn't be registered shows its chord with the reason.
    pub fn sync(&mut self, _: &mut Tx) {
        for slot in 0..SLOTS.len() {
            self.sync_slot(slot);
        }
    }

    fn sync_slot(&mut self, slot: usize) {
        let desktop = self.desktop.borrow();
        let (recorder, notice) = match desktop.binding(slot) {
            Binding::Off => (ShortcutRecorderState::new(None), None),
            Binding::Held(shortcut, _) => {
                (ShortcutRecorderState::new(Some(shortcut.clone())), None)
            }
            Binding::Refused(shortcut, error) => {
                let mut recorder = ShortcutRecorderState::new(Some(shortcut.clone()));
                recorder.mark_unregistered();
                (recorder, Some(message(error, Some(shortcut))))
            }
        };
        drop(desktop);
        self.recorders[slot] = recorder;
        self.notices[slot] = notice;
    }

    fn change(&mut self, slot: usize, next: Option<&Shortcut>) -> Result<(), ShortcutError> {
        let result = self.desktop.borrow_mut().rebind(slot, next);
        if result.is_ok() {
            self.notices[slot] = None;
        }
        result
    }

    fn use_default(&mut self, slot: usize) {
        let default = SLOTS[slot].default();
        let result = self.desktop.borrow_mut().rebind(slot, Some(&default));
        self.sync_slot(slot);
        if let Err(error) = result {
            self.notices[slot] = Some(message(&error, Some(&default)));
        }
    }

    fn prefs(&self) -> Prefs {
        #[cfg(not(test))]
        return Prefs::open(PREFS);
        #[cfg(test)]
        {
            assert!(self.prefs_path.is_absolute());
            Prefs::at(&self.prefs_path)
        }
    }

    fn save(&self, update: impl FnOnce(&mut Prefs) -> Result<(), PrefsError>) {
        if let Err(error) = update(&mut self.prefs()) {
            crate::log::log!("Aperture could not save the GIF setting: {error}");
        }
    }
}

pub fn window(desktop: State) -> WindowSpec<Settings> {
    let spec = AppSpec::new(
        "Aperture Settings",
        (WIDTH, HEIGHT),
        Settings::default,
        view,
    );
    let app = App::new(spec)
        .windowless()
        .cpu_first(CpuFirst::Only)
        .release_gpu_when_closed()
        .fit_content_height()
        .window_options(WindowOptions {
            resizable: false,
            min_size: Some((WIDTH, 0.0)),
            ..Default::default()
        })
        .init(move || Settings {
            desktop,
            ..Settings::default()
        });
    WindowSpec::from_app("settings", app)
}

fn message(error: &ShortcutError, chord: Option<&Shortcut>) -> String {
    match chord {
        Some(chord) if hotkey::reserved(chord) => format!(
            "Aperture uses {} while you select a region.",
            hotkey::label(chord)
        ),
        Some(chord)
            if *error == ShortcutError::Conflict
                && chord.physical_key() == PhysicalKeyCode::PrintScreen
                && chord.modifiers() == Mods::default() =>
        {
            PRINT_SCREEN_HELP.into()
        }
        _ => shortcut_error_message(error, chord),
    }
}

fn hotkey_row(settings: &Settings, slot: usize, k: &Kit) -> El {
    let desktop = settings.desktop.borrow();
    let other = desktop.binding(1 - slot).held().cloned();
    let default = SLOTS[slot].default();
    let is_default = desktop.binding(slot).held() == Some(&default);
    drop(desktop);

    let recorder = ShortcutRecorder::new(
        format!("hotkey-{slot}"),
        &settings.recorders[slot],
        move |s: &mut Settings| &mut s.recorders[slot],
    )
    .label(SLOTS[slot].name)
    .on_change(move |s: &mut Settings, next, _| s.change(slot, next))
    .error_message(move |error, chord| match chord {
        Some(chord) if other.as_ref() == Some(chord) => {
            format!(
                "{} is already Aperture's other hotkey.",
                hotkey::label(chord)
            )
        }
        _ => message(error, chord),
    })
    .width(240.0)
    .build(k);
    let reset = Button::new(format!("Use {}", hotkey::label(&default)))
        .variant(ButtonVariant::Outline)
        .disabled(is_default)
        .on_press(move |s: &mut Settings| s.use_default(slot))
        .build(k);

    let mut column = col().gap(4.0).w_full().child(
        row()
            .gap(8.0)
            .child(recorder)
            .child(row().h(32.0).center_y().child(reset)),
    );
    if let Some(notice) = &settings.notices[slot] {
        column = column.child(
            text(notice.clone())
                .key(format!("notice-{slot}"))
                .font(k.ty.caption())
                .color(k.c.danger.fg)
                .wrap()
                .w_full(),
        );
    }
    column
}

fn section_heading(k: &Kit, title: &'static str, caption: &'static str) -> El {
    col()
        .gap(4.0)
        .w_full()
        .child(text(title).font(k.ty.ui_medium).color(k.c.text_base))
        .child(
            text(caption)
                .font(k.ty.caption())
                .color(k.c.text_muted)
                .wrap()
                .w_full(),
        )
}

fn limit_label(seconds: u64) -> String {
    let minutes = seconds / 60;
    match minutes {
        0 => format!("{seconds} seconds"),
        1 => "1 minute".into(),
        _ => format!("{minutes} minutes"),
    }
}

fn gif_settings(settings: &Settings, k: &Kit) -> El {
    const FRAME_RATE: &str = "Frame rate";
    const STOP_AFTER: &str = "Stop after";
    const SHOW_CURSOR: &str = "Show the cursor";
    const CHOICES_WIDTH: f32 = 300.0;
    let options = Options::load(&settings.prefs());
    let field = |label, control| {
        row()
            .w_full()
            .center_y()
            .gap(8.0)
            .child(
                text(label)
                    .w(104.0)
                    .font(k.ty.ui)
                    .color(k.c.text_base)
                    .a11y_hidden(),
            )
            .child(control)
    };
    let fps = SegmentedControl::new(
        &FPS_CHOICES.map(|fps| format!("{fps} fps")),
        FPS_CHOICES.iter().position(|&fps| fps == options.fps),
    )
    .label(FRAME_RATE)
    .width(Some(CHOICES_WIDTH))
    .on_pick(|s: &mut Settings, i, _| s.save(|prefs| prefs.set(FPS_KEY, &FPS_CHOICES[i])))
    .build(k);
    let limit = SegmentedControl::new(
        &LIMIT_CHOICES.map(limit_label),
        LIMIT_CHOICES
            .iter()
            .position(|&seconds| seconds == options.limit.as_secs()),
    )
    .label(STOP_AFTER)
    .width(Some(CHOICES_WIDTH))
    .on_pick(|s: &mut Settings, i, _| s.save(|prefs| prefs.set(LIMIT_KEY, &LIMIT_CHOICES[i])))
    .build(k);
    let cursor = Switch::new(options.cursor)
        .label(SHOW_CURSOR)
        .hide_label()
        .on_toggle(|s: &mut Settings| {
            s.save(|prefs| {
                let cursor = !Options::load(prefs).cursor;
                prefs.set(CURSOR_KEY, &cursor)
            })
        })
        .build(k);
    col()
        .w_full()
        .pt(8.0)
        .gap(12.0)
        .child(section_heading(
            k,
            "GIF recording",
            "Changes apply to the next recording.",
        ))
        .child(field(FRAME_RATE, fps))
        .child(field(STOP_AFTER, limit))
        .child(field(SHOW_CURSOR, cursor))
}

pub fn view(settings: &Settings, cx: &mut Cx<Settings>) -> El {
    let k = Kit::neutral(cx.system_dark());
    let none_held = {
        let desktop = settings.desktop.borrow();
        (0..SLOTS.len()).all(|slot| desktop.binding(slot).held().is_none())
    };

    let mut root = col()
        .w_full()
        .padding(24.0)
        .gap(12.0)
        .fill(k.c.page)
        .child(section_heading(
            &k,
            "Screenshot hotkeys",
            "Press either one anywhere to freeze the screens. Click a box, then press \
             the new keys. Escape cancels and Backspace removes the hotkey.",
        ));
    for slot in 0..SLOTS.len() {
        root = root.child(hotkey_row(settings, slot, &k));
    }
    if none_held {
        root = root.child(
            text(NO_HOTKEY)
                .key("status")
                .font(k.ty.caption())
                .color(k.c.text_muted)
                .wrap()
                .w_full(),
        );
    }
    root.child(gif_settings(settings, &k))
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;
    use std::time::Duration;

    use rune::accesskit::{Role, Toggled};
    use rune::{Env, PhysicalInput, Runtime};
    use tempfile::{TempDir, tempdir};

    use super::*;

    fn prefs_path(dir: &TempDir) -> PathBuf {
        dir.path().join(PREFS).join("prefs.json")
    }

    fn runtime(dir: &TempDir) -> Runtime<Settings> {
        let mut rt = Runtime::new(
            Settings {
                prefs_path: prefs_path(dir),
                ..Settings::default()
            },
            view,
            (WIDTH, HEIGHT),
            Env {
                system_dark: true,
                scale: 1.0,
            },
        );
        rt.frame(0.0);
        rt
    }

    fn shows(rt: &Runtime<Settings>, text: &str) -> bool {
        rt.elements()
            .iter()
            .any(|element| element.text.as_deref() == Some(text) && !element.text_cut)
    }

    fn assert_toggled(rt: &Runtime<Settings>, role: Role, label: &str, state: Toggled) {
        let tree = rt.accessibility_tree();
        let (_, control) = tree
            .nodes
            .iter()
            .find(|(_, node)| node.role() == role && node.label() == Some(label))
            .unwrap_or_else(|| panic!("Missing {label} control"));
        assert_eq!(control.toggled(), Some(state), "{label}");
    }

    fn click(rt: &mut Runtime<Settings>, label: &str) {
        let element = rt
            .elements()
            .into_iter()
            .find(|element| element.label.as_deref() == Some(label))
            .unwrap_or_else(|| panic!("Missing {label} control"));
        let [x, y, w, h] = element.rect;
        rt.pointer_down(x + w / 2.0, y + h / 2.0);
        rt.pointer_up(x + w / 2.0, y + h / 2.0);
        rt.frame(0.0);
    }

    fn record(rt: &mut Runtime<Settings>, slot: usize, key: PhysicalKeyCode, mods: Mods) {
        let (x, y) = rt.find(&format!("hotkey-{slot}")).unwrap();
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.physical_input(PhysicalInput::Key {
            key,
            mods,
            pressed: true,
            repeat: false,
            text: None,
            consumed_mods: Default::default(),
        });
        rt.frame(0.0);
    }

    #[test]
    fn a_picker_chord_is_refused_with_its_reason() {
        let dir = tempdir().unwrap();
        let mut rt = runtime(&dir);
        let ctrl = Mods {
            ctrl: true,
            ..Mods::default()
        };
        record(&mut rt, 1, PhysicalKeyCode::KeyC, ctrl);
        assert!(rt.state.recorders[1].is_recording());
        assert!(rt.state.recorders[1].shortcut().is_none());
        assert!(shows(
            &rt,
            "Aperture uses Ctrl+C while you select a region."
        ));
    }

    #[test]
    fn a_missing_hotkey_points_to_the_tray() {
        let dir = tempdir().unwrap();
        let rt = runtime(&dir);
        assert!(shows(&rt, NO_HOTKEY));
        assert!(shows(&rt, "Use Print Screen"));
        assert!(shows(&rt, "Use Ctrl+Shift+S"));
    }

    #[test]
    fn a_refused_print_screen_explains_the_windows_setting() {
        let dir = tempdir().unwrap();
        let mut rt = runtime(&dir);
        rt.state.desktop.borrow_mut().hotkeys[0] =
            Binding::Refused(SLOTS[0].default(), ShortcutError::Conflict);
        rt.update(Settings::sync);
        rt.frame(0.0);
        assert_eq!(rt.state.recorders[0].shortcut(), Some(&SLOTS[0].default()));
        assert!(shows(&rt, PRINT_SCREEN_HELP));
    }

    #[test]
    fn gif_settings_show_the_default_choices() {
        let dir = tempdir().unwrap();
        let rt = runtime(&dir);
        for text in [
            "GIF recording",
            "Frame rate",
            "Stop after",
            "Show the cursor",
        ] {
            assert!(shows(&rt, text), "Missing {text}");
        }
        for (i, fps) in FPS_CHOICES.into_iter().enumerate() {
            let state = if i == 1 {
                Toggled::True
            } else {
                Toggled::False
            };
            let label = format!("{fps} fps");
            assert!(shows(&rt, &label), "Missing or truncated {label}");
            assert_toggled(&rt, Role::RadioButton, &label, state);
        }
        for (i, seconds) in LIMIT_CHOICES.into_iter().enumerate() {
            let state = if i == 1 {
                Toggled::True
            } else {
                Toggled::False
            };
            let label = limit_label(seconds);
            assert!(shows(&rt, &label), "Missing or truncated {label}");
            assert_toggled(&rt, Role::RadioButton, &label, state);
        }
        assert_toggled(&rt, Role::Switch, "Show the cursor", Toggled::True);
    }

    #[test]
    fn clicking_gif_controls_saves_the_choices() {
        let dir = tempdir().unwrap();
        let mut rt = runtime(&dir);
        let fps = format!("{} fps", FPS_CHOICES[2]);
        let limit = limit_label(LIMIT_CHOICES[0]);
        click(&mut rt, &fps);
        click(&mut rt, &limit);
        click(&mut rt, "Show the cursor");

        let options = Options::load(&Prefs::at(prefs_path(&dir)));
        assert_eq!(options.fps, FPS_CHOICES[2]);
        assert_eq!(options.limit, Duration::from_secs(LIMIT_CHOICES[0]));
        assert!(!options.cursor);
        assert_toggled(&rt, Role::RadioButton, &fps, Toggled::True);
        assert_toggled(&rt, Role::RadioButton, &limit, Toggled::True);
        assert_toggled(&rt, Role::Switch, "Show the cursor", Toggled::False);
    }

    #[test]
    fn invalid_saved_gif_settings_load_the_defaults() {
        let dir = tempdir().unwrap();
        let path = prefs_path(&dir);
        let mut prefs = Prefs::at(&path);
        prefs.set(FPS_KEY, &0).unwrap();
        prefs.set(LIMIT_KEY, &0).unwrap();
        prefs.set(CURSOR_KEY, "sometimes").unwrap();

        let options = Options::load(&Prefs::at(&path));
        assert_eq!(options.fps, FPS_CHOICES[1]);
        assert_eq!(options.limit, Duration::from_secs(LIMIT_CHOICES[1]));
        assert!(options.cursor);
    }
}
