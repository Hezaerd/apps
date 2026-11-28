use rune::prefs::{Prefs, PrefsError};
use rune::{
    App, AppSpec, CpuFirst, Cursor, Cx, El, Mods, PhysicalKeyCode, Shortcut, ShortcutError, Tx,
    WindowOptions, WindowSpec, col, el, row, text,
};
use rune_kit::{
    Button, ButtonVariant, Keybind, Kit, SegmentedControl, ShortcutRecorder, ShortcutRecorderState,
    State as ControlState, Switch, shortcut_error_message,
};

use crate::PREFS;
use crate::autostart::Startup;
use crate::features::{Feature, Features};
use crate::hotkey::{self, Binding, SLOTS};
use crate::picker::{State, keys::Keymap, toolbar};
use crate::record::{Format, Options};

const WIDTH: f32 = 600.0;
const HEIGHT: f32 = 620.0;

#[derive(Clone, Copy, Default, PartialEq, Eq)]
enum Tab {
    #[default]
    General,
    Shortcuts,
    Tools,
    Recording,
}

impl Tab {
    const ALL: [Self; 4] = [Self::General, Self::Shortcuts, Self::Tools, Self::Recording];

    fn label(self) -> &'static str {
        match self {
            Self::General => "General",
            Self::Shortcuts => "Shortcuts",
            Self::Tools => "Tools",
            Self::Recording => "Recording",
        }
    }
}
const PRINT_SCREEN_HELP: &str = "Windows uses Print Screen for its own capture tool. Turn off \
    Use the Print screen key to open screen capture in Settings > Accessibility > Keyboard.";
const NO_HOTKEY: &str = "No hotkey is set. Click the Aperture tray icon to capture.";

#[derive(Default)]
pub struct Settings {
    desktop: State,
    tab: Tab,
    recorders: [ShortcutRecorderState; 2],
    notices: [Option<String>; 2],
    #[cfg(test)]
    prefs_path: std::path::PathBuf,
}

impl Settings {
    pub fn open(&mut self, tx: &mut Tx) {
        self.tab = Tab::General;
        self.sync(tx);
    }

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
            crate::log::log!("Aperture could not save the setting: {error}");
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
        .window_options(WindowOptions {
            resizable: false,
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

fn heading(k: &Kit, title: &'static str) -> El {
    text(title)
        .role("heading")
        .font(k.ty.ui_medium)
        .color(k.c.text_base)
}

fn caption(k: &Kit, value: impl Into<String>) -> El {
    text(value.into())
        .font(k.ty.caption())
        .color(k.c.text_muted)
}

fn divider(k: &Kit) -> El {
    el().w_full().h(1.0).fill(k.c.border_base).a11y_hidden()
}

fn field(k: &Kit, label: &'static str, control: El, disabled: bool) -> El {
    row()
        .w_full()
        .center_y()
        .gap(8.0)
        .py(8.0)
        .child(
            text(label)
                .grow(1.0)
                .font(k.ty.ui)
                .color(if disabled {
                    k.c.text_faint
                } else {
                    k.c.text_base
                })
                .a11y_hidden(),
        )
        .child(control)
}

fn general(settings: &Settings, k: &Kit) -> El {
    const STARTUP: &str = "Start with Windows";
    let startup = settings.desktop.borrow().startup;
    let startup_caption = match startup {
        Startup::Locked { .. } => {
            "Windows controls this setting. Click to open Windows Startup settings."
        }
        Startup::On | Startup::Off => "Aperture opens in the tray when you sign in.",
    };
    let switch = Switch::new(startup.enabled())
        .label(STARTUP)
        .description(startup_caption)
        .hide_label()
        .on_toggle(|settings: &mut Settings| settings.desktop.borrow().request_startup_toggle())
        .build(k);
    let path = crate::io::screenshots_path();
    let folder_label = path
        .as_ref()
        .map(|path| path.display().to_string())
        .unwrap_or_else(|_| "Pictures folder unavailable".into());
    let open = Button::new("Open")
        .variant(ButtonVariant::Outline)
        .disabled(path.is_err())
        .on_press_tx(|_: &mut Settings, tx| crate::io::open_screenshots_folder(tx))
        .build(k);
    let logs = Button::new("Open log folder")
        .variant(ButtonVariant::Ghost)
        .on_press_tx(|_: &mut Settings, tx| {
            if let Some(dir) = crate::log::log_dir()
                && let Err(error) = std::fs::create_dir_all(&dir)
                    .and_then(|()| tx.open_path(dir).map_err(std::io::Error::other))
            {
                crate::log::log!("Aperture could not open the log folder: {error}");
            }
        })
        .build(k);
    col()
        .w_full()
        .gap(16.0)
        .child(
            col().gap(4.0).child(heading(k, "Startup")).child(
                row()
                    .w_full()
                    .center_y()
                    .py(8.0)
                    .gap(8.0)
                    .child(
                        col()
                            .grow(1.0)
                            .gap(3.0)
                            .child(
                                text(STARTUP)
                                    .font(k.ty.ui)
                                    .color(k.c.text_base)
                                    .a11y_hidden(),
                            )
                            .child(caption(k, startup_caption)),
                    )
                    .child(switch),
            ),
        )
        .child(
            col().gap(4.0).child(heading(k, "Captures")).child(
                row()
                    .w_full()
                    .center_y()
                    .py(8.0)
                    .gap(8.0)
                    .child(
                        col()
                            .grow(1.0)
                            .min_w(0.0)
                            .gap(3.0)
                            .child(
                                text("Screenshots folder")
                                    .font(k.ty.ui)
                                    .color(k.c.text_base),
                            )
                            .child(caption(k, folder_label.clone()).w_full().help(folder_label)),
                    )
                    .child(open),
            ),
        )
        .child(
            col().pt(4.0).gap(8.0).child(divider(k)).child(
                row()
                    .w_full()
                    .center_y()
                    .child(
                        col()
                            .grow(1.0)
                            .child(caption(k, concat!("Aperture ", env!("CARGO_PKG_VERSION")))),
                    )
                    .child(logs),
            ),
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
    const CHOICES_WIDTH: f32 = 270.0;
    let prefs = settings.prefs();
    let features = Features::load(&prefs);
    let mut panel = col().w_full().gap(16.0);
    for (format, feature, name, fps_label, limit_label_text, cursor_label) in [
        (
            Format::Gif,
            Feature::Gif,
            "GIF",
            "GIF frame rate",
            "GIF stop after",
            "Show the cursor in GIFs",
        ),
        (
            Format::Mp4,
            Feature::Video,
            "Video",
            "Video frame rate",
            "Video stop after",
            "Show the cursor in videos",
        ),
    ] {
        let disabled = !features.enabled(feature);
        let state = if disabled {
            ControlState::Disabled
        } else {
            ControlState::Rest
        };
        let options = Options::load(&prefs, format);
        let fps = format.fps();
        let limit = format.limit();
        let mut fps_control = SegmentedControl::new(
            &fps.values
                .iter()
                .map(|fps| format!("{fps} fps"))
                .collect::<Vec<_>>(),
            fps.values.iter().position(|&fps| fps == options.fps),
        )
        .label(fps_label)
        .width(Some(CHOICES_WIDTH))
        .on_pick(move |s: &mut Settings, i, _| s.save(|prefs| prefs.set(fps.key, &fps.values[i])));
        for i in 0..fps.values.len() {
            fps_control = fps_control.segment_state(i, state);
        }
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
            let ink = if disabled {
                k.c.text_faint
            } else if seconds == options.limit.as_secs() {
                k.c.text_base
            } else {
                k.c.text_muted
            };
            limit_control = limit_control
                .segment_state(i, state)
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
        let cursor = Switch::new(options.cursor)
            .label(cursor_label)
            .hide_label()
            .disabled(disabled)
            .on_toggle(move |s: &mut Settings| {
                s.save(|prefs| prefs.set(format.cursor_key(), &!options.cursor))
            })
            .build(k);
        let mut section = col().w_full().child(heading(k, name));
        if disabled {
            section = section
                .child(caption(k, format!("{name} is turned off on the Tools tab.")).pt(4.0));
        }
        panel = panel.child(
            section
                .child(field(k, "Frame rate", fps_control.build(k), disabled))
                .child(divider(k))
                .child(field(k, "Stop after", limit_control.build(k), disabled))
                .child(divider(k))
                .child(field(k, "Show the cursor", cursor, disabled)),
        );
    }
    panel
}

fn tabs(selected: Tab, k: &Kit) -> El {
    col()
        .w_full()
        .child(
            row()
                .key("settings-tabs")
                .w_full()
                .gap(4.0)
                .px(20.0)
                .role("tablist")
                .label_static("Settings")
                .orientation(rune::Orientation::Horizontal)
                .focus_group()
                .children(Tab::ALL.map(|tab| {
                    let selected = selected == tab;
                    let ink = if selected {
                        k.c.text_base
                    } else {
                        k.c.text_muted
                    };
                    col()
                        .focus_ring(1.0, 1.0, k.c.border_focus)
                        .key(tab.label())
                        .role("tab")
                        .label_static(tab.label())
                        .focusable(true)
                        .focus_selected(selected)
                        .cursor(Cursor::Pointer)
                        .on_press(move |s: &mut Settings| s.tab = tab)
                        .child(
                            text(tab.label())
                                .font(k.ty.ui_medium)
                                .color(ink)
                                .a11y_hidden()
                                .px(12.0)
                                .py(12.0),
                        )
                        .child(el().w_full().h(2.0).fill(if selected {
                            k.c.border_focus
                        } else {
                            rune::Color::TRANSPARENT
                        }))
                })),
        )
        .child(divider(k))
}

fn tools(settings: &Settings, k: &Kit) -> El {
    let prefs = settings.prefs();
    let features = Features::load(&prefs);
    let keymap = Keymap::load(&prefs);
    let section = |title, controls: Vec<toolbar::Button>| {
        let mut section = col().w_full().child(heading(k, title).pb(4.0));
        for (index, button) in controls.into_iter().enumerate() {
            if index > 0 {
                section = section.child(divider(k));
            }
            let feature = button.command.feature();
            let enabled = features.allows(feature);
            let mut label = col().grow(1.0).gap(2.0).child(
                text(button.label)
                    .font(k.ty.ui)
                    .color(k.c.text_base)
                    .a11y_hidden(),
            );
            let note = match feature {
                None => Some("Always on."),
                Some(Feature::Redact) => Some("Pixelate an area."),
                _ => None,
            };
            if let Some(note) = note {
                label = label.child(caption(k, note));
            }
            let mut switch = Switch::new(enabled)
                .label(button.label)
                .hide_label()
                .disabled(feature.is_none());
            if let Some(feature) = feature {
                switch = switch.on_toggle(move |s: &mut Settings| {
                    s.save(|prefs| features.set(prefs, feature, !enabled).map(|_| ()));
                });
            }
            if let Some(note) = note {
                switch = switch.description(note);
            }
            let mut item = row()
                .w_full()
                .center_y()
                .gap(10.0)
                .py(7.0)
                .child(
                    el().size(30.0, 30.0)
                        .center()
                        .radius(k.radius.md)
                        .fill(k.c.layer_01)
                        .border(1.0, k.c.border_base)
                        .child(
                            button
                                .glyph(1.0, crate::annotate::Swatch::Red)
                                .color(k.c.text_base),
                        ),
                )
                .child(label);
            if let Some(binding) = keymap.preferred(button.command) {
                item = item.child(Keybind::new(&binding.keycaps()).build(k));
            }
            section = section.child(item.child(switch.build(k)));
        }
        section
    };
    col()
        .w_full()
        .gap(14.0)
        .child(
            col()
                .w_full()
                .gap(6.0)
                .child(row().w_full().center().child(caption(k, "Your toolbar")))
                .child(
                    row()
                        .w_full()
                        .center()
                        .py(14.0)
                        .radius(k.radius.md)
                        .fill(k.c.bg_base)
                        .border(1.0, k.c.border_base)
                        .child(toolbar::preview(features, k)),
                ),
        )
        .child(section("Capture modes", toolbar::mode_controls().collect()))
        .child(section(
            "Annotation tools",
            toolbar::annotation_controls().collect(),
        ))
}

fn shortcuts(settings: &Settings, k: &Kit) -> El {
    let none_held = {
        let desktop = settings.desktop.borrow();
        (0..SLOTS.len()).all(|slot| desktop.binding(slot).held().is_none())
    };

    let mut root = col()
        .w_full()
        .gap(12.0)
        .child(heading(k, "Anywhere"))
        .child(caption(
            k,
            "Escape cancels and Backspace clears the shortcut.",
        ));
    for slot in 0..SLOTS.len() {
        root = root.child(hotkey_row(settings, slot, k));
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
    root
}

pub fn view(settings: &Settings, cx: &mut Cx<Settings>) -> El {
    let k = Kit::neutral(cx.system_dark());
    let panel = match settings.tab {
        Tab::General => general(settings, &k),
        Tab::Shortcuts => shortcuts(settings, &k),
        Tab::Tools => tools(settings, &k),
        Tab::Recording => recording_settings(settings, &k),
    };
    col()
        .w_full()
        .h_full()
        .fill(k.c.page)
        .child(tabs(settings.tab, &k))
        .child(
            panel
                .key(format!("{} panel", settings.tab.label()))
                .role("tabpanel")
                .w_full()
                .padding(24.0),
        )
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
        rt.frame(0.2);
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
        rt.frame(0.2);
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
        rt.frame(0.2);
    }

    #[test]
    fn the_four_tabs_select_their_panels() {
        let dir = tempdir().unwrap();
        let mut rt = runtime(&dir);
        let check_tab = |rt: &Runtime<Settings>, selected| {
            let tree = rt.accessibility_tree();
            let (_, list) = tree
                .nodes
                .iter()
                .find(|(_, node)| node.role() == Role::TabList)
                .unwrap();
            let tabs: Vec<_> = tree
                .nodes
                .iter()
                .filter(|(id, _)| list.children().contains(id))
                .map(|(_, node)| (node.role(), node.label().unwrap(), node.is_selected()))
                .collect();
            assert_eq!(
                tabs,
                Tab::ALL.map(|tab| {
                    let label = tab.label();
                    (Role::Tab, label, Some(label == selected))
                })
            );
        };
        check_tab(&rt, "General");
        for tab in ["Shortcuts", "Tools", "Recording", "General"] {
            click(&mut rt, tab);
            check_tab(&rt, tab);
            assert!(rt.find(&format!("{tab} panel")).is_some());
        }
    }

    #[test]
    fn startup_switch_reflects_worker_state_and_requests_a_toggle() {
        let dir = tempdir().unwrap();
        let mut rt = runtime(&dir);
        let (tx, rx) = std::sync::mpsc::channel();
        rt.state.desktop.borrow_mut().toggle_startup = Some(tx);
        assert_toggled(&rt, Role::Switch, "Start with Windows", Toggled::False);
        assert!(shows(&rt, "Aperture opens in the tray when you sign in."));
        for startup in [
            Startup::On,
            Startup::Locked { on: true },
            Startup::Locked { on: false },
        ] {
            rt.update(|s, _| s.desktop.borrow_mut().startup = startup);
            rt.frame(0.2);
            let expected = if startup.enabled() {
                Toggled::True
            } else {
                Toggled::False
            };
            assert_toggled(&rt, Role::Switch, "Start with Windows", expected);
            if matches!(startup, Startup::Locked { .. }) {
                assert!(shows(
                    &rt,
                    "Windows controls this setting. Click to open Windows Startup settings."
                ));
            }
            click(&mut rt, "Start with Windows");
            assert_eq!(rx.try_recv(), Ok(()));
            assert_toggled(&rt, Role::Switch, "Start with Windows", expected);
        }
    }

    #[test]
    fn tools_write_preferences_and_disable_the_recording_controls() {
        let dir = tempdir().unwrap();
        let mut rt = runtime(&dir);
        click(&mut rt, "Tools");
        assert_toggled(&rt, Role::Switch, "Screenshot", Toggled::True);
        assert_toggled(&rt, Role::Switch, "Redact", Toggled::True);
        click(&mut rt, "Redact");
        click(&mut rt, "GIF");
        let prefs = Prefs::at(prefs_path(&dir));
        assert_eq!(prefs.get("feature_redact"), Some(false));
        assert_eq!(prefs.get("feature_gif"), Some(false));
        assert_toggled(&rt, Role::Switch, "Redact", Toggled::False);
        click(&mut rt, "Recording");
        assert!(shows(&rt, "GIF is turned off on the Tools tab."));
        let tree = rt.accessibility_tree();
        for label in [
            "Show the cursor in GIFs",
            "10 fps",
            "GIF stop after 30 seconds",
        ] {
            assert!(
                tree.nodes
                    .iter()
                    .any(|(_, node)| node.label() == Some(label) && node.is_disabled()),
                "{label}"
            );
        }
    }

    #[test]
    fn a_picker_chord_is_refused_with_its_reason() {
        let dir = tempdir().unwrap();
        let mut rt = runtime(&dir);
        click(&mut rt, "Shortcuts");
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
        let mut rt = runtime(&dir);
        click(&mut rt, "Shortcuts");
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
        click(&mut rt, "Shortcuts");
        rt.frame(0.2);
        assert_eq!(rt.state.recorders[0].shortcut(), Some(&SLOTS[0].default()));
        assert!(shows(&rt, PRINT_SCREEN_HELP));
    }

    #[test]
    fn recording_settings_show_the_default_choices() {
        let dir = tempdir().unwrap();
        let mut rt = runtime(&dir);
        click(&mut rt, "Recording");
        for text in [
            "GIF",
            "Video",
            "Frame rate",
            "Stop after",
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
        assert_toggled(&rt, Role::Switch, "Show the cursor in GIFs", Toggled::True);
    }

    #[test]
    fn clicking_recording_controls_saves_the_choices() {
        let dir = tempdir().unwrap();
        let mut rt = runtime(&dir);
        click(&mut rt, "Recording");
        for label in [
            "10 fps",
            "GIF stop after 30 seconds",
            "60 fps",
            "Video stop after 60 minutes",
            "Show the cursor in GIFs",
        ] {
            click(&mut rt, label);
        }

        let prefs = Prefs::at(prefs_path(&dir));
        assert_eq!(prefs.get("gif_fps"), Some(10u32));
        assert_eq!(prefs.get("gif_limit_seconds"), Some(30u64));
        assert_eq!(prefs.get("video_fps"), Some(60u32));
        assert_eq!(prefs.get("video_limit_seconds"), Some(3600u64));
        assert_eq!(prefs.get("gif_show_cursor"), Some(false));
        assert!(Options::load(&prefs, Format::Mp4).cursor);
        click(&mut rt, "Show the cursor in videos");
        let prefs = Prefs::at(prefs_path(&dir));
        assert_eq!(prefs.get("video_show_cursor"), Some(false));
        assert_selected(&rt, "GIF frame rate", "10 fps");
        assert_selected(&rt, "GIF stop after", "GIF stop after 30 seconds");
        assert_selected(&rt, "Video frame rate", "60 fps");
        assert_selected(&rt, "Video stop after", "Video stop after 60 minutes");
        assert_toggled(&rt, Role::Switch, "Show the cursor in GIFs", Toggled::False);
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

        let mut rt = runtime(&dir);
        click(&mut rt, "Recording");
        assert_selected(&rt, "GIF frame rate", "15 fps");
        assert_selected(&rt, "GIF stop after", "GIF stop after 1 minute");
        assert_selected(&rt, "Video frame rate", "30 fps");
        assert_selected(&rt, "Video stop after", "Video stop after 15 minutes");
        assert_toggled(&rt, Role::Switch, "Show the cursor in GIFs", Toggled::True);
    }
}
