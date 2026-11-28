use std::rc::Rc;

use rune::prefs::Prefs;
use rune::{El, Icon, Mods, PhysicalKeyCode, Shortcut, ShortcutError, col, el, row, text};
use rune_kit::{
    ControlSize, IconButton, IconButtonVariant, KeybindMetrics, Kit, ShortcutRecorder,
    ShortcutRecorderState, shortcut_error_message,
};

use super::{Settings, caption, divider, heading};
use crate::features::Features;
use crate::hotkey::{self, Binding, SLOTS};
use crate::picker::Desktop;
use crate::picker::keys::{ACTIONS, Command, Conflict, Group, Keymap};

pub(super) const PRINT_SCREEN_HELP: &str = "Windows uses Print Screen for its own capture tool. Turn off     Use the Print screen key to open screen capture in Settings > Accessibility > Keyboard.";
pub(super) const NO_HOTKEY: &str = "No hotkey is set. Click the Aperture tray icon to capture.";

const SLOT_WIDTH: f32 = 168.0;
const RESET_WIDTH: f32 = 28.0;
const GAP: f32 = 10.0;

static RESET: Icon = Icon {
    name: "aperture-reset",
    view: 16.0,
    body: r#"<path d="M2.5 3v4h4M2.75 7a5.5 5.5 0 1 1 1.5 5.25" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>"#,
};

#[derive(Clone, Copy, PartialEq, Eq)]
enum BindingRow {
    Capture,
    Picker(usize),
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Target {
    Global(usize),
    Picker(usize, usize),
}

impl BindingRow {
    fn name(self) -> &'static str {
        match self {
            Self::Capture => hotkey::CAPTURE_NAME,
            Self::Picker(action) => ACTIONS[action].name,
        }
    }

    fn target(self, slot: usize) -> Target {
        match self {
            Self::Capture => Target::Global(slot),
            Self::Picker(action) => Target::Picker(action, slot),
        }
    }

    fn defaults(self) -> [Option<Shortcut>; 2] {
        match self {
            Self::Capture => SLOTS.each_ref().map(|slot| Some(slot.default())),
            Self::Picker(action) => ACTIONS[action].defaults(),
        }
    }
}

impl Target {
    fn key(self) -> String {
        match self {
            Self::Global(slot) => format!("capture-{slot}"),
            Self::Picker(action, slot) => format!("{}-{slot}", ACTIONS[action].id),
        }
    }

    fn owner(self, keymap: &Keymap, chord: &Shortcut) -> Option<&'static str> {
        match self {
            Self::Global(slot) => keymap.global_conflict(slot, chord),
            Self::Picker(action, slot) => keymap.picker_conflict(action, slot, chord),
        }
    }
}

#[derive(Default)]
pub(super) struct Shortcuts {
    capture: [ShortcutRecorderState; 2],
    picker: [[ShortcutRecorderState; 2]; ACTIONS.len()],
    global_notices: [Option<String>; 2],
    reset_notice: Option<(BindingRow, String)>,
    capture_conflict: Option<Target>,
}

impl Shortcuts {
    pub(super) fn load(desktop: &Desktop, prefs: &Prefs) -> Self {
        let keymap = Keymap::load(prefs);
        let mut shortcuts = Self {
            picker: std::array::from_fn(|action| {
                keymap
                    .bindings(action)
                    .clone()
                    .map(ShortcutRecorderState::new)
            }),
            ..Self::default()
        };
        shortcuts.sync_capture(desktop, &keymap);
        shortcuts
    }

    #[cfg(feature = "tooling")]
    pub(super) fn sample_capture(&mut self) {
        self.capture = BindingRow::Capture
            .defaults()
            .map(ShortcutRecorderState::new);
    }

    fn sync_capture(&mut self, desktop: &Desktop, keymap: &Keymap) {
        for slot in 0..SLOTS.len() {
            let (state, notice) = match desktop.binding(slot) {
                Binding::Off => (ShortcutRecorderState::new(None), None),
                Binding::Held(chord, _) => (ShortcutRecorderState::new(Some(chord.clone())), None),
                Binding::Refused(chord, error) => {
                    let mut state = ShortcutRecorderState::new(Some(chord.clone()));
                    state.mark_unregistered();
                    (
                        state,
                        Some(message(
                            error,
                            Some(chord),
                            Target::Global(slot).owner(keymap, chord),
                        )),
                    )
                }
            };
            self.capture[slot] = state;
            self.global_notices[slot] = notice;
        }
    }

    pub(super) fn refuse_capture_hotkey(&mut self, chord: &Shortcut) -> bool {
        for row in
            std::iter::once(BindingRow::Capture).chain((0..ACTIONS.len()).map(BindingRow::Picker))
        {
            for (slot, recorder) in self.pair(row).iter().enumerate() {
                if recorder.is_recording() {
                    let target = row.target(slot);
                    if matches!(target, Target::Global(_)) && recorder.shortcut() == Some(chord) {
                        self.recorder_mut(target).cancel();
                    } else {
                        self.capture_conflict = Some(target);
                    }
                    return true;
                }
            }
        }
        false
    }

    pub(super) fn clear_capture_conflict(&mut self) {
        self.capture_conflict = None;
    }

    fn pair(&self, binding: BindingRow) -> &[ShortcutRecorderState; 2] {
        match binding {
            BindingRow::Capture => &self.capture,
            BindingRow::Picker(action) => &self.picker[action],
        }
    }

    fn recorder_mut(&mut self, target: Target) -> &mut ShortcutRecorderState {
        match target {
            Target::Global(slot) => &mut self.capture[slot],
            Target::Picker(action, slot) => &mut self.picker[action][slot],
        }
    }
}

impl Settings {
    fn change_shortcut(
        &mut self,
        target: Target,
        next: Option<&Shortcut>,
    ) -> Result<(), ShortcutError> {
        let mut prefs = self.prefs();
        self.shortcuts.reset_notice = None;
        self.shortcuts.clear_capture_conflict();
        match target {
            Target::Global(slot) => {
                self.desktop.borrow_mut().rebind(&mut prefs, slot, next)?;
                self.shortcuts.global_notices[slot] = None;
            }
            Target::Picker(action, slot) => {
                let mut keymap = Keymap::load(&prefs);
                keymap
                    .set(action, slot, next)
                    .map_err(|_| ShortcutError::Conflict)?;
                keymap
                    .save(&mut prefs, action)
                    .map_err(|error| ShortcutError::Backend(error.to_string()))?;
            }
        }
        Ok(())
    }

    fn reset_shortcuts(&mut self, binding: BindingRow) {
        let mut prefs = self.prefs();
        let mut keymap = Keymap::load(&prefs);
        let problem = match binding {
            BindingRow::Capture => {
                let result = self.desktop.borrow_mut().reset_hotkeys(&mut prefs);
                self.shortcuts
                    .sync_capture(&self.desktop.borrow(), &Keymap::load(&prefs));
                result.err().map(|(chord, error)| {
                    message(&error, Some(&chord), hotkey::reserved(&keymap, &chord))
                })
            }
            BindingRow::Picker(action) => match keymap.reset(action) {
                Err(conflict) => Some(conflict.to_string()),
                Ok(()) => match keymap.save(&mut prefs, action) {
                    Err(error) => Some(error.to_string()),
                    Ok(()) => {
                        self.shortcuts.picker[action] = keymap
                            .bindings(action)
                            .clone()
                            .map(ShortcutRecorderState::new);
                        None
                    }
                },
            },
        };
        self.shortcuts.reset_notice = problem.map(|problem| (binding, problem));
    }
}

fn message(error: &ShortcutError, chord: Option<&Shortcut>, owner: Option<&'static str>) -> String {
    if let Some(owner) = owner {
        return Conflict(owner).to_string();
    }
    if *error == ShortcutError::Conflict
        && chord.is_some_and(|chord| {
            chord.physical_key() == PhysicalKeyCode::PrintScreen
                && chord.modifiers() == Mods::default()
        })
    {
        return PRINT_SCREEN_HELP.into();
    }
    shortcut_error_message(error, chord)
}

fn binding_row(
    settings: &Settings,
    binding: BindingRow,
    keymap: &Rc<Keymap>,
    features: Features,
    k: &Kit,
) -> El {
    let mut label = row().grow(1.0).center_y().gap(8.0);
    let mut disabled = false;
    if let BindingRow::Picker(action) = binding {
        let action = &ACTIONS[action];
        disabled = !features.allows(action.feature);
        if let Command::SetColor(swatch) = action.command {
            label = label.child(
                el().size(10.0, 10.0)
                    .radius(3.0)
                    .fill(crate::picker::swatch_color(swatch))
                    .a11y_hidden(),
            );
        }
    }
    label = label.child(text(binding.name()).font(k.ty.ui).color(if disabled {
        k.c.text_faint
    } else {
        k.c.text_base
    }));
    if disabled {
        label = label.child(
            caption(k, "Off in Tools")
                .px(4.0)
                .radius(k.radius.sm)
                .border(1.0, k.c.border_base),
        );
    }
    let states = settings.shortcuts.pair(binding);
    let defaults = binding.defaults();
    let is_default = states.each_ref().map(ShortcutRecorderState::shortcut)
        == defaults.each_ref().map(Option::as_ref);
    let mut item = row().w_full().gap(GAP).py(6.0).child(label.pt(8.0));
    for (slot, (state, name)) in states.iter().zip(["primary", "secondary"]).enumerate() {
        let target = binding.target(slot);
        let keymap = keymap.clone();
        let mut recorder = ShortcutRecorder::new(target.key(), state, move |s: &mut Settings| {
            s.shortcuts.recorder_mut(target)
        })
        .label(format!("{} {name} shortcut", binding.name()))
        .width(SLOT_WIDTH)
        .disabled(disabled)
        .on_change(move |s: &mut Settings, next, _| s.change_shortcut(target, next))
        .error_message(move |error, chord| {
            message(
                error,
                chord,
                chord.and_then(|chord| target.owner(&keymap, chord)),
            )
        });
        if matches!(target, Target::Picker(..)) {
            recorder = recorder.allow_unmodified();
        }
        let compact;
        let recorder_kit = if state.keycaps().len() >= 4 {
            compact = compact_keycaps(k);
            &compact
        } else {
            k
        };
        let mut cell =
            col()
                .w(SLOT_WIDTH)
                .gap(4.0)
                .child(
                    recorder
                        .build(recorder_kit)
                        .opacity(if disabled { 0.5 } else { 1.0 }),
                );
        if settings.shortcuts.capture_conflict == Some(target)
            && state.is_recording()
            && state.error().is_none()
        {
            cell = cell.child(
                text(Conflict(hotkey::CAPTURE_NAME).to_string())
                    .role("alert")
                    .font(k.ty.small_medium)
                    .color(k.c.danger.fg),
            );
        }
        item = item.child(cell);
    }
    let reset = IconButton::new(&RESET)
        .variant(IconButtonVariant::GhostMuted)
        .control_size(ControlSize::Large)
        .label(format!("Reset {}", binding.name()))
        .help("Reset to default")
        .disabled(is_default)
        .on_press(move |s: &mut Settings| s.reset_shortcuts(binding))
        .build(k);
    let mut result = col().w_full().child(item.child(row().pt(2.0).child(reset)));
    let notice = |message: &str| {
        text(message.to_owned())
            .role("alert")
            .font(k.ty.caption())
            .color(k.c.danger.fg)
            .wrap()
            .w_full()
            .pb(6.0)
    };
    if binding == BindingRow::Capture {
        for message in settings.shortcuts.global_notices.iter().flatten() {
            result = result.child(notice(message));
        }
    }
    if let Some((row, message)) = &settings.shortcuts.reset_notice
        && *row == binding
    {
        result = result.child(notice(message));
    }
    result
}

fn compact_keycaps(k: &Kit) -> Kit {
    let mut kit = k.clone();
    kit.ty.small_medium.size = 9.5;
    kit.metrics.keybind = Some(KeybindMetrics {
        padding_x: 1.0,
        ..KeybindMetrics::kit(k)
    });
    kit
}

fn columns(k: &Kit) -> El {
    row()
        .w_full()
        .gap(GAP)
        .child(el().grow(1.0))
        .child(caption(k, "Primary").w(SLOT_WIDTH))
        .child(caption(k, "Secondary").w(SLOT_WIDTH))
        .child(el().w(RESET_WIDTH))
}

pub(super) fn view(settings: &Settings, k: &Kit) -> El {
    let prefs = settings.prefs();
    let keymap = Rc::new(Keymap::load(&prefs));
    let features = Features::load(&prefs);
    let mut capture = col().w_full()
        .child(heading(k, "Anywhere").pb(4.0))
        .child(caption(k, "Works while Aperture runs in the tray. Needs Ctrl, Alt or Win, unless it is Print Screen or a function key.").wrap().w_full().pb(8.0))
        .child(columns(k))
        .child(binding_row(settings, BindingRow::Capture, &keymap, features, k));
    let no_hotkey =
        (0..SLOTS.len()).all(|slot| settings.desktop.borrow().binding(slot).held().is_none());
    #[cfg(feature = "tooling")]
    let no_hotkey = no_hotkey && !settings.snapshot;
    if no_hotkey {
        capture = capture.child(caption(k, NO_HOTKEY));
    }
    let mut content = col().w_full().gap(14.0).child(capture);
    for (group, title) in [
        (Group::CaptureModes, "Capture modes"),
        (Group::Tools, "Tools"),
        (Group::Colours, "Colours"),
        (Group::Output, "Selection and output"),
    ] {
        let mut section = col()
            .w_full()
            .child(heading(k, title).pb(4.0))
            .child(columns(k));
        for (position, (action, _)) in ACTIONS
            .iter()
            .enumerate()
            .filter(|(_, action)| action.group == group)
            .enumerate()
        {
            if position > 0 {
                section = section.child(divider(k));
            }
            section = section.child(binding_row(
                settings,
                BindingRow::Picker(action),
                &keymap,
                features,
                k,
            ));
        }
        content = content.child(section);
    }
    col()
        .w_full()
        .min_h(0.0)
        .gap(12.0)
        .child(caption(
            k,
            "Backspace clears the shortcut. Escape or clicking away cancels.",
        ))
        .child(
            col()
                .key("shortcuts-scroll")
                .w_full()
                .min_h(0.0)
                .grow(1.0)
                .scroll(Default::default())
                .scroll_edge_fade(12.0)
                .child(content),
        )
}
