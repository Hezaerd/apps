use rune::prefs::Prefs;
use rune::{Shortcut, ShortcutError, ShortcutId, Tx};

use crate::PREFS;
use crate::picker::keys::Keymap;
use crate::picker::{Desktop, State};

pub(crate) const CAPTURE_NAME: &str = "Capture";

/// Aperture holds two capture hotkeys at once. Each slot is saved under its own key.
pub const SLOTS: [Slot; 2] = [
    Slot {
        key: "capture_hotkey",
        default: "printscreen",
    },
    Slot {
        key: "capture_hotkey_2",
        default: "ctrl+shift+s",
    },
];
pub struct Slot {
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
#[derive(Clone, Default)]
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

pub fn wanted(prefs: &Prefs) -> [Option<Shortcut>; 2] {
    SLOTS.each_ref().map(|slot| {
        let saved: Option<String> = prefs.get(slot.key);
        slot.wanted(saved.as_deref())
    })
}

pub fn reserved(keymap: &Keymap, shortcut: &Shortcut) -> Option<&'static str> {
    keymap.owner(shortcut)
}

impl Desktop {
    pub fn binding(&self, slot: usize) -> &Binding {
        &self.hotkeys[slot]
    }

    pub fn bind_saved_hotkeys(&mut self) {
        let prefs = Prefs::open(PREFS);
        let keymap = Keymap::load(&prefs);
        for (slot, shortcut) in wanted(&prefs).into_iter().enumerate() {
            let Some(shortcut) = shortcut else {
                continue;
            };
            self.hotkeys[slot] = match self.register(&keymap, &shortcut) {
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
    pub fn rebind(
        &mut self,
        prefs: &mut Prefs,
        slot: usize,
        next: Option<&Shortcut>,
    ) -> Result<(), ShortcutError> {
        let keymap = Keymap::load(prefs);
        if let Some(next) = next
            && (keymap.global_conflict(slot, next).is_some()
                || self.hotkeys[1 - slot].held() == Some(next))
        {
            return Err(ShortcutError::Conflict);
        }
        if self.hotkeys[slot].held() == next && next.is_some() {
            return Ok(());
        }
        let app = self.app.clone().ok_or(ShortcutError::NotRunning)?;
        let new = next
            .map(|shortcut| {
                self.register(&keymap, shortcut)
                    .map(|id| (shortcut.clone(), id))
            })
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
        self.save_hotkeys(prefs, [slot]);
        Ok(())
    }

    pub fn reset_hotkeys(&mut self, prefs: &mut Prefs) -> Result<(), (Shortcut, ShortcutError)> {
        let defaults = SLOTS.each_ref().map(Slot::default);
        let keymap = Keymap::load(prefs);
        let app = self
            .app
            .clone()
            .ok_or_else(|| (defaults[0].clone(), ShortcutError::NotRunning))?;
        let registered = |binding: &Binding| match binding {
            Binding::Held(_, id) => Some(*id),
            _ => None,
        };
        let mut staged = Vec::new();
        let mut next = [Binding::Off, Binding::Off];
        for (slot, chord) in defaults.iter().enumerate() {
            if matches!(&self.hotkeys[slot], Binding::Refused(saved, _) if saved == chord) {
                next[slot] = self.hotkeys[slot].clone();
                continue;
            }
            if let Some(id) = self
                .hotkeys
                .iter()
                .find(|binding| binding.held() == Some(chord))
                .and_then(registered)
            {
                next[slot] = Binding::Held(chord.clone(), id);
                continue;
            }
            match self.register(&keymap, chord) {
                Ok(id) => {
                    staged.push(id);
                    next[slot] = Binding::Held(chord.clone(), id);
                }
                Err(error) => {
                    for id in staged {
                        let _ = app.unregister_shortcut(id);
                    }
                    return Err((chord.clone(), error));
                }
            }
        }
        let mut released = Vec::new();
        for (slot, binding) in self.hotkeys.iter().enumerate() {
            if let Binding::Held(chord, id) = binding
                && !next.iter().any(|binding| registered(binding) == Some(*id))
            {
                if let Err(error) = app.unregister_shortcut(*id) {
                    let conflict = (chord.clone(), error);
                    for id in staged {
                        let _ = app.unregister_shortcut(id);
                    }
                    for (slot, chord) in released {
                        self.hotkeys[slot] = match self.register(&keymap, &chord) {
                            Ok(id) => Binding::Held(chord, id),
                            Err(error) => Binding::Refused(chord, error),
                        };
                    }
                    return Err(conflict);
                }
                released.push((slot, chord.clone()));
            }
        }
        self.hotkeys = next;
        self.save_hotkeys(
            prefs,
            (0..SLOTS.len()).filter(|&slot| self.hotkeys[slot].held().is_some()),
        );
        Ok(())
    }

    fn save_hotkeys(&self, prefs: &mut Prefs, slots: impl IntoIterator<Item = usize>) {
        for slot in slots {
            let saved = self.hotkeys[slot]
                .held()
                .map(Shortcut::to_string)
                .unwrap_or_default();
            if let Err(error) = prefs.set(SLOTS[slot].key, &saved) {
                crate::log::log!("Aperture could not save the hotkey: {error}");
            }
        }
        if let Some(tray) = &self.tray {
            tray.set_tooltip(self.tooltip());
        }
        crate::log::log!("Aperture hotkeys: {}", self.hotkey_labels());
    }

    fn register(&self, keymap: &Keymap, shortcut: &Shortcut) -> Result<ShortcutId, ShortcutError> {
        if reserved(keymap, shortcut).is_some() {
            return Err(ShortcutError::Conflict);
        }
        shortcut.require_modifier()?;
        let app = self.app.as_ref().ok_or(ShortcutError::NotRunning)?;
        let chord = shortcut.clone();
        app.register_shortcut(shortcut.clone(), move |state, tx| {
            let desktop = state.borrow();
            let Some(settings) = desktop
                .settings_window
                .as_ref()
                .filter(|settings| settings.is_visible())
            else {
                drop(desktop);
                capture(state, tx);
                return;
            };
            let app = desktop.app.clone();
            let chord = chord.clone();
            settings.update_if(move |settings, _| {
                if settings.refuse_capture_hotkey(&chord) {
                    return true;
                }
                if let Some(app) = app {
                    app.update(capture);
                }
                false
            });
        })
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
    fn picker_chords_are_reserved_from_preferences() {
        let mut prefs = Prefs::memory();
        prefs.set("shortcut_copy", &["ctrl+shift+c", ""]).unwrap();
        let keymap = Keymap::load(&prefs);
        assert_eq!(reserved(&keymap, &"ctrl+c".parse().unwrap()), None);
        assert_eq!(
            reserved(&keymap, &"ctrl+shift+c".parse().unwrap()),
            Some("Copy")
        );
        assert_eq!(
            reserved(&keymap, &"shift+down".parse().unwrap()),
            Some("Selection nudge")
        );
    }

    #[test]
    fn rebinding_to_a_picker_chord_is_refused() {
        let mut desktop = Desktop::default();
        let undo: Shortcut = "ctrl+z".parse().unwrap();
        assert_eq!(
            desktop.rebind(&mut Prefs::memory(), 0, Some(&undo)),
            Err(ShortcutError::Conflict)
        );
        assert!(matches!(desktop.binding(0), Binding::Off));
    }
}
