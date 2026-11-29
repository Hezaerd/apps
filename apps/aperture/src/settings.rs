mod shortcuts;

use rune::prefs::{Prefs, PrefsError};
use rune::{
    App, AppSpec, CpuFirst, Cursor, Cx, El, Tx, WindowOptions, WindowSpec, col, el, row, text,
};
use rune_kit::{
    Button, ButtonVariant, Keybind, Kit, SegmentedControl, State as ControlState, Switch,
};

#[cfg(not(test))]
use crate::PREFS;
use crate::autostart::Startup;
use crate::features::{Feature, Features};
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
#[derive(Default)]
pub struct Settings {
    desktop: State,
    tab: Tab,
    shortcuts: shortcuts::Shortcuts,
    #[cfg(feature = "tooling")]
    snapshot: bool,
    #[cfg(test)]
    prefs_path: std::path::PathBuf,
}

impl Settings {
    pub fn open(&mut self, _: &mut Tx) {
        self.tab = Tab::General;
        self.shortcuts = shortcuts::Shortcuts::load(&self.desktop.borrow(), &self.prefs());
    }

    pub(crate) fn refuse_capture_hotkey(&mut self, chord: &rune::Shortcut) -> bool {
        self.tab == Tab::Shortcuts && self.shortcuts.refuse_capture_hotkey(chord)
    }

    fn prefs(&self) -> Prefs {
        #[cfg(feature = "tooling")]
        if self.snapshot {
            return Prefs::memory();
        }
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

#[cfg(feature = "tooling")]
fn sample(settings: &mut Settings, tab: Tab) {
    settings.snapshot = true;
    settings.desktop.borrow_mut().startup = Startup::On;
    settings.shortcuts = shortcuts::Shortcuts::load(&settings.desktop.borrow(), &Prefs::memory());
    settings.shortcuts.sample_capture();
    settings.tab = tab;
}

pub fn window(desktop: State) -> WindowSpec<Settings> {
    let spec = AppSpec::new(
        "Aperture Settings",
        (WIDTH, HEIGHT),
        Settings::default,
        view,
    );
    #[cfg(feature = "tooling")]
    let spec = AppSpec {
        scenes: &[
            ("general", |settings| sample(settings, Tab::General)),
            ("shortcuts", |settings| sample(settings, Tab::Shortcuts)),
            ("tools", |settings| sample(settings, Tab::Tools)),
            ("recording", |settings| sample(settings, Tab::Recording)),
        ],
        ..spec
    };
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
        .hide_label()
        .on_toggle(|settings: &mut Settings| settings.desktop.borrow().request_startup_toggle())
        .build(k)
        .description(startup_caption);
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
                            .child(caption(k, startup_caption).a11y_hidden()),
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
                        .on_press(move |s: &mut Settings| {
                            s.shortcuts.clear_capture_conflict();
                            s.tab = tab;
                        })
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

fn toolbar_preview(features: Features, k: &Kit) -> El {
    const TILE: f32 = 10.0;
    const PREVIEW_HEIGHT: f32 = 66.0;
    let mut checks = rune::Path::new();
    for y in 0..(PREVIEW_HEIGHT / TILE).ceil() as usize {
        for x in (y % 2..((WIDTH - 48.0) / TILE).ceil() as usize).step_by(2) {
            let left = x as f32 * TILE;
            let top = y as f32 * TILE;
            checks = checks.polygon([
                [left, top],
                [left + TILE, top],
                [left + TILE, top + TILE],
                [left, top + TILE],
            ]);
        }
    }
    let checkerboard = rune::Shape::new()
        .fill_path(&checks, k.c.layer_01)
        .view_box(WIDTH - 48.0, PREVIEW_HEIGHT);
    row()
        .w_full()
        .h(PREVIEW_HEIGHT)
        .center()
        .fill(k.c.bg_base)
        .border(1.0, k.c.border_base)
        .clip_rounded(k.radius.md)
        .child(
            rune::canvas(checkerboard)
                .absolute(0.0, 0.0)
                .w_full()
                .h_full()
                .a11y_hidden(),
        )
        .child(toolbar::preview(features, k))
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
                Some(Feature::Text) => Some("Copy the text in the selection."),
                Some(Feature::Redact) => Some("Pixelate an area."),
                _ => None,
            };
            if let Some(note) = note {
                label = label.child(caption(k, note).a11y_hidden());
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
            let mut switch = switch.build(k);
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
            section = section.child(item.child(switch));
        }
        section
    };
    let content = col()
        .w_full()
        .gap(14.0)
        .child(
            col()
                .w_full()
                .gap(6.0)
                .child(row().w_full().center().child(caption(k, "Your toolbar")))
                .child(toolbar_preview(features, k)),
        )
        .child(section("Capture modes", toolbar::mode_controls().collect()))
        .child(section(
            "Annotation tools",
            toolbar::annotation_controls().collect(),
        ));
    col().child(
        col()
            .key("tools-scroll")
            .w_full()
            .min_h(0.0)
            .grow(1.0)
            .scroll(Default::default())
            .scroll_edge_fade(12.0)
            .child(content),
    )
}

pub fn view(settings: &Settings, cx: &mut Cx<Settings>) -> El {
    let k = Kit::neutral(cx.system_dark());
    let panel = match settings.tab {
        Tab::General => general(settings, &k),
        Tab::Shortcuts => shortcuts::view(settings, &k),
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
                .min_h(0.0)
                .grow(1.0)
                .padding(24.0),
        )
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use crate::hotkey::{Binding, SLOTS};
    use rune::accesskit::{Role, Toggled};
    use rune::{Env, Mods, PhysicalInput, PhysicalKeyCode, Runtime, ShortcutError};
    use tempfile::{TempDir, tempdir};

    use super::*;

    fn prefs_path(dir: &TempDir) -> PathBuf {
        dir.path().join(crate::PREFS).join("prefs.json")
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
        rt.update(Settings::open);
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

    fn record(rt: &mut Runtime<Settings>, cell: &str, key: PhysicalKeyCode, mods: Mods) {
        rt.update(|_, tx| tx.scroll_into_view(cell));
        rt.frame(0.2);
        let (x, y) = rt.find(cell).unwrap();

        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        press_key(rt, key, mods);
    }

    fn press_key(rt: &mut Runtime<Settings>, key: PhysicalKeyCode, mods: Mods) {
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
        rt.update(|_, tx| tx.scroll_to_bottom_instant("tools-scroll"));
        rt.frame(0.2);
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
    fn text_can_be_turned_off_and_its_shortcut_can_be_rebound() {
        let dir = tempdir().unwrap();
        let mut rt = runtime(&dir);
        click(&mut rt, "Tools");
        assert_toggled(&rt, Role::Switch, "Text", Toggled::True);
        assert!(shows(&rt, "Copy the text in the selection."));
        click(&mut rt, "Text");
        assert_eq!(Prefs::at(prefs_path(&dir)).get("feature_text"), Some(false));
        assert_toggled(&rt, Role::Switch, "Text", Toggled::False);
        click(&mut rt, "Text");
        assert_eq!(Prefs::at(prefs_path(&dir)).get("feature_text"), Some(true));
        assert_toggled(&rt, Role::Switch, "Text", Toggled::True);
        click(&mut rt, "Shortcuts");
        record(&mut rt, "text-0", PhysicalKeyCode::KeyQ, Mods::default());
        assert_eq!(
            Prefs::at(prefs_path(&dir)).get::<[String; 2]>("shortcut_text"),
            Some(["q".into(), "".into()])
        );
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
        record(&mut rt, "capture-1", PhysicalKeyCode::KeyC, ctrl);
        assert!(shows(&rt, "Used by Copy."));
    }

    #[test]
    fn a_missing_hotkey_points_to_the_tray() {
        let dir = tempdir().unwrap();
        let mut rt = runtime(&dir);
        click(&mut rt, "Shortcuts");
        assert!(shows(&rt, shortcuts::NO_HOTKEY));
        assert!(shows(&rt, "Capture"));
        assert!(shows(&rt, "Primary"));
        assert!(shows(&rt, "Secondary"));
    }

    #[test]
    fn a_refused_print_screen_explains_the_windows_setting() {
        let dir = tempdir().unwrap();
        let mut rt = runtime(&dir);
        rt.state.desktop.borrow_mut().hotkeys[0] =
            Binding::Refused(SLOTS[0].default(), ShortcutError::Conflict);
        rt.update(Settings::open);
        click(&mut rt, "Shortcuts");
        rt.frame(0.2);
        assert!(shows(&rt, shortcuts::PRINT_SCREEN_HELP));
    }

    #[test]
    fn settings_handles_a_global_hotkey_while_recording_a_picker_binding() {
        let dir = tempdir().unwrap();
        let mut rt = runtime(&dir);
        click(&mut rt, "Shortcuts");
        rt.update(|_, tx| tx.scroll_into_view("pen-0"));
        rt.frame(0.2);
        click(&mut rt, "Pen primary shortcut");
        rt.update(|s, _| assert!(s.refuse_capture_hotkey(&SLOTS[1].default())));
        rt.frame(0.2);
        assert!(shows(&rt, "Used by Capture."));
        press_key(&mut rt, PhysicalKeyCode::KeyQ, Mods::default());
        let prefs = Prefs::at(prefs_path(&dir));
        assert_eq!(
            prefs.get::<[String; 2]>("shortcut_pen"),
            Some(["q".into(), "".into()])
        );
        rt.update(|s, _| assert!(!s.refuse_capture_hotkey(&SLOTS[1].default())));
    }

    #[test]
    fn shortcut_rows_scroll_and_disabled_tools_keep_their_bindings() {
        let dir = tempdir().unwrap();
        Prefs::at(prefs_path(&dir))
            .set("feature_redact", &false)
            .unwrap();
        let mut rt = runtime(&dir);
        click(&mut rt, "Shortcuts");
        rt.update(|_, tx| tx.scroll_into_view("redact-0"));
        rt.frame(0.2);
        assert!(shows(&rt, "Off in Tools"));
        let tree = rt.accessibility_tree();
        assert!(
            tree.nodes
                .iter()
                .any(|(_, node)| node.label() == Some("Redact primary shortcut")
                    && node.is_disabled())
        );
        rt.update(|_, tx| tx.scroll_to_bottom_instant("shortcuts-scroll"));
        rt.frame(0.2);
        assert!(shows(&rt, "Copy, or start recording"));
        assert!(shows(&rt, "Drop the tool, or close"));
        let (_, y) = rt.find("escape-0").unwrap();
        assert!((0.0..HEIGHT).contains(&y));
        record(&mut rt, "escape-0", PhysicalKeyCode::F4, Mods::default());
        assert_eq!(
            Prefs::at(prefs_path(&dir)).get::<[String; 2]>("shortcut_escape"),
            Some(["f4".into(), "".into()])
        );
    }

    #[test]
    fn long_shortcut_keycaps_fit_in_the_recorder() {
        let dir = tempdir().unwrap();
        let chord: rune::Shortcut = "ctrl+alt+shift+super+printscreen".parse().unwrap();
        Prefs::at(prefs_path(&dir))
            .set("shortcut_pen", &[chord.to_string(), String::new()])
            .unwrap();
        let mut rt = runtime(&dir);
        click(&mut rt, "Shortcuts");
        let elements = rt.elements();
        let cell = elements
            .iter()
            .find(|element| element.label.as_deref() == Some("Pen primary shortcut"))
            .unwrap();
        let [left, top, width, height] = cell.rect;
        for cap in chord.keycaps() {
            assert!(
                elements.iter().any(|element| {
                    let [x, y, w, h] = element.rect;
                    element.text.as_deref() == Some(&cap)
                        && !element.text_cut
                        && x >= left
                        && x + w <= left + width
                        && y >= top
                        && y + h <= top + height
                }),
                "{cap} overflows the recorder"
            );
        }
    }

    #[test]
    fn picker_recorders_save_refuse_clear_and_reset_bindings() {
        let dir = tempdir().unwrap();
        let mut rt = runtime(&dir);
        click(&mut rt, "Shortcuts");
        let mods = Mods::default();
        let saved = || Prefs::at(prefs_path(&dir)).get::<[String; 2]>("shortcut_pen");

        record(&mut rt, "pen-0", PhysicalKeyCode::KeyQ, mods);
        assert_eq!(saved(), Some(["q".into(), "".into()]));
        record(&mut rt, "pen-1", PhysicalKeyCode::KeyL, mods);
        assert!(shows(&rt, "Used by Line."));
        assert_eq!(saved(), Some(["q".into(), "".into()]));
        press_key(&mut rt, PhysicalKeyCode::KeyF, mods);
        assert_eq!(saved(), Some(["q".into(), "f".into()]));
        record(&mut rt, "pen-0", PhysicalKeyCode::Backspace, mods);
        assert_eq!(saved(), Some(["".into(), "f".into()]));
        click(&mut rt, "Reset Pen");
        assert_eq!(saved(), Some(["p".into(), "".into()]));
        assert!(
            rt.accessibility_tree()
                .nodes
                .iter()
                .any(|(_, node)| node.label() == Some("Reset Pen") && node.is_disabled())
        );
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
