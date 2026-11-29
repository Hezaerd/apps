use rune::{Color, Cursor, El, Icon, el, icon, row};
use rune_kit::Kit;

use super::keys::Keymap;
use super::{Command, Mode, Picker, swatch_color};
use crate::annotate::{Swatch, Tool};
use crate::features::Features;
use crate::hotkey;

static SCREENSHOT: Icon = Icon {
    name: "aperture-screenshot",
    view: 16.0,
    body: r#"<path d="M6 3H4Q3 3 3 4V6M10 3H12Q13 3 13 4V6M13 10V12Q13 13 12 13H10M6 13H4Q3 13 3 12V10" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>"#,
};

static GIF: Icon = Icon {
    name: "aperture-gif",
    view: 16.0,
    body: r#"<path d="M3 7V6A2 2 0 0 1 5 4H13M10 1L13 4L10 7M13 9V10A2 2 0 0 1 11 12H3M6 9L3 12L6 15" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>"#,
};

static VIDEO: Icon = Icon {
    name: "aperture-video",
    view: 16.0,
    body: r#"<path d="M10 7L13.5 5V11L10 9" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><rect x="2.5" y="4.5" width="7.5" height="7" rx="1" fill="none" stroke="currentColor" stroke-width="1.5"/>"#,
};

static TEXT: Icon = Icon {
    name: "aperture-text",
    view: 16.0,
    body: r#"<path d="M3.5 3.5H12.5M8 3.5V12.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>"#,
};

static PEN: Icon = Icon {
    name: "aperture-pen",
    view: 16.0,
    body: r#"<path d="M3 13L3.75 9.25L10.5 2.5Q11.25 1.75 12 2.5L13.5 4Q14.25 4.75 13.5 5.5L6.75 12.25L3 13ZM9.5 3.5L12.5 6.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>"#,
};

static LINE: Icon = Icon {
    name: "aperture-line",
    view: 16.0,
    body: r#"<path d="M3 13L13 3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>"#,
};

static ARROW: Icon = Icon {
    name: "aperture-arrow",
    view: 16.0,
    body: r#"<path d="M3 13L13 3M7.5 3H13V8.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>"#,
};

static BOX: Icon = Icon {
    name: "aperture-box",
    view: 16.0,
    body: r#"<rect x="2.75" y="3.5" width="10.5" height="9" rx="1" fill="none" stroke="currentColor" stroke-width="1.5"/>"#,
};

static REDACT: Icon = Icon {
    name: "aperture-redact",
    view: 16.0,
    body: r#"<rect x="2.75" y="2.75" width="10.5" height="10.5" rx="1" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M8 2.75V13.25M2.75 8H13.25" fill="none" stroke="currentColor" stroke-width="1.5"/>"#,
};

static UNDO: Icon = Icon {
    name: "aperture-undo",
    view: 16.0,
    body: r#"<path d="M5.75 3L2.75 6L5.75 9M2.75 6H9.75A3.5 3.5 0 0 1 9.75 13H7" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>"#,
};

static COPY: Icon = Icon {
    name: "aperture-copy",
    view: 16.0,
    body: r#"<path d="M5.75 5.75V4.25Q5.75 2.75 7.25 2.75H11.75Q13.25 2.75 13.25 4.25V8.75Q13.25 10.25 11.75 10.25H10.25M4.25 5.75H8.75Q10.25 5.75 10.25 7.25V11.75Q10.25 13.25 8.75 13.25H4.25Q2.75 13.25 2.75 11.75V7.25Q2.75 5.75 4.25 5.75Z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>"#,
};

static SAVE: Icon = Icon {
    name: "aperture-save",
    view: 16.0,
    body: r#"<path d="M2.75 4.25Q2.75 2.75 4.25 2.75H10.25L13.25 5.75V11.75Q13.25 13.25 11.75 13.25H4.25Q2.75 13.25 2.75 11.75ZM5.75 13.25V9.75H10.25V13.25M5.75 5.75H8.75" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>"#,
};

static CLOSE: Icon = Icon {
    name: "aperture-close",
    view: 16.0,
    body: r#"<path d="M4.25 4.25L11.75 11.75M11.75 4.25L4.25 11.75" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>"#,
};

static RECORD: Icon = Icon {
    name: "aperture-record",
    view: 16.0,
    body: r#"<circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" stroke-width="1.5"/><circle cx="8" cy="8" r="2.75" fill="currentColor"/>"#,
};

#[derive(Clone, Copy)]
pub(crate) struct Button {
    pub label: &'static str,
    pub command: Command,
    icon: Option<&'static Icon>,
}

impl Button {
    const fn icon(label: &'static str, command: Command, icon: &'static Icon) -> Self {
        Self {
            label,
            command,
            icon: Some(icon),
        }
    }

    fn tip(self, keymap: &Keymap) -> String {
        let binding = match self.command {
            Command::Close => Command::Escape,
            command => command,
        };
        match keymap.preferred(binding) {
            Some(chord) => format!("{} ({})", self.label, hotkey::label(chord)),
            None => self.label.into(),
        }
    }

    pub fn glyph(self, scale: f32, swatch: Swatch) -> El {
        match self.icon {
            Some(glyph) => icon(glyph, 16.0 * scale),
            None => el()
                .size(13.0 * scale, 13.0 * scale)
                .radius(3.0 * scale)
                .fill(swatch_color(swatch)),
        }
        .a11y_hidden()
    }

    fn view(
        self,
        scale: f32,
        swatch: Swatch,
        checked: Option<bool>,
        style: Presentation<'_>,
    ) -> El {
        let mut button = el()
            .key(self.label)
            .size(BUTTON_SIZE * scale, BUTTON_SIZE * scale)
            .center()
            .radius(4.0 * scale)
            .child(self.glyph(scale, swatch).color(match style {
                Presentation::Preview(k) => k.c.text_base,
                Presentation::Picker(_) => Color::WHITE,
            }));
        if checked == Some(true) {
            button = button.fill(match style {
                Presentation::Preview(k) => k.c.layer_03,
                Presentation::Picker(_) => Color::WHITE.alpha(0.28),
            });
        }
        if let Presentation::Picker(keymap) = style {
            let command = self.command;
            button = button
                .cursor(Cursor::Pointer)
                .hover(Color::WHITE.alpha(0.17))
                .press(Color::WHITE.alpha(0.28))
                .label_static(self.label)
                .help(self.tip(keymap))
                .focusable(true)
                .on_press(move |picker: &mut Picker| picker.command(command));
            if let Some(checked) = checked {
                button = button.checked(checked);
            }
        }
        button
    }
}

const MODES: [(Mode, Button); 4] = [
    (
        Mode::Screenshot,
        Button::icon(
            "Screenshot",
            Command::SetMode(Mode::Screenshot),
            &SCREENSHOT,
        ),
    ),
    (
        Mode::Gif,
        Button::icon("GIF", Command::SetMode(Mode::Gif), &GIF),
    ),
    (
        Mode::Video,
        Button::icon("Video", Command::SetMode(Mode::Video), &VIDEO),
    ),
    (
        Mode::Text,
        Button::icon("Text", Command::SetMode(Mode::Text), &TEXT),
    ),
];
const SCREENSHOT_BUTTONS: &[Button] = &[
    Button::icon("Pen", Command::Tool(Tool::Pen), &PEN),
    Button::icon("Line", Command::Tool(Tool::Line), &LINE),
    Button::icon("Arrow", Command::Tool(Tool::Arrow), &ARROW),
    Button::icon("Box", Command::Tool(Tool::Box), &BOX),
    Button::icon("Redact", Command::Tool(Tool::Redact), &REDACT),
    Button {
        label: "Color",
        command: Command::CycleColor,
        icon: None,
    },
    Button::icon("Undo", Command::Undo, &UNDO),
    Button::icon("Copy", Command::Copy, &COPY),
    Button::icon("Save", Command::Save, &SAVE),
];
const RECORDING_BUTTONS: &[Button] = &[Button::icon("Record", Command::Primary, &RECORD)];
const TEXT_BUTTONS: &[Button] = &[Button::icon("Copy text", Command::Copy, &COPY)];
const CLOSE_BUTTON: Button = Button::icon("Close", Command::Close, &CLOSE);
const BUTTON_SIZE: f32 = 30.0;
const PADDING: f32 = 4.0;
const GAP: f32 = 8.0;
const HEIGHT: f32 = BUTTON_SIZE + 2.0 * PADDING;

#[derive(Clone, Copy)]
enum Presentation<'a> {
    Picker(&'a Keymap),
    Preview(&'a Kit),
}

pub(crate) fn mode_controls() -> impl Iterator<Item = Button> {
    MODES.into_iter().map(|(_, button)| button)
}

pub(crate) fn annotation_controls() -> impl Iterator<Item = Button> {
    SCREENSHOT_BUTTONS
        .iter()
        .copied()
        .filter(|button| matches!(button.command, Command::Tool(_)))
}

pub(crate) fn preview(features: Features, k: &Kit) -> El {
    toolbar_row(1.0)
        .fill(k.c.layer_01)
        .border(1.0, k.c.border_base)
        .a11y_hidden()
        .children(contents(
            Mode::Screenshot,
            features,
            None,
            Swatch::Red,
            1.0,
            Presentation::Preview(k),
        ))
}

fn mode_buttons(features: Features) -> impl Iterator<Item = (Mode, Button)> {
    let has_alternative = MODES
        .iter()
        .filter_map(|(_, button)| button.command.feature())
        .any(|feature| features.enabled(feature));
    MODES
        .into_iter()
        .filter(move |(_, button)| has_alternative && features.allows(button.command.feature()))
}

fn buttons(mode: Mode, features: Features) -> impl Iterator<Item = Button> {
    let items = match mode {
        Mode::Screenshot => SCREENSHOT_BUTTONS,
        Mode::Gif | Mode::Video => RECORDING_BUTTONS,
        Mode::Text => TEXT_BUTTONS,
    };
    items.iter().copied().filter(move |button| {
        features.allows(button.command.feature())
            && (!matches!(button.command, Command::CycleColor | Command::Undo)
                || features.has_annotations())
    })
}

pub(super) fn toolbar_origin(
    [left, top, right, bottom]: [f32; 4],
    (w, h): (f32, f32),
    (sw, sh): (f32, f32),
) -> (f32, f32) {
    let mut x = right - w;
    let below = bottom + GAP;
    let above = top - GAP - h;
    let y = if below + h <= sh {
        below
    } else if above >= 0.0 {
        above
    } else {
        x -= GAP.min((x - left).max(0.0));
        let inside = bottom - h;
        inside - GAP.min((inside - top).max(0.0))
    };
    (
        x.clamp(0.0, (sw - w).max(0.0)),
        y.clamp(0.0, (sh - h).max(0.0)),
    )
}

pub(super) struct Toolbar {
    x: f32,
    y: f32,
    width: f32,
    scale: f32,
    mode: Mode,
    features: Features,
}

impl Toolbar {
    pub(super) fn new(
        selection: [f32; 4],
        screen: (f32, f32),
        mode: Mode,
        features: Features,
    ) -> Self {
        let count = mode_buttons(features).count() + buttons(mode, features).count() + 1;
        let width = BUTTON_SIZE * count as f32 + 2.0 * PADDING;
        let scale = (screen.0 / width).min(screen.1 / HEIGHT).min(1.0);
        let (x, y) = toolbar_origin(selection, (width * scale, HEIGHT * scale), screen);
        Self {
            x,
            y,
            width,
            scale,
            mode,
            features,
        }
    }

    pub(super) fn label_y(&self, [x, y, w, h]: [f32; 4], screen_h: f32) -> f32 {
        let right = self.x + self.width * self.scale;
        let bottom = self.y + HEIGHT * self.scale;
        if x + w <= self.x || x >= right || y + h <= self.y || y >= bottom {
            y
        } else if self.y >= h + PADDING {
            self.y - h - PADDING
        } else {
            (bottom + PADDING).min(screen_h - h)
        }
    }

    pub(super) fn view(self, active: Option<Tool>, swatch: Swatch, keymap: &Keymap) -> El {
        let scale = self.scale;
        toolbar_row(scale)
            .absolute(self.x, self.y)
            .size(self.width * scale, HEIGHT * scale)
            .fill(Color::BLACK.alpha(0.92))
            .cursor(Cursor::Default)
            .no_window_drag()
            .children(contents(
                self.mode,
                self.features,
                active,
                swatch,
                scale,
                Presentation::Picker(keymap),
            ))
    }
}

fn toolbar_row(scale: f32) -> El {
    row()
        .key("toolbar")
        .padding(PADDING * scale)
        .radius(7.0 * scale)
}

fn contents(
    mode: Mode,
    features: Features,
    active: Option<Tool>,
    swatch: Swatch,
    scale: f32,
    style: Presentation<'_>,
) -> Vec<El> {
    let mut items = Vec::new();
    if mode_buttons(features).next().is_some() {
        let mut modes = row().key("modes").radius(4.0 * scale).fill(match style {
            Presentation::Picker(_) => Color::WHITE.alpha(0.08),
            Presentation::Preview(k) => k.c.layer_02,
        });
        if matches!(style, Presentation::Picker(_)) {
            modes = modes.role("radiogroup").label_static("Capture mode");
        }
        items.push(
            modes.children(mode_buttons(features).map(|(choice, button)| {
                let item = button.view(scale, swatch, Some(choice == mode), style);
                if matches!(style, Presentation::Picker(_)) {
                    item.role("radio")
                } else {
                    item
                }
            })),
        );
    }
    items.extend(buttons(mode, features).map(|button| {
        let checked = match button.command {
            Command::Tool(tool) => Some(active == Some(tool)),
            _ => None,
        };
        button.view(scale, swatch, checked, style)
    }));
    items.push(CLOSE_BUTTON.view(scale, swatch, None, style));
    items
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCREEN: (f32, f32) = (300.0, 200.0);
    const BAR: (f32, f32) = (98.0, 38.0);

    #[test]
    fn toolbar_only_sizes_for_visible_buttons() {
        for (mode, off, width, labels) in [
            (
                Mode::Screenshot,
                &[][..],
                428.0,
                "Screenshot GIF Video Text Pen Line Arrow Box Redact Color Undo Copy Save Close",
            ),
            (
                Mode::Screenshot,
                &["text"][..],
                398.0,
                "Screenshot GIF Video Pen Line Arrow Box Redact Color Undo Copy Save Close",
            ),
            (
                Mode::Screenshot,
                &["redact"][..],
                398.0,
                "Screenshot GIF Video Text Pen Line Arrow Box Color Undo Copy Save Close",
            ),
            (
                Mode::Screenshot,
                &["gif", "video", "text"][..],
                308.0,
                "Pen Line Arrow Box Redact Color Undo Copy Save Close",
            ),
            (
                Mode::Screenshot,
                &["pen", "line", "arrow", "box", "redact"][..],
                218.0,
                "Screenshot GIF Video Text Copy Save Close",
            ),
            (
                Mode::Text,
                &[][..],
                188.0,
                "Screenshot GIF Video Text Copy text Close",
            ),
            (
                Mode::Text,
                &["gif", "video"][..],
                128.0,
                "Screenshot Text Copy text Close",
            ),
        ] {
            let mut prefs = rune::prefs::Prefs::memory();
            for feature in off {
                prefs.set(&format!("feature_{feature}"), &false).unwrap();
            }
            let features = Features::load(&prefs);
            let bar = Toolbar::new([0.0; 4], (600.0, 400.0), mode, features);
            assert_eq!(bar.width, width);
            let labels_seen: Vec<_> = mode_buttons(features)
                .map(|(_, button)| button)
                .chain(buttons(mode, features))
                .chain([CLOSE_BUTTON])
                .map(|button| button.label)
                .collect();
            assert_eq!(labels_seen.join(" "), labels);
        }
    }

    #[test]
    fn toolbar_tip_uses_the_first_available_binding() {
        let pen = annotation_controls().next().unwrap();
        let mut prefs = rune::prefs::Prefs::memory();
        for (slots, tip) in [
            (["p", "q"], "Pen (P)"),
            (["q", ""], "Pen (Q)"),
            (["", "q"], "Pen (Q)"),
            (["", ""], "Pen"),
        ] {
            prefs.set("shortcut_pen", &slots).unwrap();
            assert_eq!(pen.tip(&Keymap::load(&prefs)), tip);
        }
    }

    #[test]
    fn positions_toolbar_below_above_then_inside() {
        for (selection, expected) in [
            ([40.0, 50.0, 240.0, 100.0], (142.0, 108.0)),
            ([40.0, 50.0, 240.0, 200.0], (142.0, 4.0)),
            ([40.0, 30.0, 240.0, 200.0], (134.0, 154.0)),
        ] {
            assert_eq!(toolbar_origin(selection, BAR, SCREEN), expected);
        }
    }

    #[test]
    fn clamps_toolbar_at_each_screen_edge() {
        for (selection, expected) in [
            ([0.0, 50.0, 30.0, 100.0], (0.0, 108.0)),
            ([260.0, 50.0, 310.0, 100.0], (202.0, 108.0)),
            ([40.0, -20.0, 240.0, -10.0], (142.0, 0.0)),
            ([40.0, 30.0, 240.0, 215.0], (134.0, 162.0)),
        ] {
            assert_eq!(toolbar_origin(selection, BAR, SCREEN), expected);
        }
    }

    #[test]
    fn moves_size_label_clear_of_the_toolbar() {
        let toolbar = Toolbar::new(
            [220.0, 50.0, 280.0, 200.0],
            SCREEN,
            Mode::Screenshot,
            Features::default(),
        );
        assert_eq!(toolbar.label_y([184.0, 20.0, 116.0, 24.0], SCREEN.1), 46.0);
        assert_eq!(toolbar.label_y([20.0, 46.0, 116.0, 24.0], SCREEN.1), 46.0);
    }

    #[test]
    fn wide_toolbar_fits_beside_a_small_selection_on_a_narrow_display() {
        let toolbar = Toolbar::new(
            [4.0, 20.0, 32.0, 62.0],
            (200.0, 140.0),
            Mode::Screenshot,
            Features::default(),
        );
        assert_eq!(toolbar.x, 0.0);
        assert_eq!(toolbar.y, 70.0);
        assert!((toolbar.x + toolbar.width * toolbar.scale - 200.0).abs() < 0.001);
    }
}
