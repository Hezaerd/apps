use rune::{
    App, AppSpec, CpuFirst, Cx, El, Mods, PhysicalKeyCode, Shortcut, ShortcutError, Tx,
    WindowOptions, WindowSpec, col, row, text,
};
use rune_kit::{
    Button, ButtonVariant, Kit, ShortcutRecorder, ShortcutRecorderState, shortcut_error_message,
};

use crate::hotkey::{self, Binding, SLOTS};
use crate::picker::State;

const WIDTH: f32 = 460.0;
const PRINT_SCREEN_HELP: &str = "Windows uses Print Screen for its own capture tool. Turn off \
    Use the Print screen key to open screen capture in Settings > Accessibility > Keyboard.";
const NO_HOTKEY: &str = "No hotkey is set. Click the Aperture tray icon to capture.";

#[derive(Default)]
pub struct Settings {
    desktop: State,
    recorders: [ShortcutRecorderState; 2],
    notices: [Option<String>; 2],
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
}

pub fn window(desktop: State) -> WindowSpec<Settings> {
    let spec = AppSpec::new("Aperture Settings", (WIDTH, 240.0), Settings::default, view);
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

pub fn view(settings: &Settings, cx: &mut Cx<Settings>) -> El {
    let k = Kit::neutral(cx.system_dark());
    let none_held = {
        let desktop = settings.desktop.borrow();
        (0..SLOTS.len()).all(|slot| desktop.binding(slot).held().is_none())
    };

    let mut root = col().w_full().padding(24.0).gap(12.0).fill(k.c.page).child(
        col()
            .gap(4.0)
            .w_full()
            .child(
                text("Screenshot hotkeys")
                    .font(k.ty.ui_medium)
                    .color(k.c.text_base),
            )
            .child(
                text(
                    "Press either one anywhere to freeze the screens. Click a box, then press \
                     the new keys. Escape cancels and Backspace removes the hotkey.",
                )
                .font(k.ty.caption())
                .color(k.c.text_muted)
                .wrap()
                .w_full(),
            ),
    );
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
    root
}

#[cfg(test)]
mod tests {
    use rune::{Env, PhysicalInput, Runtime};

    use super::*;

    fn runtime() -> Runtime<Settings> {
        let mut rt = Runtime::new(
            Settings::default(),
            view,
            (WIDTH, 240.0),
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
            .any(|element| element.text.as_deref() == Some(text))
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
        let mut rt = runtime();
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
        let rt = runtime();
        assert!(shows(&rt, NO_HOTKEY));
        assert!(shows(&rt, "Use Print Screen"));
        assert!(shows(&rt, "Use Ctrl+Shift+S"));
    }

    #[test]
    fn a_refused_print_screen_explains_the_windows_setting() {
        let mut rt = runtime();
        rt.state.desktop.borrow_mut().hotkeys[0] =
            Binding::Refused(SLOTS[0].default(), ShortcutError::Conflict);
        rt.update(Settings::sync);
        rt.frame(0.0);
        assert_eq!(rt.state.recorders[0].shortcut(), Some(&SLOTS[0].default()));
        assert!(shows(&rt, PRINT_SCREEN_HELP));
    }
}
