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
use crate::picker::{State, keys::Keymap};
use crate::record::{Format, Options};

const WIDTH: f32 = 480.0;
const HEIGHT: f32 = 480.0;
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
                (
                    recorder,
                    Some(message(error, Some(shortcut), &Keymap::load(&self.prefs()))),
                )
            }
        };
        drop(desktop);
        self.recorders[slot] = recorder;
        self.notices[slot] = notice;
    }

    fn change(&mut self, slot: usize, next: Option<&Shortcut>) -> Result<(), ShortcutError> {
        let result = self
            .desktop
            .borrow_mut()
            .rebind(&mut self.prefs(), slot, next);
        if result.is_ok() {
            self.notices[slot] = None;
        }
        result
    }

    fn use_default(&mut self, slot: usize) {
        let default = SLOTS[slot].default();
        let result = self
            .desktop
            .borrow_mut()
            .rebind(&mut self.prefs(), slot, Some(&default));
        self.sync_slot(slot);
        if let Err(error) = result {
            self.notices[slot] = Some(message(
                &error,
                Some(&default),
                &Keymap::load(&self.prefs()),
            ));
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
            crate::log::log!("Aperture could not save the recording setting: {error}");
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

fn message(error: &ShortcutError, chord: Option<&Shortcut>, keymap: &Keymap) -> String {
    if let Some(owner) = chord.and_then(|chord| hotkey::reserved(keymap, chord)) {
        return format!("Used by {owner}.");
    }
    match chord {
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

    let keymap = Keymap::load(&settings.prefs());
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
        _ => message(error, chord, &keymap),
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

fn recording_settings(settings: &Settings, k: &Kit) -> El {
    const SHOW_CURSOR: &str = "Show the cursor";
    const CHOICES_WIDTH: f32 = 300.0;
    let prefs = settings.prefs();
    let field = |label, control| {
        row()
            .w_full()
            .center_y()
            .gap(8.0)
            .child(
                text(label)
                    .w(124.0)
                    .font(k.ty.ui)
                    .color(k.c.text_base)
                    .a11y_hidden(),
            )
            .child(control)
    };
    let mut section = col().w_full().pt(8.0).gap(8.0).child(section_heading(
        k,
        "Recording",
        "Changes apply to the next recording.",
    ));
    for (format, fps_label, limit_label_text) in [
        (Format::Gif, "GIF frame rate", "GIF stop after"),
        (Format::Mp4, "Video frame rate", "Video stop after"),
    ] {
        let options = Options::load(&prefs, format);
        let fps = format.fps();
        let limit = format.limit();
        let fps_control = SegmentedControl::new(
            &fps.values
                .iter()
                .map(|fps| format!("{fps} fps"))
                .collect::<Vec<_>>(),
            fps.values.iter().position(|&fps| fps == options.fps),
        )
        .label(fps_label)
        .width(Some(CHOICES_WIDTH))
        .on_pick(move |s: &mut Settings, i, _| s.save(|prefs| prefs.set(fps.key, &fps.values[i])))
        .build(k);
        let mut limit_control = SegmentedControl::new(
            &vec![""; limit.values.len()],
            limit
                .values
                .iter()
                .position(|&seconds| seconds == options.limit.as_secs()),
        )
        .label(limit_label_text)
        .width(Some(CHOICES_WIDTH))
        .on_pick(move |s: &mut Settings, i, _| {
            s.save(|prefs| prefs.set(limit.key, &limit.values[i]))
        });
        for (i, &seconds) in limit.values.iter().enumerate() {
            let label = limit_label(seconds);
            let ink = if seconds == options.limit.as_secs() {
                k.c.text_base
            } else {
                k.c.text_muted
            };
            limit_control = limit_control
                .help(i, format!("{limit_label_text} {label}"))
                .trailing(
                    i,
                    text(label)
                        .font(rune::TextStyle {
                            line_height: 13.0,
                            ..k.ty.ui
                        })
                        .color(ink)
                        .a11y_hidden(),
                );
        }
        section = section
            .child(field(fps_label, fps_control))
            .child(field(limit_label_text, limit_control.build(k)))
            .child(field(
                SHOW_CURSOR,
                Switch::new(options.cursor)
                    .label(match format {
                        Format::Gif => "Show the cursor in GIF",
                        Format::Mp4 => "Show the cursor in Video",
                    })
                    .hide_label()
                    .on_toggle(move |s: &mut Settings| {
                        s.save(|prefs| prefs.set(format.cursor_key(), &!options.cursor))
                    })
                    .build(k),
            ));
    }
    section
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
    root.child(recording_settings(settings, &k))
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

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

    fn assert_selected(rt: &Runtime<Settings>, group: &str, selected: &str) {
        let tree = rt.accessibility_tree();
        let (_, group) = tree
            .nodes
            .iter()
            .find(|(_, node)| node.role() == Role::RadioGroup && node.label() == Some(group))
            .unwrap_or_else(|| panic!("Missing {group} control"));
        let active: Vec<_> = tree
            .nodes
            .iter()
            .filter(|(id, node)| {
                group.children().contains(id) && node.toggled() == Some(Toggled::True)
            })
            .filter_map(|(_, node)| node.label())
            .collect();
        assert_eq!(active, [selected]);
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
        assert!(shows(&rt, "Used by Copy."));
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
    fn recording_settings_show_the_default_choices() {
        let dir = tempdir().unwrap();
        let rt = runtime(&dir);
        for text in [
            "Recording",
            "GIF frame rate",
            "GIF stop after",
            "Video frame rate",
            "Video stop after",
            "Show the cursor",
            "10 fps",
            "15 fps",
            "30 fps",
            "60 fps",
            "30 seconds",
            "1 minute",
            "5 minutes",
            "15 minutes",
            "60 minutes",
        ] {
            assert!(shows(&rt, text), "Missing or truncated {text}");
        }
        assert_selected(&rt, "GIF frame rate", "15 fps");
        assert_selected(&rt, "GIF stop after", "GIF stop after 1 minute");
        assert_selected(&rt, "Video frame rate", "30 fps");
        assert_selected(&rt, "Video stop after", "Video stop after 15 minutes");
        for label in ["GIF stop after 5 minutes", "Video stop after 5 minutes"] {
            assert_toggled(&rt, Role::RadioButton, label, Toggled::False);
        }
        assert_toggled(&rt, Role::Switch, "Show the cursor in GIF", Toggled::True);
    }

    #[test]
    fn clicking_recording_controls_saves_the_choices() {
        let dir = tempdir().unwrap();
        let mut rt = runtime(&dir);
        for label in [
            "10 fps",
            "GIF stop after 30 seconds",
            "60 fps",
            "Video stop after 60 minutes",
            "Show the cursor in GIF",
        ] {
            click(&mut rt, label);
        }

        let prefs = Prefs::at(prefs_path(&dir));
        assert_eq!(prefs.get("gif_fps"), Some(10u32));
        assert_eq!(prefs.get("gif_limit_seconds"), Some(30u64));
        assert_eq!(prefs.get("video_fps"), Some(60u32));
        assert_eq!(prefs.get("video_limit_seconds"), Some(3600u64));
        assert_eq!(prefs.get("gif_show_cursor"), Some(false));
        assert_selected(&rt, "GIF frame rate", "10 fps");
        assert_selected(&rt, "GIF stop after", "GIF stop after 30 seconds");
        assert_selected(&rt, "Video frame rate", "60 fps");
        assert_selected(&rt, "Video stop after", "Video stop after 60 minutes");
        assert_toggled(&rt, Role::Switch, "Show the cursor in GIF", Toggled::False);
    }

    #[test]
    fn invalid_saved_recording_settings_load_the_defaults() {
        let dir = tempdir().unwrap();
        let path = prefs_path(&dir);
        let mut prefs = Prefs::at(&path);
        prefs.set("gif_fps", &60).unwrap();
        prefs.set("gif_limit_seconds", &900).unwrap();
        prefs.set("video_fps", &15).unwrap();
        prefs.set("video_limit_seconds", &60).unwrap();
        prefs.set("gif_show_cursor", "sometimes").unwrap();

        let rt = runtime(&dir);
        assert_selected(&rt, "GIF frame rate", "15 fps");
        assert_selected(&rt, "GIF stop after", "GIF stop after 1 minute");
        assert_selected(&rt, "Video frame rate", "30 fps");
        assert_selected(&rt, "Video stop after", "Video stop after 15 minutes");
        assert_toggled(&rt, Role::Switch, "Show the cursor in GIF", Toggled::True);
    }
}
