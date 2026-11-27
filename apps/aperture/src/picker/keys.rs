use rune::{Chord, KeyEvent, ShortcutId, Tx};

use super::{Desktop, Mode, Picker, Session};
use crate::annotate::{Swatch, Tool};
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

pub(crate) const KEYMAP: &[(&str, Command)] = &[
    ("escape", Command::Escape),
    ("enter", Command::Primary),
    ("space", Command::SelectHovered),
    ("ctrl+c", Command::Copy),
    ("ctrl+s", Command::Save),
    ("s", Command::SetMode(Mode::Screenshot)),
    ("g", Command::SetMode(Mode::Gif)),
    ("v", Command::SetMode(Mode::Video)),
    ("tab", Command::CycleMode { backwards: false }),
    ("shift+tab", Command::CycleMode { backwards: true }),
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
    ("ctrl+z", Command::Undo),
    ("ctrl+shift+z", Command::Redo),
    ("ctrl+y", Command::Redo),
    ("left", Command::Nudge(Grab::Move, (-1, 0))),
    ("right", Command::Nudge(Grab::Move, (1, 0))),
    ("up", Command::Nudge(Grab::Move, (0, -1))),
    ("down", Command::Nudge(Grab::Move, (0, 1))),
    ("shift+left", Command::Nudge(WIDTH, (-1, 0))),
    ("shift+right", Command::Nudge(WIDTH, (1, 0))),
    ("shift+up", Command::Nudge(HEIGHT, (0, -1))),
    ("shift+down", Command::Nudge(HEIGHT, (0, 1))),
];

impl Desktop {
    pub(super) fn register_commands(&self) -> Vec<ShortcutId> {
        let Some(app) = &self.app else {
            return Vec::new();
        };
        KEYMAP
            .iter()
            .filter_map(|&(chord, command)| {
                match app.register_shortcut(
                    chord.parse().expect("valid shortcut"),
                    move |state, tx| {
                        state.borrow_mut().command(command, tx);
                    },
                ) {
                    Ok(id) => Some(id),
                    Err(error) => {
                        crate::log::log!("Aperture {chord} registration failed: {error}");
                        None
                    }
                }
            })
            .collect()
    }
}

pub(super) fn resolve(event: &KeyEvent, tx: &Tx) -> Option<Command> {
    KEYMAP.iter().find_map(|&(chord, command)| {
        Chord::parse(chord)
            .expect("valid chord")
            .matches_tx(event, tx)
            .then_some(command)
    })
}

pub fn key(picker: &mut Picker, event: &KeyEvent, tx: &mut Tx) -> bool {
    if !matches!(picker.desktop.borrow().session, Session::Picking { .. }) {
        return false;
    }
    let Some(command) = resolve(event, tx) else {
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
        let matches = |key, mods, expected| {
            let event = KeyEvent { key, mods };
            assert_eq!(resolve(&event, &tx), expected, "{event:?}");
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
