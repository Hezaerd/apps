use std::cell::RefCell;
use std::rc::Rc;

use rune::{
    Color, Cursor, Cx, Drag, El, ImageCache, Key, KeyEvent, OverlayHandle, Phase, Pixels, Tx, el,
    text,
};

use crate::io::{capture, save_png};
use crate::shot::{Display, Point, Rect, Shot, crop};

#[derive(Default)]
pub struct Picker {
    pub desktop: Rc<RefCell<Desktop>>,
    pub display: Display,
}

pub struct Surface {
    pub display: Display,
    pub overlay: OverlayHandle<Picker>,
}

#[derive(Default)]
pub struct Desktop {
    session: Session,
    pub surfaces: Vec<Surface>,
    pub tray: Option<rune::Tray>,
}

#[derive(Default)]
enum Session {
    #[default]
    Idle,
    Picking {
        shots: Vec<FrozenShot>,
        selection: Selection,
    },
}

struct FrozenShot {
    shot: Shot,
    pixels: Pixels,
}

impl From<Shot> for FrozenShot {
    fn from(shot: Shot) -> Self {
        let pixels = Pixels::new();
        pixels.set(shot.size_px.0, shot.size_px.1, shot.rgba.to_vec());
        Self { shot, pixels }
    }
}

#[derive(Clone, Copy)]
enum Selection {
    None,
    Dragging {
        display: Display,
        anchor: Point,
        cursor: Point,
    },
    Selected {
        display: Display,
        rect: Rect,
    },
}

impl Selection {
    fn rectangle(self) -> Option<(Display, Rect)> {
        match self {
            Self::None => None,
            Self::Dragging {
                display,
                anchor,
                cursor,
            } => Some((display, Rect::between(anchor, cursor))),
            Self::Selected { display, rect } => Some((display, rect)),
        }
    }
}

impl Desktop {
    pub fn begin(&mut self) {
        if !matches!(self.session, Session::Idle) {
            return;
        }

        let capture = std::thread::spawn(|| capture().map_err(|error| error.to_string()));
        let result = capture
            .join()
            .unwrap_or_else(|_| Err("capture worker stopped".into()));
        let shots = match result {
            Ok(shots) => shots,
            Err(error) => {
                eprintln!("Glint capture failed: {error}");
                return;
            }
        };
        if shots.is_empty()
            || shots.len() != self.surfaces.len()
            || shots.iter().any(|shot| {
                !self
                    .surfaces
                    .iter()
                    .any(|surface| surface.display == shot.display)
            })
        {
            eprintln!("Glint display topology changed. Restart Glint to pick on the new displays.");
            return;
        }
        for shot in &shots {
            eprintln!(
                "Glint froze display {} at {:?}, {}x{} pixels, scale {}",
                shot.display, shot.origin_px, shot.size_px.0, shot.size_px.1, shot.scale
            );
        }
        self.session = Session::Picking {
            shots: shots.into_iter().map(FrozenShot::from).collect(),
            selection: Selection::None,
        };
        for surface in &self.surfaces {
            surface.overlay.update(|_, tx| tx.instant());
            surface.overlay.show();
        }
        if let Some(first) = self.surfaces.first() {
            first.overlay.request_keys();
        }
    }

    fn end(&mut self) {
        if let Session::Picking { shots, .. } = std::mem::take(&mut self.session) {
            for frame in shots {
                frame.pixels.set(0, 0, Vec::new());
            }
            for surface in &self.surfaces {
                surface.overlay.hide();
            }
        }
    }
}

pub const SCENE_SIZE: (u32, u32) = (640, 360);

pub fn sample(picker: &mut Picker, rect: Option<Rect>) {
    let (w, h) = SCENE_SIZE;
    let mut rgba = Vec::with_capacity((w * h * 4) as usize);
    for y in 0..h {
        for x in 0..w {
            let tile = if (x / 64 + y / 48) % 2 == 0 { 18 } else { 0 };
            rgba.extend_from_slice(&[
                (28 + x * 160 / w + tile) as u8,
                (70 + y * 105 / h + tile) as u8,
                (188 - y * 54 / h + tile) as u8,
                255,
            ]);
        }
    }
    picker.desktop.borrow_mut().session = Session::Picking {
        shots: vec![
            Shot {
                display: picker.display,
                origin_px: (0, 0),
                size_px: SCENE_SIZE,
                scale: 1.0,
                rgba: rgba.into(),
            }
            .into(),
        ],
        selection: rect.map_or(Selection::None, |rect| Selection::Selected {
            display: picker.display,
            rect,
        }),
    };
}

pub fn idle_view(_: &Rc<RefCell<Desktop>>, _: &mut Cx<Rc<RefCell<Desktop>>>) -> El {
    el()
}

pub fn view(picker: &Picker, _: &mut Cx<Picker>) -> El {
    let desktop = picker.desktop.borrow();
    let Session::Picking { shots, selection } = &desktop.session else {
        return el();
    };
    let Some(frame) = shots
        .iter()
        .find(|frame| frame.shot.display == picker.display)
    else {
        return el();
    };
    let root = el()
        .key("picker")
        .w_full()
        .h_full()
        .hit()
        .cursor(Cursor::Crosshair)
        .pixels(&frame.pixels)
        .on_drag(drag);
    match selection.rectangle() {
        Some((display, rect))
            if display == picker.display && rect.size().0 > 0 && rect.size().1 > 0 =>
        {
            reveal(root, &frame.shot, rect)
        }
        _ => root.child(
            el().key("shade")
                .w_full()
                .h_full()
                .absolute(0.0, 0.0)
                .fill(shade()),
        ),
    }
}

fn shade() -> Color {
    Color::BLACK.alpha(0.52)
}

fn reveal(mut root: El, shot: &Shot, rect: Rect) -> El {
    let logical = |px: u32| (f64::from(px) / shot.scale) as f32;
    let (x1, y1) = (logical(rect.min.0), logical(rect.min.1));
    let (x2, y2) = (logical(rect.max.0), logical(rect.max.1));
    let (sw, sh) = (logical(shot.size_px.0), logical(shot.size_px.1));
    for (key, x, y, w, h) in [
        ("top", 0.0, 0.0, sw, y1),
        ("bottom", 0.0, y2, sw, sh - y2),
        ("left", 0.0, y1, x1, y2 - y1),
        ("right", x2, y1, sw - x2, y2 - y1),
    ] {
        root = root.child(el().key(key).absolute(x, y).size(w, h).fill(shade()));
    }
    let stroke = logical(1);
    let (w, h) = rect.size();
    let label_w = 116.0_f32.min(sw);
    let label_h = 24.0_f32.min(sh);
    let label_x = x1.clamp(0.0, sw - label_w);
    let label_y = if y1 >= label_h + 6.0 {
        y1 - label_h - 6.0
    } else {
        (y2 + 6.0).min(sh - label_h)
    };
    root.child(
        el().key("selection")
            .absolute(x1, y1)
            .size(x2 - x1, y2 - y1)
            .outline(stroke, 0.0, Color::WHITE),
    )
    .child(
        el().key("dimensions")
            .absolute(label_x, label_y)
            .size(label_w, label_h)
            .center()
            .radius(5.0)
            .fill(Color::BLACK.alpha(0.86))
            .child(
                text(format!("{w} \u{00d7} {h} px"))
                    .font(rune::tok::type_::LABEL)
                    .color(Color::WHITE),
            ),
    )
}

fn drag(picker: &mut Picker, drag: &mut Drag, tx: &mut Tx) {
    let display = picker.display;
    let mut desktop = picker.desktop.borrow_mut();
    let Session::Picking { shots, selection } = &mut desktop.session else {
        return;
    };
    let Some(frame) = shots.iter().find(|frame| frame.shot.display == display) else {
        return;
    };
    let cursor = frame.shot.to_pixels((drag.x, drag.y));
    let previous_display = selection.rectangle().map(|(display, _)| display);
    *selection = match (drag.phase, *selection) {
        (Phase::Down, _) => Selection::Dragging {
            display,
            anchor: cursor,
            cursor,
        },
        (
            Phase::Move,
            Selection::Dragging {
                display: owner,
                anchor,
                ..
            },
        ) if owner == display => Selection::Dragging {
            display,
            anchor,
            cursor,
        },
        (
            Phase::Up,
            Selection::Dragging {
                display: owner,
                anchor,
                ..
            },
        ) if owner == display => {
            let rect = Rect::between(anchor, cursor);
            if drag.cancelled() || rect.size().0 == 0 || rect.size().1 == 0 {
                Selection::None
            } else {
                Selection::Selected { display, rect }
            }
        }
        _ => return,
    };
    tx.instant();
    if let Some(other) = desktop
        .surfaces
        .iter()
        .find(|surface| Some(surface.display) == previous_display && surface.display != display)
    {
        other.overlay.update(|_, tx| tx.instant());
    }
}

pub fn key(picker: &mut Picker, event: &KeyEvent, tx: &mut Tx) -> bool {
    let mut desktop = picker.desktop.borrow_mut();
    let save = match event.key {
        Key::Escape => {
            desktop.end();
            return true;
        }
        Key::Enter
            if !(event.mods.cmd || event.mods.ctrl || event.mods.alt || event.mods.shift) =>
        {
            false
        }
        Key::Command('c') if !event.mods.shift && !event.mods.alt => false,
        Key::Command('s') if !event.mods.shift && !event.mods.alt => true,
        _ => return false,
    };
    let Session::Picking {
        shots,
        selection: Selection::Selected { display, rect },
    } = &desktop.session
    else {
        return true;
    };
    let Some(frame) = shots.iter().find(|frame| frame.shot.display == *display) else {
        return true;
    };
    let (w, h, rgba) = crop(&frame.shot, *rect);
    if save {
        desktop.end();
        std::thread::spawn(move || match save_png((w, h), &rgba) {
            Ok(path) => eprintln!("Glint saved {}", path.display()),
            Err(error) => eprintln!("Glint save failed: {error}"),
        });
    } else {
        let cache = ImageCache::new(std::sync::Arc::new(|| {}));
        let image = cache.rgba(w, h, rgba);
        match image.wait() {
            Ok(_) => {
                tx.copy_image_then(&image, move |_: &mut Picker, result, _| match result {
                    Ok(()) => eprintln!("Glint copied {w}x{h}"),
                    Err(error) => eprintln!("Glint copy failed: {error}"),
                });
                desktop.end();
            }
            Err(error) => eprintln!("Glint copy failed: {error}"),
        }
    }
    true
}
