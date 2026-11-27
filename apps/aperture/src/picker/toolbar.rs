use rune::{Color, Cursor, El, Icon, el, icon, row};

use super::{Command, Picker};

static COPY: Icon = Icon {
    name: "glint-copy",
    view: 16.0,
    body: r#"<path d="M5.75 5.75V4.25Q5.75 2.75 7.25 2.75H11.75Q13.25 2.75 13.25 4.25V8.75Q13.25 10.25 11.75 10.25H10.25M4.25 5.75H8.75Q10.25 5.75 10.25 7.25V11.75Q10.25 13.25 8.75 13.25H4.25Q2.75 13.25 2.75 11.75V7.25Q2.75 5.75 4.25 5.75Z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>"#,
};

static SAVE: Icon = Icon {
    name: "glint-save",
    view: 16.0,
    body: r#"<path d="M2.75 4.25Q2.75 2.75 4.25 2.75H10.25L13.25 5.75V11.75Q13.25 13.25 11.75 13.25H4.25Q2.75 13.25 2.75 11.75ZM5.75 13.25V9.75H10.25V13.25M5.75 5.75H8.75" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>"#,
};

static CLOSE: Icon = Icon {
    name: "glint-close",
    view: 16.0,
    body: r#"<path d="M4.25 4.25L11.75 11.75M11.75 4.25L4.25 11.75" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>"#,
};

const BUTTONS: [(Command, &Icon, &str); 3] = [
    (Command::Copy, &COPY, "Copy"),
    (Command::Save, &SAVE, "Save"),
    (Command::Cancel, &CLOSE, "Close"),
];
const BUTTON_SIZE: f32 = 30.0;
const PADDING: f32 = 4.0;
const GAP: f32 = 8.0;
const WIDTH: f32 = BUTTON_SIZE * BUTTONS.len() as f32 + 2.0 * PADDING;
const HEIGHT: f32 = BUTTON_SIZE + 2.0 * PADDING;

fn toolbar_origin(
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
    scale: f32,
}

impl Toolbar {
    pub(super) fn new(selection: [f32; 4], screen: (f32, f32)) -> Self {
        let scale = (screen.0 / WIDTH).min(screen.1 / HEIGHT).min(1.0);
        let (x, y) = toolbar_origin(selection, (WIDTH * scale, HEIGHT * scale), screen);
        Self { x, y, scale }
    }

    pub(super) fn label_y(&self, [x, y, w, h]: [f32; 4], screen_h: f32) -> f32 {
        let right = self.x + WIDTH * self.scale;
        let bottom = self.y + HEIGHT * self.scale;
        if x + w <= self.x || x >= right || y + h <= self.y || y >= bottom {
            y
        } else if self.y >= h + PADDING {
            self.y - h - PADDING
        } else {
            (bottom + PADDING).min(screen_h - h)
        }
    }

    pub(super) fn view(self) -> El {
        let scale = self.scale;
        row()
            .key("toolbar")
            .absolute(self.x, self.y)
            .size(WIDTH * scale, HEIGHT * scale)
            .padding(PADDING * scale)
            .radius(7.0 * scale)
            .fill(Color::BLACK.alpha(0.92))
            .cursor(Cursor::Default)
            .no_window_drag()
            .children(BUTTONS.map(|(command, glyph, label)| {
                el().key(glyph.name)
                    .size(BUTTON_SIZE * scale, BUTTON_SIZE * scale)
                    .center()
                    .radius(4.0 * scale)
                    .cursor(Cursor::Pointer)
                    .hover(Color::WHITE.alpha(0.17))
                    .press(Color::WHITE.alpha(0.28))
                    .label_static(label)
                    .help(label)
                    .focusable(true)
                    .on_press(move |picker: &mut Picker| picker.command(command))
                    .child(icon(glyph, 16.0 * scale).a11y_hidden())
            }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCREEN: (f32, f32) = (300.0, 200.0);
    const BAR: (f32, f32) = (98.0, 38.0);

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
        let toolbar = Toolbar::new([220.0, 50.0, 280.0, 200.0], SCREEN);
        assert_eq!(toolbar.label_y([184.0, 20.0, 116.0, 24.0], SCREEN.1), 46.0);
        assert_eq!(toolbar.label_y([20.0, 20.0, 116.0, 24.0], SCREEN.1), 20.0);
    }
}
