use rune::prefs::Prefs;
use rune::{Shortcut, ShortcutError, ShortcutId, Tx};

use crate::PREFS;
use crate::picker::KEYMAP as RESERVED;
use crate::picker::{Desktop, State};

/// Aperture holds two capture hotkeys at once. Each slot is saved under its own key.
pub const SLOTS: [Slot; 2] = [
    Slot {
        name: "First hotkey",
        key: "capture_hotkey",
        default: "printscreen",
    },
    Slot {
        name: "Second hotkey",
        key: "capture_hotkey_2",
        default: "ctrl+shift+s",
    },
];
pub struct Slot {
    pub name: &'static str,
    key: &'static str,
    default: &'static str,
}

impl Slot {
    pub fn default(&self) -> Shortcut {
        self.default.parse().expect("valid shortcut")
    }

    /// The chord this slot asks for at launch: the saved one, else the default. A saved empty
    /// string means the hotkey was removed on purpose.
    fn wanted(&self, saved: Option<&str>) -> Option<Shortcut> {
        match saved {
            Some("") => None,
            Some(chord) => chord.parse().ok().or_else(|| Some(self.default())),
            None => Some(self.default()),
        }
    }
}

/// One slot's registration: none, held, or refused at launch (Windows' own capture tool can
/// hold Print Screen, say).
#[derive(Default)]
pub enum Binding {
    #[default]
    Off,
    Held(Shortcut, ShortcutId),
    Refused(Shortcut, ShortcutError),
}

impl Binding {
    pub fn held(&self) -> Option<&Shortcut> {
        match self {
            Self::Held(shortcut, _) => Some(shortcut),
            Self::Off | Self::Refused(..) => None,
        }
    }
}

pub fn capture(state: &mut State, tx: &mut Tx) {
    state.borrow_mut().capture_action(tx);
}

pub fn label(shortcut: &Shortcut) -> String {
    shortcut.keycaps().join("+")
}

pub fn reserved(shortcut: &Shortcut) -> bool {
    RESERVED.iter().any(|(chord, _)| {
        chord
            .parse::<Shortcut>()
            .is_ok_and(|chord| &chord == shortcut)
    })
}

impl Desktop {
    pub fn binding(&self, slot: usize) -> &Binding {
        &self.hotkeys[slot]
    }

    pub fn bind_saved_hotkeys(&mut self) {
        let prefs = Prefs::open(PREFS);
        for (slot, spec) in SLOTS.iter().enumerate() {
            let saved: Option<String> = prefs.get(spec.key);
            let Some(shortcut) = spec.wanted(saved.as_deref()) else {
                continue;
            };
            self.hotkeys[slot] = match self.register(&shortcut) {
                Ok(id) => Binding::Held(shortcut, id),
                Err(error) => {
                    crate::log::log!("Aperture {shortcut} registration failed: {error}");
                    Binding::Refused(shortcut, error)
                }
            };
        }
        crate::log::log!("Aperture hotkeys: {}", self.hotkey_labels());
    }

    /// The held hotkeys, for the tray tooltip and the log.
    pub fn hotkey_labels(&self) -> String {
        let labels: Vec<String> = self
            .hotkeys
            .iter()
            .filter_map(Binding::held)
            .map(label)
            .collect();
        if labels.is_empty() {
            "No hotkey".into()
        } else {
            labels.join(", ")
        }
    }

    pub fn tooltip(&self) -> String {
        format!("Aperture | {}", self.hotkey_labels())
    }

    /// Registers `next` in `slot` before releasing what the slot held, so a refused chord
    /// keeps the old one, then saves the choice. `None` removes the slot's hotkey.
    pub fn rebind(&mut self, slot: usize, next: Option<&Shortcut>) -> Result<(), ShortcutError> {
        if let Some(next) = next
            && (reserved(next) || self.hotkeys[1 - slot].held() == Some(next))
        {
            return Err(ShortcutError::Conflict);
        }
        if self.hotkeys[slot].held() == next && next.is_some() {
            return Ok(());
        }
        let app = self.app.clone().ok_or(ShortcutError::NotRunning)?;
        let new = next
            .map(|shortcut| self.register(shortcut).map(|id| (shortcut.clone(), id)))
            .transpose()?;
        if let Binding::Held(_, old) = self.hotkeys[slot]
            && let Err(error) = app.unregister_shortcut(old)
        {
            if let Some((_, id)) = new {
                let _ = app.unregister_shortcut(id);
            }
            return Err(error);
        }
        self.hotkeys[slot] = match new {
            Some((shortcut, id)) => Binding::Held(shortcut, id),
            None => Binding::Off,
        };
        let saved = next.map(Shortcut::to_string).unwrap_or_default();
        if let Err(error) = Prefs::open(PREFS).set(SLOTS[slot].key, &saved) {
            crate::log::log!("Aperture could not save the hotkey: {error}");
        }
        if let Some(tray) = &self.tray {
            tray.set_tooltip(self.tooltip());
        }
        crate::log::log!("Aperture hotkeys: {}", self.hotkey_labels());
        Ok(())
    }

    fn register(&self, shortcut: &Shortcut) -> Result<ShortcutId, ShortcutError> {
        if reserved(shortcut) {
            return Err(ShortcutError::Conflict);
        }
        let app = self.app.as_ref().ok_or(ShortcutError::NotRunning)?;
        app.register_shortcut(shortcut.clone(), capture)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn wanted(slot: usize, saved: Option<&str>) -> Option<String> {
        SLOTS[slot]
            .wanted(saved)
            .map(|shortcut| shortcut.to_string())
    }

    #[test]
    fn slots_default_to_print_screen_and_ctrl_shift_s() {
        assert_eq!(wanted(0, None).as_deref(), Some("printscreen"));
        assert_eq!(wanted(1, None).as_deref(), Some("ctrl+shift+s"));
    }

    #[test]
    fn a_saved_hotkey_replaces_the_default() {
        assert_eq!(wanted(0, Some("ctrl+alt+a")).as_deref(), Some("ctrl+alt+a"));
        assert_eq!(
            wanted(1, Some("not a key")).as_deref(),
            Some("ctrl+shift+s")
        );
    }

    #[test]
    fn a_removed_hotkey_stays_removed() {
        assert_eq!(wanted(0, Some("")), None);
    }

    #[test]
    fn picker_chords_are_reserved() {
        for &(chord, _) in crate::picker::KEYMAP {
            let shortcut = chord.parse().unwrap();
            assert!(reserved(&shortcut), "{chord}");
            assert_eq!(
                Desktop::default().register(&shortcut),
                Err(ShortcutError::Conflict)
            );
        }
        assert!(!reserved(&"ctrl+shift+c".parse().unwrap()));
    }

    #[test]
    fn rebinding_to_a_picker_chord_is_refused() {
        let mut desktop = Desktop::default();
        let undo: Shortcut = "ctrl+z".parse().unwrap();
        assert_eq!(desktop.rebind(0, Some(&undo)), Err(ShortcutError::Conflict));
        assert!(matches!(desktop.binding(0), Binding::Off));
    }
}
