use rune::prefs::{Prefs, PrefsError};
use rune::{Chord, KeyEvent, PhysicalKeyCode, Shortcut, ShortcutId, Tx};

use super::{Desktop, Mode, Picker, Session};
use crate::annotate::{Swatch, Tool};
use crate::features::Feature;
use crate::hotkey;
use crate::record::Format;
use crate::shot::{Edges, Grab};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Command {
    Escape,
    Close,
    Primary,
    SelectHovered,
    Copy,
    Save,
    Record(Format),
    SetMode(Mode),
    CycleMode { backwards: bool },
    Tool(Tool),
    SetColor(Swatch),
    CycleColor,
    Undo,
    Redo,
    Nudge(Grab, (i32, i32)),
}

const WIDTH: Grab = Grab::Resize(Edges::Right);
const HEIGHT: Grab = Grab::Resize(Edges::Bottom);

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Group {
    CaptureModes,
    Tools,
    Colours,
    Output,
}

pub(crate) struct Action {
    pub id: &'static str,
    pub name: &'static str,
    pub group: Group,
    pub command: Command,
    defaults: [Option<&'static str>; 2],
    pub feature: Option<Feature>,
}

impl Action {
    const fn new(
        id: &'static str,
        name: &'static str,
        group: Group,
        command: Command,
        primary: &'static str,
        secondary: Option<&'static str>,
    ) -> Self {
        Self {
            id,
            name,
            group,
            command,
            defaults: [Some(primary), secondary],
            feature: command.feature(),
        }
    }

    fn pref_key(&self) -> String {
        format!("shortcut_{}", self.id)
    }

    pub fn defaults(&self) -> [Option<Shortcut>; 2] {
        self.defaults.map(|value| value.map(parse))
    }
}

impl Command {
    pub(crate) const fn feature(self) -> Option<Feature> {
        match self {
            Self::SetMode(mode) => Feature::for_mode(mode),
            Self::Tool(tool) => Some(Feature::for_tool(tool)),
            _ => None,
        }
    }
}

pub(crate) static ACTIONS: [Action; 23] = [
    Action::new(
        "screenshot",
        "Screenshot",
        Group::CaptureModes,
        Command::SetMode(Mode::Screenshot),
        "s",
        None,
    ),
    Action::new(
        "gif",
        "GIF",
        Group::CaptureModes,
        Command::SetMode(Mode::Gif),
        "g",
        None,
    ),
    Action::new(
        "video",
        "Video",
        Group::CaptureModes,
        Command::SetMode(Mode::Video),
        "v",
        None,
    ),
    Action::new(
        "text",
        "Text",
        Group::CaptureModes,
        Command::SetMode(Mode::Text),
        "t",
        None,
    ),
    Action::new(
        "next_mode",
        "Next mode",
        Group::CaptureModes,
        Command::CycleMode { backwards: false },
        "tab",
        None,
    ),
    Action::new(
        "previous_mode",
        "Previous mode",
        Group::CaptureModes,
        Command::CycleMode { backwards: true },
        "shift+tab",
        None,
    ),
    Action::new(
        "pen",
        "Pen",
        Group::Tools,
        Command::Tool(Tool::Pen),
        "p",
        None,
    ),
    Action::new(
        "line",
        "Line",
        Group::Tools,
        Command::Tool(Tool::Line),
        "l",
        None,
    ),
    Action::new(
        "arrow",
        "Arrow",
        Group::Tools,
        Command::Tool(Tool::Arrow),
        "a",
        None,
    ),
    Action::new(
        "box",
        "Box",
        Group::Tools,
        Command::Tool(Tool::Box),
        "b",
        None,
    ),
    Action::new(
        "redact",
        "Redact",
        Group::Tools,
        Command::Tool(Tool::Redact),
        "x",
        None,
    ),
    Action::new(
        "red",
        "Red",
        Group::Colours,
        Command::SetColor(Swatch::Red),
        "1",
        None,
    ),
    Action::new(
        "yellow",
        "Yellow",
        Group::Colours,
        Command::SetColor(Swatch::Yellow),
        "2",
        None,
    ),
    Action::new(
        "green",
        "Green",
        Group::Colours,
        Command::SetColor(Swatch::Green),
        "3",
        None,
    ),
    Action::new(
        "blue",
        "Blue",
        Group::Colours,
        Command::SetColor(Swatch::Blue),
        "4",
        None,
    ),
    Action::new(
        "white",
        "White",
        Group::Colours,
        Command::SetColor(Swatch::White),
        "5",
        None,
    ),
    Action::new(
        "select_hovered",
        "Select hovered window",
        Group::Output,
        Command::SelectHovered,
        "space",
        None,
    ),
    Action::new(
        "primary",
        "Copy, or start recording",
        Group::Output,
        Command::Primary,
        "enter",
        None,
    ),
    Action::new("copy", "Copy", Group::Output, Command::Copy, "ctrl+c", None),
    Action::new(
        "save",
        "Save as PNG",
        Group::Output,
        Command::Save,
        "ctrl+s",
        None,
    ),
    Action::new("undo", "Undo", Group::Output, Command::Undo, "ctrl+z", None),
    Action::new(
        "redo",
        "Redo",
        Group::Output,
        Command::Redo,
        "ctrl+shift+z",
        Some("ctrl+y"),
    ),
    Action::new(
        "escape",
        "Drop the tool, or close",
        Group::Output,
        Command::Escape,
        "escape",
        None,
    ),
];

const NUDGE: &[(&str, Command)] = &[
    ("left", Command::Nudge(Grab::Move, (-1, 0))),
    ("right", Command::Nudge(Grab::Move, (1, 0))),
    ("up", Command::Nudge(Grab::Move, (0, -1))),
    ("down", Command::Nudge(Grab::Move, (0, 1))),
    ("shift+left", Command::Nudge(WIDTH, (-1, 0))),
    ("shift+right", Command::Nudge(WIDTH, (1, 0))),
    ("shift+up", Command::Nudge(HEIGHT, (0, -1))),
    ("shift+down", Command::Nudge(HEIGHT, (0, 1))),
];

fn parse(chord: &str) -> Shortcut {
    chord.parse().expect("valid shortcut")
}

type Slots = [Option<Shortcut>; 2];

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Conflict(pub &'static str);

impl std::fmt::Display for Conflict {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Used by {}.", self.0)
    }
}

pub(crate) struct Keymap {
    bindings: Vec<Slots>,
    globals: Slots,
    nudge: Vec<(Shortcut, Command)>,
}

impl Default for Keymap {
    fn default() -> Self {
        Self::load(&Prefs::memory())
    }
}

impl Keymap {
    pub fn load(prefs: &Prefs) -> Self {
        let globals = hotkey::wanted(prefs);
        let nudge: Vec<_> = NUDGE
            .iter()
            .map(|&(chord, command)| (parse(chord), command))
            .collect();
        let mut bindings: Vec<Slots> = Vec::with_capacity(ACTIONS.len());
        for action in &ACTIONS {
            let saved: [Option<String>; 2] = prefs.get(&action.pref_key()).unwrap_or_default();
            let mut row = [None, None];
            for (slot, (value, default)) in saved.into_iter().zip(action.defaults()).enumerate() {
                row[slot] = match value.as_deref() {
                    Some("") => None,
                    Some(value) => value.parse().ok().or(default),
                    None => default,
                }
                .filter(|chord| {
                    !globals.iter().flatten().any(|key| key == chord)
                        && !nudge.iter().any(|(key, _)| key == chord)
                        && !bindings
                            .iter()
                            .flatten()
                            .chain(&row)
                            .flatten()
                            .any(|key| key == chord)
                });
            }
            bindings.push(row);
        }
        Self {
            bindings,
            globals,
            nudge,
        }
    }

    pub fn bindings(&self, action: usize) -> &Slots {
        &self.bindings[action]
    }

    pub fn preferred(&self, command: Command) -> Option<&Shortcut> {
        let action = ACTIONS
            .iter()
            .position(|action| action.command == command)?;
        self.bindings[action].iter().flatten().next()
    }

    pub fn owner(&self, chord: &Shortcut) -> Option<&'static str> {
        self.picker_owner(chord, |_, _| false)
    }

    fn picker_owner(
        &self,
        chord: &Shortcut,
        skip: impl Fn(usize, usize) -> bool,
    ) -> Option<&'static str> {
        for (index, slots) in self.bindings.iter().enumerate() {
            if slots
                .iter()
                .enumerate()
                .any(|(slot, key)| !skip(index, slot) && key.as_ref() == Some(chord))
            {
                return Some(ACTIONS[index].name);
            }
        }
        self.nudge
            .iter()
            .any(|(key, _)| key == chord)
            .then_some("Selection nudge")
    }

    pub fn picker_conflict(
        &self,
        action: usize,
        slot: usize,
        chord: &Shortcut,
    ) -> Option<&'static str> {
        self.conflicting_owner(chord, |i, s| i == action && s == slot)
    }

    pub fn global_conflict(&self, slot: usize, chord: &Shortcut) -> Option<&'static str> {
        hotkey::reserved(self, chord).or_else(|| {
            (self.globals[1 - slot].as_ref() == Some(chord)).then_some(hotkey::CAPTURE_NAME)
        })
    }

    fn conflicting_owner(
        &self,
        chord: &Shortcut,
        skip: impl Fn(usize, usize) -> bool,
    ) -> Option<&'static str> {
        if self.globals.iter().flatten().any(|key| key == chord) {
            Some(hotkey::CAPTURE_NAME)
        } else {
            self.picker_owner(chord, skip)
        }
    }

    pub fn set(
        &mut self,
        action: usize,
        slot: usize,
        next: Option<&Shortcut>,
    ) -> Result<(), Conflict> {
        if let Some(owner) = next.and_then(|next| self.picker_conflict(action, slot, next)) {
            return Err(Conflict(owner));
        }
        self.bindings[action][slot] = next.cloned();
        Ok(())
    }

    pub fn reset(&mut self, action: usize) -> Result<(), Conflict> {
        let defaults = ACTIONS[action].defaults();
        for chord in defaults.iter().flatten() {
            if let Some(owner) = self.conflicting_owner(chord, |i, _| i == action) {
                return Err(Conflict(owner));
            }
        }
        self.bindings[action] = defaults;
        Ok(())
    }

    pub fn save(&self, prefs: &mut Prefs, action: usize) -> Result<(), PrefsError> {
        let saved = self.bindings[action]
            .each_ref()
            .map(|key| key.as_ref().map(Shortcut::to_string).unwrap_or_default());
        prefs.set(&ACTIONS[action].pref_key(), &saved)
    }

    fn commands(&self) -> impl Iterator<Item = (&Shortcut, Command)> {
        ACTIONS
            .iter()
            .zip(&self.bindings)
            .flat_map(|(action, slots)| slots.iter().flatten().map(|chord| (chord, action.command)))
            .chain(self.nudge.iter().map(|(chord, command)| (chord, *command)))
    }

    pub fn resolve(&self, event: &KeyEvent, tx: &Tx) -> Option<Command> {
        if let Some(key) = tx.physical_key() {
            let key = if key == PhysicalKeyCode::NumpadEnter {
                PhysicalKeyCode::Enter
            } else {
                key
            };
            if let Ok(physical) = Shortcut::from_physical_key(key, event.mods) {
                return self
                    .commands()
                    .find_map(|(chord, command)| (chord == &physical).then_some(command));
            }
        }
        self.commands().find_map(|(chord, command)| {
            Chord::parse(&chord.to_string())
                .ok()
                .filter(|logical| logical.matches_tx(event, tx))
                .map(|_| command)
        })
    }
}

impl Desktop {
    pub(super) fn register_commands(&self, keymap: &Keymap) -> Vec<ShortcutId> {
        let Some(app) = &self.app else {
            return Vec::new();
        };
        keymap
            .commands()
            .filter_map(|(chord, command)| {
                match app.register_shortcut(chord.clone(), move |state, tx| {
                    state.borrow_mut().command(command, tx);
                }) {
                    Ok(id) => Some(id),
                    Err(error) => {
                        crate::log::log!("Aperture {chord} registration failed: {error}");
                        None
                    }
                }
            })
            .collect()
    }

    pub(super) fn resolve(&self, event: &KeyEvent, tx: &Tx) -> Option<Command> {
        match &self.session {
            Session::Picking { config, .. } => config.keymap.resolve(event, tx),
            _ => None,
        }
    }
}

pub fn key(picker: &mut Picker, event: &KeyEvent, tx: &mut Tx) -> bool {
    let Some(command) = picker.desktop.borrow().resolve(event, tx) else {
        return false;
    };
    if !tx.key_repeat() || matches!(command, Command::Nudge(..)) {
        picker.command(command);
    }
    true
}

impl Picker {
    pub(super) fn command(&self, command: Command) {
        if let Some(app) = &self.desktop.borrow().app {
            app.update(move |state, tx| state.borrow_mut().command(command, tx));
        }
    }
}

#[cfg(test)]
mod tests {
    use rune::{Key, Mods};

    use super::*;

    #[test]
    fn saved_bindings_replace_defaults_and_empty_slots_stay_removed() {
        let action = ACTIONS.iter().position(|entry| entry.id == "pen").unwrap();
        let mut prefs = Prefs::memory();
        prefs.set("shortcut_pen", &[Some("q"), Some("f3")]).unwrap();
        let mut map = Keymap::load(&prefs);
        let event = |key: &str| KeyEvent {
            key: Key::Text(key.into()),
            mods: Mods::default(),
        };
        let tx = Tx::default();
        assert_eq!(
            map.resolve(&event("q"), &tx),
            Some(Command::Tool(Tool::Pen))
        );
        assert_eq!(map.resolve(&event("p"), &tx), None);
        assert_eq!(map.bindings(action)[1], Some(parse("f3")));

        map.set(action, 0, None).unwrap();
        map.save(&mut prefs, action).unwrap();
        let mut map = Keymap::load(&prefs);
        assert_eq!(map.resolve(&event("q"), &tx), None);
        assert_eq!(map.bindings(action)[0], None);
        map.reset(action).unwrap();
        map.save(&mut prefs, action).unwrap();
        assert_eq!(
            Keymap::load(&prefs).bindings(action),
            &[Some(parse("p")), None]
        );

        prefs
            .set("shortcut_pen", &[Some("not a key"), None])
            .unwrap();
        assert_eq!(
            Keymap::load(&prefs).resolve(&event("p"), &tx),
            Some(Command::Tool(Tool::Pen))
        );
    }

    #[test]
    fn conflicts_name_the_owner_and_leave_the_current_binding_in_place() {
        let mut prefs = Prefs::memory();
        prefs.set("feature_redact", &false).unwrap();
        let mut map = Keymap::load(&prefs);
        let action = ACTIONS.iter().position(|entry| entry.id == "pen").unwrap();
        for (chord, owner) in [
            ("ctrl+shift+s", "Capture"),
            ("l", "Line"),
            ("x", "Redact"),
            ("left", "Selection nudge"),
            ("p", "Pen"),
        ] {
            assert_eq!(
                map.set(action, 1, Some(&parse(chord))),
                Err(Conflict(owner))
            );
            assert_eq!(map.bindings(action), &[Some(parse("p")), None]);
        }
        let line = ACTIONS.iter().position(|entry| entry.id == "line").unwrap();
        map.set(action, 0, None).unwrap();
        map.set(line, 1, Some(&parse("p"))).unwrap();
        assert_eq!(map.reset(action), Err(Conflict("Line")));
        assert_eq!(map.bindings(action), &[None, None]);
    }

    #[test]
    fn resolves_every_picker_key_with_its_exact_modifiers() {
        let plain = Mods::default();
        let ctrl = Mods {
            ctrl: true,
            ..plain
        };
        let shift = Mods {
            shift: true,
            ..plain
        };
        let tx = Tx::default();
        let keymap = Keymap::default();
        let matches = |key, mods, expected| {
            let event = KeyEvent { key, mods };
            assert_eq!(keymap.resolve(&event, &tx), expected, "{event:?}");
        };

        for (key, mods, command) in [
            (Key::Escape, plain, Command::Escape),
            (Key::Enter, plain, Command::Primary),
            (Key::Text(" ".into()), plain, Command::SelectHovered),
            (Key::Tab, plain, Command::CycleMode { backwards: false }),
            (Key::Tab, shift, Command::CycleMode { backwards: true }),
            (Key::Command('c'), ctrl, Command::Copy),
            (Key::Command('s'), ctrl, Command::Save),
            (Key::Command('z'), ctrl, Command::Undo),
            (Key::Command('y'), ctrl, Command::Redo),
            (
                Key::Command('z'),
                Mods {
                    shift: true,
                    ..ctrl
                },
                Command::Redo,
            ),
        ] {
            matches(key, mods, Some(command));
        }
        for (key, command) in [
            ("s", Command::SetMode(Mode::Screenshot)),
            ("g", Command::SetMode(Mode::Gif)),
            ("v", Command::SetMode(Mode::Video)),
            ("t", Command::SetMode(Mode::Text)),
            ("p", Command::Tool(Tool::Pen)),
            ("l", Command::Tool(Tool::Line)),
            ("a", Command::Tool(Tool::Arrow)),
            ("b", Command::Tool(Tool::Box)),
            ("x", Command::Tool(Tool::Redact)),
            ("1", Command::SetColor(Swatch::Red)),
            ("2", Command::SetColor(Swatch::Yellow)),
            ("3", Command::SetColor(Swatch::Green)),
            ("4", Command::SetColor(Swatch::Blue)),
            ("5", Command::SetColor(Swatch::White)),
        ] {
            matches(Key::Text(key.into()), plain, Some(command));
            matches(Key::Text(key.into()), shift, None);
        }
        for (key, delta, edge) in [
            (Key::Left, (-1, 0), Edges::Right),
            (Key::Right, (1, 0), Edges::Right),
            (Key::Up, (0, -1), Edges::Bottom),
            (Key::Down, (0, 1), Edges::Bottom),
        ] {
            matches(key.clone(), plain, Some(Command::Nudge(Grab::Move, delta)));
            matches(key, shift, Some(Command::Nudge(Grab::Resize(edge), delta)));
        }
        matches(Key::Text("r".into()), plain, None);
        matches(Key::Escape, shift, None);
        matches(Key::Enter, ctrl, None);
    }
}
