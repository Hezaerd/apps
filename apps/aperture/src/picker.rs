mod recording;
mod toolbar;

use std::borrow::Cow;
use std::cell::RefCell;
use std::collections::VecDeque;
use std::path::PathBuf;
use std::rc::Rc;
use std::time::Instant;

use rune::{
    Color, Cursor, Cx, Drag, El, ImageCache, Key, KeyEvent, LineCap, OverlayHandle, Phase, Pixels,
    Shape, Tx, canvas, el, text,
};
use windows_sys::Win32::Foundation::POINT;
use windows_sys::Win32::Graphics::Gdi::{MONITOR_DEFAULTTONULL, MonitorFromPoint};
use windows_sys::Win32::UI::WindowsAndMessaging::GetCursorPos;

use crate::annotate::{Cap, Mark, Primitive, STROKE_PT, Swatch, Tool, burn, primitives};
use crate::io::{capture, save_png};
use crate::record::{Clip, Recorder};
use crate::shot::{Display, Edges, Grab, Point, Rect, Shot, crop};
use recording::Region;
use toolbar::Toolbar;

pub use recording::poll;
#[cfg(feature = "tooling")]
pub use recording::{sample_recorded, sample_recording};

pub type State = Rc<RefCell<Desktop>>;

#[derive(Default)]
pub struct Picker {
    pub desktop: State,
    pub display: Display,
    #[cfg(feature = "tooling")]
    pub preview: Option<recording::Preview>,
}

pub struct Surface {
    pub display: Display,
    pub origin_px: (i32, i32),
    pub size_px: Point,
    pub scale: f64,
    pub overlay: OverlayHandle<Picker>,
    /// Shows the recording border and pill. It never takes keys or the foreground.
    pub recorder: OverlayHandle<Picker>,
}

#[derive(Default)]
pub struct Desktop {
    session: Session,
    relaunch_after_recording: Option<DisplayChange>,
    relaunching: bool,
    pending_notices: VecDeque<(Region, Notice)>,
    pub surfaces: Vec<Surface>,
    pub tray: Option<rune::Tray>,
    pub app: Option<rune::AppHandle<State>>,
    pub hotkeys: [crate::hotkey::Binding; 2],
}

#[derive(Default)]
enum Session {
    #[default]
    Idle,
    Picking {
        shots: Vec<FrozenShot>,
        selection: Selection,
        marks: Vec<Mark>,
        tool: Option<Tool>,
        swatch: Swatch,
        shortcuts: Vec<rune::ShortcutId>,
    },
    Recording {
        region: Region,
        recorder: Recorder,
    },
    Notice {
        region: Region,
        notice: Notice,
        expires: Instant,
    },
}

#[derive(Clone, Copy, Debug)]
enum SessionKind {
    Idle,
    Picking,
    Recording,
    Notice,
}

impl Session {
    fn kind(&self) -> SessionKind {
        match self {
            Self::Idle => SessionKind::Idle,
            Self::Picking { .. } => SessionKind::Picking,
            Self::Recording { .. } => SessionKind::Recording,
            Self::Notice { .. } => SessionKind::Notice,
        }
    }
}

#[derive(Clone, Copy, Debug)]
enum DisplayChange {
    Notification,
    CaptureRequested,
}

impl DisplayChange {
    fn capture(self) -> bool {
        matches!(self, Self::CaptureRequested)
    }
}

#[derive(Debug, PartialEq, Eq)]
enum Relaunch {
    Now { capture: bool, cancel_picker: bool },
    AfterRecording,
}

fn relaunch_for(session: SessionKind, change: DisplayChange) -> Relaunch {
    match session {
        SessionKind::Recording => Relaunch::AfterRecording,
        SessionKind::Idle | SessionKind::Picking | SessionKind::Notice => Relaunch::Now {
            capture: change.capture(),
            cancel_picker: matches!(session, SessionKind::Picking),
        },
    }
}

enum Notice {
    Copied { size: Point },
    Saved { path: PathBuf },
    Recorded { clip: Clip },
    Failed(Cow<'static, str>),
}

struct FrozenShot {
    shot: Shot,
    pixels: Pixels,
}

impl FrozenShot {
    fn new(shot: Shot, rgba: Vec<u8>) -> Self {
        let pixels = Pixels::new();
        pixels.set(shot.size_px.0, shot.size_px.1, rgba);
        Self { shot, pixels }
    }

    fn render_crop(&self, rect: Rect, marks: &[Mark]) -> Option<(u32, u32, Vec<u8>)> {
        let (w, h, mut rgba) = self
            .pixels
            .with_rgba(|_, _, rgba| crop(&self.shot, rgba, rect))?;
        if !marks.is_empty() {
            burn(&mut rgba, rect, marks, STROKE_PT * self.shot.scale as f32);
        }
        Some((w, h, rgba))
    }
}

enum Selection {
    None,
    Drawing {
        display: Display,
        anchor: Point,
        cursor: Point,
    },
    Selected {
        display: Display,
        rect: Rect,
    },
    Adjusting {
        display: Display,
        from: Rect,
        grab: Grab,
        start: Point,
        cursor: Point,
    },
    Marking {
        display: Display,
        rect: Rect,
        draft: Mark,
    },
}

impl Selection {
    fn display(&self) -> Option<Display> {
        match *self {
            Self::None => None,
            Self::Drawing { display, .. }
            | Self::Selected { display, .. }
            | Self::Adjusting { display, .. }
            | Self::Marking { display, .. } => Some(display),
        }
    }

    fn rectangle(&self, shot: &Shot) -> Option<Rect> {
        if self.display() != Some(shot.display) {
            return None;
        }
        match *self {
            Self::None => None,
            Self::Drawing { anchor, cursor, .. } => Some(Rect::between(anchor, cursor)),
            Self::Selected { rect, .. } | Self::Marking { rect, .. } => Some(rect),
            Self::Adjusting {
                from,
                grab,
                start,
                cursor,
                ..
            } => Some(from.adjusted(grab, offset(start, cursor), shot.size_px)),
        }
    }
}

fn hit_slop(shot: &Shot) -> u32 {
    (6.0 * shot.scale).round() as u32
}

fn offset(start: Point, end: Point) -> (i32, i32) {
    (end.0 as i32 - start.0 as i32, end.1 as i32 - start.1 as i32)
}

fn grab_cursor(grab: Grab) -> Cursor {
    use Edges::*;
    match grab {
        Grab::Move => Cursor::Move,
        Grab::Resize(Left | Right) => Cursor::ResizeEw,
        Grab::Resize(Top | Bottom) => Cursor::ResizeNs,
        Grab::Resize(TopLeft | BottomRight) => Cursor::ResizeNwse,
        Grab::Resize(TopRight | BottomLeft) => Cursor::ResizeNesw,
    }
}

impl Desktop {
    pub fn capture_action(&mut self, tx: &mut Tx) {
        if self.relaunching {
            return;
        }
        match self.session {
            Session::Idle => self.begin(),
            Session::Picking { .. } => {}
            Session::Recording { .. } => self.stop_recording(tx),
            Session::Notice { .. } => {
                if self.relaunch_after_recording.is_some() {
                    self.relaunch_after_recording = Some(DisplayChange::CaptureRequested);
                    return;
                }
                self.dismiss_notice();
                self.begin();
            }
        }
    }

    pub fn displays_changed(&mut self) {
        if self.relaunch_after_recording.is_none() {
            self.handle_display_change(DisplayChange::Notification);
        }
    }

    fn handle_display_change(&mut self, change: DisplayChange) -> bool {
        match relaunch_for(self.session.kind(), change) {
            Relaunch::Now {
                capture,
                cancel_picker,
            } => {
                if cancel_picker {
                    self.release_picker();
                }
                self.relaunch(capture)
            }
            Relaunch::AfterRecording => {
                self.relaunch_after_recording = Some(change);
                true
            }
        }
    }

    fn finish_deferred_relaunch(&mut self) {
        if matches!(self.session, Session::Idle)
            && let Some(change) = self.relaunch_after_recording.take()
            && !self.handle_display_change(change)
            && change.capture()
        {
            self.capture_failed();
        }
    }

    fn relaunch(&mut self, capture: bool) -> bool {
        if self.relaunching {
            return true;
        }
        let Some(app) = &self.app else {
            return false;
        };
        if let Err(error) = crate::spawn_handoff(capture) {
            crate::log::log!("Aperture could not relaunch after a display change: {error}");
            return false;
        }
        self.relaunching = true;
        crate::log::log!("Aperture displays changed; relaunching");
        app.quit();
        true
    }

    fn begin(&mut self) {
        let result = std::panic::catch_unwind(capture)
            .unwrap_or_else(|_| Err(std::io::Error::other("capture panicked").into()));
        let shots = match result {
            Ok(shots) => shots,
            Err(error) => {
                crate::log::log!("Aperture capture failed: {error}");
                self.capture_failed();
                return;
            }
        };
        if shots.is_empty()
            || shots.len() != self.surfaces.len()
            || shots.iter().any(|(shot, _)| {
                !self.surfaces.iter().any(|surface| {
                    surface.display == shot.display
                        && surface.origin_px == shot.origin_px
                        && surface.size_px == shot.size_px
                        && surface.scale as f32 == shot.scale as f32
                })
            })
        {
            crate::log::log!("Aperture frozen displays no longer match the picker");
            if !self.handle_display_change(DisplayChange::CaptureRequested) {
                self.capture_failed();
            }
            return;
        }
        for (shot, _) in &shots {
            crate::log::log!(
                "Aperture froze display {} at {:?}, {}x{} pixels, scale {}",
                shot.display,
                shot.origin_px,
                shot.size_px.0,
                shot.size_px.1,
                shot.scale
            );
        }
        let shortcuts = self.register_commands();
        self.session = Session::Picking {
            shots: shots
                .into_iter()
                .map(|(shot, rgba)| FrozenShot::new(shot, rgba))
                .collect(),
            selection: Selection::None,
            marks: Vec::new(),
            tool: None,
            swatch: Swatch::default(),
            shortcuts,
        };
        for surface in &self.surfaces {
            surface.overlay.update(|_, tx| tx.instant());
            surface.overlay.show();
        }
        if let Some(first) = self.surfaces.first() {
            first.overlay.request_keys();
        }
    }

    fn capture_failed(&mut self) {
        let mut cursor = POINT::default();
        let surface = if unsafe { GetCursorPos(&mut cursor) } != 0 {
            let display = unsafe { MonitorFromPoint(cursor, MONITOR_DEFAULTTONULL) } as Display;
            self.surfaces
                .iter()
                .find(|surface| surface.display == display)
        } else {
            None
        };
        if let Some(surface) = surface.or_else(|| self.surfaces.first()) {
            self.show_notice(
                Region::centered(surface),
                Notice::Failed("Capture failed".into()),
            );
        }
    }

    /// Leaves `Picking`: frees its shortcuts and frozen frames and hides the picker overlays.
    fn release_picker(&mut self) -> bool {
        if !matches!(self.session, Session::Picking { .. }) {
            return false;
        }
        let Session::Picking {
            shots, shortcuts, ..
        } = std::mem::take(&mut self.session)
        else {
            unreachable!();
        };
        if let Some(app) = &self.app {
            for id in shortcuts {
                if let Err(error) = app.unregister_shortcut(id) {
                    crate::log::log!("Aperture shortcut release failed: {error}");
                }
            }
        }
        for frame in shots {
            frame.pixels.set(0, 0, Vec::new());
        }
        for surface in &self.surfaces {
            surface.overlay.hide();
        }
        true
    }
}

#[cfg(test)]
mod relaunch_tests {
    use super::{DisplayChange, Relaunch, SessionKind, relaunch_for};

    #[test]
    fn decides_when_to_relaunch_for_every_session_and_change() {
        for (session, cancel_picker) in [
            (SessionKind::Idle, false),
            (SessionKind::Picking, true),
            (SessionKind::Notice, false),
        ] {
            for (change, capture) in [
                (DisplayChange::Notification, false),
                (DisplayChange::CaptureRequested, true),
            ] {
                assert_eq!(
                    relaunch_for(session, change),
                    Relaunch::Now {
                        capture,
                        cancel_picker
                    },
                    "{session:?} on {change:?}"
                );
            }
        }
        for change in [DisplayChange::Notification, DisplayChange::CaptureRequested] {
            assert_eq!(
                relaunch_for(SessionKind::Recording, change),
                Relaunch::AfterRecording
            );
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
        shots: vec![FrozenShot::new(
            Shot {
                display: picker.display,
                origin_px: (0, 0),
                size_px: SCENE_SIZE,
                scale: 1.0,
            },
            rgba,
        )],
        shortcuts: Vec::new(),
        marks: Vec::new(),
        tool: None,
        swatch: Swatch::default(),
        selection: rect.map_or(Selection::None, |rect| Selection::Selected {
            display: picker.display,
            rect,
        }),
    };
}

pub fn sample_annotated(picker: &mut Picker) {
    use crate::annotate::Stroke;

    sample(picker, Some(Rect::between((128, 107), (476, 296))));
    if let Session::Picking { marks, tool, .. } = &mut picker.desktop.borrow_mut().session {
        *tool = Some(Tool::Pen);
        marks.extend(
            [
                Stroke::Box((162, 135), (257, 210)),
                Stroke::Arrow((291, 186), (415, 137)),
                Stroke::Line((302, 213), (427, 245)),
                Stroke::Pen(vec![
                    (175, 257),
                    (188, 246),
                    (199, 242),
                    (210, 245),
                    (224, 259),
                    (235, 263),
                    (246, 258),
                    (260, 244),
                    (270, 241),
                    (281, 247),
                ]),
            ]
            .map(|shape| Mark {
                shape,
                color: Swatch::Red,
            }),
        );
    }
}

pub fn idle_view(_: &State, _: &mut Cx<State>) -> El {
    el()
}

pub fn view(picker: &Picker, _: &mut Cx<Picker>) -> El {
    #[cfg(feature = "tooling")]
    if let Some(preview) = &picker.preview {
        return preview.view();
    }
    let desktop = picker.desktop.borrow();
    let Session::Picking {
        shots,
        selection,
        marks,
        tool,
        swatch,
        ..
    } = &desktop.session
    else {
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
        .cursor(match *selection {
            Selection::Adjusting { display, grab, .. } if display == picker.display => {
                grab_cursor(grab)
            }
            _ => Cursor::Crosshair,
        })
        .pixels(&frame.pixels)
        .on_drag(drag);
    match selection.rectangle(&frame.shot) {
        Some(rect) if rect.size().0 > 0 && rect.size().1 > 0 => {
            let draft = match selection {
                Selection::Marking { draft, .. } => Some(draft),
                _ => None,
            };
            let shape = mark_shape(&frame.shot, rect, marks.iter().chain(draft));
            reveal(root, &frame.shot, rect, selection, shape, *tool, *swatch)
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

pub fn recorder_view(picker: &Picker, _: &mut Cx<Picker>) -> El {
    recording::view(&picker.desktop.borrow().session, picker.display).unwrap_or_else(el)
}

fn shade() -> Color {
    Color::BLACK.alpha(0.52)
}

fn mark_shape<'a>(shot: &Shot, rect: Rect, marks: impl Iterator<Item = &'a Mark>) -> Shape {
    let logical = |[x, y]: [f32; 2]| {
        [
            ((f64::from(x) - f64::from(rect.min.0)) / shot.scale) as f32,
            ((f64::from(y) - f64::from(rect.min.1)) / shot.scale) as f32,
        ]
    };
    let mut shape = Shape::new();
    for mark in marks {
        let color = swatch_color(mark.color);
        for item in primitives(mark, STROKE_PT * shot.scale as f32) {
            shape = match item {
                Primitive::Polyline {
                    points,
                    closed,
                    cap,
                } => shape.stroke_with(
                    points.into_iter().map(logical).collect::<Vec<_>>(),
                    closed,
                    STROKE_PT,
                    match cap {
                        Cap::Round => LineCap::Round,
                        Cap::Butt => LineCap::Butt,
                    },
                    color,
                ),
                Primitive::Polygon(points) => shape.fill(points.map(logical), color),
            };
        }
    }
    shape
}

fn swatch_color(swatch: Swatch) -> Color {
    let [r, g, b] = swatch
        .rgb()
        .map(|channel| rune::color::srgb_decode(f32::from(channel) / 255.0));
    Color { r, g, b, a: 1.0 }
}

fn reveal(
    mut root: El,
    shot: &Shot,
    rect: Rect,
    selection: &Selection,
    shape: Shape,
    tool: Option<Tool>,
    swatch: Swatch,
) -> El {
    let logical = |px: u32| (f64::from(px) / shot.scale) as f32;
    let (x1, y1) = (logical(rect.min.0), logical(rect.min.1));
    let (x2, y2) = (logical(rect.max.0), logical(rect.max.1));
    let (sw, sh) = (logical(shot.size_px.0), logical(shot.size_px.1));
    let toolbar = matches!(
        selection,
        Selection::Selected { .. } | Selection::Marking { .. }
    )
    .then(|| Toolbar::new([x1, y1, x2, y2], (sw, sh)));
    for (key, x, y, w, h) in [
        ("top", 0.0, 0.0, sw, y1),
        ("bottom", 0.0, y2, sw, sh - y2),
        ("left", 0.0, y1, x1, y2 - y1),
        ("right", x2, y1, sw - x2, y2 - y1),
    ] {
        root = root.child(el().key(key).absolute(x, y).size(w, h).fill(shade()));
    }
    if !shape.is_empty() {
        root = root.child(
            canvas(shape)
                .key("marks")
                .absolute(x1, y1)
                .size(x2 - x1, y2 - y1)
                .clip_rounded(0.0),
        );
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
    let label_y = toolbar.as_ref().map_or(label_y, |bar| {
        bar.label_y([label_x, label_y, label_w, label_h], sh)
    });
    root = root
        .child(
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
        );
    if tool.is_none() && !matches!(selection, Selection::Drawing { .. }) {
        root = handles(root, shot, rect, [x1, y1, x2, y2], (sw, sh));
    }
    if let Some(toolbar) = toolbar {
        root = root.child(toolbar.view(tool, swatch));
    }
    root
}

fn handles(
    mut root: El,
    shot: &Shot,
    rect: Rect,
    [x1, y1, x2, y2]: [f32; 4],
    (sw, sh): (f32, f32),
) -> El {
    let stroke = (1.0 / shot.scale) as f32;
    let handle_x = [x1, (x1 + x2) / 2.0, x2];
    let handle_y = [y1, (y1 + y2) / 2.0, y2];
    let handle = 6.0_f32.min(sw).min(sh);
    let (columns, rows) = rect.grab_bands(hit_slop(shot));
    let logical_cut = |cut: i64, limit: f32| {
        let rounding_boundary_px = cut as f64 - 0.5;
        ((rounding_boundary_px / shot.scale) as f32).clamp(0.0, limit)
    };
    let columns = columns.map(|cut| logical_cut(cut, sw));
    let rows = rows.map(|cut| logical_cut(cut, sh));
    for (row, grabs) in Grab::GRID.into_iter().enumerate() {
        let height = rows[row + 1] - rows[row];
        for (col, grab) in grabs.into_iter().enumerate() {
            if matches!(grab, Grab::Resize(_)) {
                let x = (handle_x[col] - handle / 2.0).clamp(0.0, sw - handle);
                let y = (handle_y[row] - handle / 2.0).clamp(0.0, sh - handle);
                root = root.child(
                    el().key(format!("handle-{row}-{col}"))
                        .absolute(x, y)
                        .size(handle, handle)
                        .fill(Color::WHITE)
                        .border(stroke, Color::BLACK),
                );
            }
            let width = columns[col + 1] - columns[col];
            if width > 0.0 && height > 0.0 {
                root = root.child(
                    el().key(format!("grab-{row}-{col}"))
                        .absolute(columns[col], rows[row])
                        .size(width, height)
                        .hit()
                        .cursor(grab_cursor(grab)),
                );
            }
        }
    }
    root
}

fn drag(picker: &mut Picker, drag: &mut Drag, tx: &mut Tx) {
    let display = picker.display;
    let mut desktop = picker.desktop.borrow_mut();
    let Session::Picking {
        shots,
        selection,
        marks,
        tool,
        swatch,
        ..
    } = &mut desktop.session
    else {
        return;
    };
    let Some(frame) = shots.iter().find(|frame| frame.shot.display == display) else {
        return;
    };
    let [x, y] = drag.window_point();
    let cursor = frame.shot.to_pixels((x, y));
    if let Some(tool) = *tool {
        match (drag.phase, &mut *selection) {
            (
                Phase::Down,
                Selection::Selected {
                    display: owner,
                    rect,
                },
            ) if *owner == display => {
                *selection = Selection::Marking {
                    display,
                    rect: *rect,
                    draft: Mark::start(tool, *swatch, cursor),
                };
            }
            (
                Phase::Move,
                Selection::Marking {
                    display: owner,
                    draft,
                    ..
                },
            ) if *owner == display => {
                draft.extend(cursor);
            }
            (
                Phase::Up,
                Selection::Marking {
                    display: owner,
                    rect,
                    ..
                },
            ) if *owner == display => {
                let selected = Selection::Selected {
                    display,
                    rect: *rect,
                };
                if let Selection::Marking { mut draft, .. } = std::mem::replace(selection, selected)
                    && !drag.cancelled()
                {
                    draft.extend(cursor);
                    if draft.is_visible() {
                        marks.push(draft);
                    }
                }
            }
            _ => return,
        }
        tx.instant();
        return;
    }
    let previous_display = selection.display();
    *selection = match (drag.phase, &*selection) {
        (Phase::Down, current) => {
            let grab = match current {
                Selection::Selected {
                    display: owner,
                    rect,
                } if *owner == display => {
                    rect.grab_at(cursor, hit_slop(&frame.shot))
                        .map(|grab| Selection::Adjusting {
                            display,
                            from: *rect,
                            grab,
                            start: cursor,
                            cursor,
                        })
                }
                _ => None,
            };
            grab.unwrap_or(Selection::Drawing {
                display,
                anchor: cursor,
                cursor,
            })
        }
        (
            Phase::Move,
            Selection::Drawing {
                display: owner,
                anchor,
                ..
            },
        ) if *owner == display => Selection::Drawing {
            display,
            anchor: *anchor,
            cursor,
        },
        (
            Phase::Up,
            Selection::Drawing {
                display: owner,
                anchor,
                ..
            },
        ) if *owner == display => {
            let rect = Rect::between(*anchor, cursor);
            if drag.cancelled() || rect.size().0 == 0 || rect.size().1 == 0 {
                Selection::None
            } else {
                Selection::Selected { display, rect }
            }
        }
        (
            Phase::Move | Phase::Up,
            Selection::Adjusting {
                display: owner,
                from,
                grab,
                start,
                cursor: last,
            },
        ) if *owner == display => {
            let next = from.try_adjusted(*grab, offset(*start, cursor), frame.shot.size_px);
            if drag.phase == Phase::Up {
                let rect = if drag.cancelled() {
                    *from
                } else {
                    next.unwrap_or_else(|| {
                        from.adjusted(*grab, offset(*start, *last), frame.shot.size_px)
                    })
                };
                Selection::Selected { display, rect }
            } else if next.is_some() {
                Selection::Adjusting {
                    display,
                    from: *from,
                    grab: *grab,
                    start: *start,
                    cursor,
                }
            } else {
                return;
            }
        }
        _ => return,
    };
    if selection.display() != previous_display {
        marks.clear();
    }
    tx.instant();
    if let Some(other) = desktop
        .surfaces
        .iter()
        .find(|surface| Some(surface.display) == previous_display && surface.display != display)
    {
        other.overlay.update(|_, tx| tx.instant());
    }
}

#[derive(Clone, Copy)]
enum Command {
    Cancel,
    Copy,
    Save,
    Record,
    Tool(Tool),
    CycleColor,
    Undo,
    Nudge(Grab, (i32, i32)),
}

const ARROWS: [(Key, &str, &str, (i32, i32)); 4] = [
    (Key::Left, "left", "shift+left", (-1, 0)),
    (Key::Right, "right", "shift+right", (1, 0)),
    (Key::Up, "up", "shift+up", (0, -1)),
    (Key::Down, "down", "shift+down", (0, 1)),
];

impl Command {
    fn arrow(delta: (i32, i32), shift: bool) -> Self {
        let grab = if !shift {
            Grab::Move
        } else if delta.0 != 0 {
            Grab::Resize(Edges::Right)
        } else {
            Grab::Resize(Edges::Bottom)
        };
        Self::Nudge(grab, delta)
    }
}

impl Desktop {
    fn register_commands(&self) -> Vec<rune::ShortcutId> {
        let Some(app) = &self.app else {
            return Vec::new();
        };
        [
            ("escape", Command::Cancel),
            ("enter", Command::Copy),
            ("ctrl+c", Command::Copy),
            ("ctrl+s", Command::Save),
            ("r", Command::Record),
            ("ctrl+z", Command::Undo),
        ]
        .into_iter()
        .chain(ARROWS.into_iter().flat_map(|(_, plain, shifted, delta)| {
            [
                (plain, Command::arrow(delta, false)),
                (shifted, Command::arrow(delta, true)),
            ]
        }))
        .filter_map(|(chord, command)| {
            match app.register_shortcut(chord.parse().expect("valid shortcut"), move |state, tx| {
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

    fn command(&mut self, command: Command, tx: &mut Tx) {
        if matches!(command, Command::Cancel) {
            self.release_picker();
            self.show_next_notice();
            return;
        }
        let Session::Picking {
            shots,
            selection: Selection::Selected { display, rect },
            marks,
            tool,
            swatch,
            ..
        } = &mut self.session
        else {
            return;
        };
        let Some(frame) = shots.iter().find(|frame| frame.shot.display == *display) else {
            return;
        };
        match command {
            Command::Tool(chosen) => *tool = (*tool != Some(chosen)).then_some(chosen),
            Command::CycleColor => *swatch = swatch.next(),
            Command::Undo => {
                marks.pop();
            }
            Command::Nudge(grab, delta) => {
                if tool.is_some() {
                    return;
                }
                *rect = rect.adjusted(grab, delta, frame.shot.size_px);
            }
            Command::Copy | Command::Save => {
                let region = Region::new(&frame.shot, *rect);
                let Some((w, h, rgba)) = frame.render_crop(*rect, marks) else {
                    let action = if matches!(command, Command::Save) {
                        "Save"
                    } else {
                        "Copy"
                    };
                    crate::log::log!(
                        "Aperture {} failed: could not crop the selection",
                        action.to_lowercase()
                    );
                    self.release_picker();
                    self.show_notice(region, Notice::Failed(format!("{action} failed").into()));
                    return;
                };
                self.export(command, region, (w, h), rgba, tx);
                return;
            }
            Command::Record => {
                let rect = *rect;
                let region = Region::new(&frame.shot, rect);
                self.start_recording(region, rect);
                return;
            }
            Command::Cancel => unreachable!(),
        }
        if let Some(surface) = self
            .surfaces
            .iter()
            .find(|surface| surface.display == *display)
        {
            surface.overlay.update(|_, tx| tx.instant());
        }
    }

    fn export(
        &mut self,
        command: Command,
        region: Region,
        (w, h): Point,
        rgba: Vec<u8>,
        tx: &mut Tx,
    ) {
        self.release_picker();
        self.show_next_notice();
        if matches!(command, Command::Save) {
            if let Some(app) = self.app.clone() {
                let worker = std::thread::Builder::new().spawn(move || {
                    let notice = match save_png((w, h), &rgba) {
                        Ok(path) => {
                            crate::log::log!("Aperture saved {}", path.display());
                            Notice::Saved { path }
                        }
                        Err(error) => {
                            crate::log::log!("Aperture save failed: {error}");
                            Notice::Failed("Save failed".into())
                        }
                    };
                    app.update(move |state, _| state.borrow_mut().show_notice(region, notice));
                });
                if let Err(error) = worker {
                    crate::log::log!("Aperture save failed: {error}");
                    self.show_notice(region, Notice::Failed("Save failed".into()));
                }
            }
        } else {
            let cache = ImageCache::new(std::sync::Arc::new(|| {}));
            let image = cache.rgba(w, h, rgba);
            match image.wait() {
                Ok(_) => {
                    tx.copy_image_then(&image, move |state: &mut State, result, _| {
                        let notice = match result {
                            Ok(()) => {
                                crate::log::log!("Aperture copied {w}x{h}");
                                Notice::Copied { size: (w, h) }
                            }
                            Err(error) => {
                                crate::log::log!("Aperture copy failed: {error}");
                                Notice::Failed("Copy failed".into())
                            }
                        };
                        state.borrow_mut().show_notice(region, notice);
                    });
                }
                Err(error) => {
                    crate::log::log!("Aperture copy failed: {error}");
                    self.show_notice(region, Notice::Failed("Copy failed".into()));
                }
            }
        }
    }
}

pub fn key(picker: &mut Picker, event: &KeyEvent, _: &mut Tx) -> bool {
    if !matches!(picker.desktop.borrow().session, Session::Picking { .. }) {
        return false;
    }
    let command = match &event.key {
        Key::Escape => Command::Cancel,
        Key::Enter
            if !(event.mods.cmd || event.mods.ctrl || event.mods.alt || event.mods.shift) =>
        {
            Command::Copy
        }
        Key::Command('c') if !event.mods.shift && !event.mods.alt => Command::Copy,
        Key::Command('s') if !event.mods.shift && !event.mods.alt => Command::Save,
        Key::Command('z') if !event.mods.shift && !event.mods.alt => Command::Undo,
        Key::Text(key)
            if key.eq_ignore_ascii_case("r")
                && !(event.mods.cmd || event.mods.ctrl || event.mods.alt || event.mods.shift) =>
        {
            Command::Record
        }
        _ if !(event.mods.cmd || event.mods.ctrl || event.mods.alt) => {
            let Some((_, _, _, delta)) = ARROWS.into_iter().find(|(key, ..)| *key == event.key)
            else {
                return false;
            };
            Command::arrow(delta, event.mods.shift)
        }
        _ => return false,
    };
    picker.command(command);
    true
}

impl Picker {
    fn command(&self, command: Command) {
        if let Some(app) = &self.desktop.borrow().app {
            app.update(move |state, tx| state.borrow_mut().command(command, tx));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn undo_restores_only_the_last_mark_from_the_same_frozen_frame() {
        let mut picker = Picker::default();
        sample_annotated(&mut picker);
        let mut desktop = picker.desktop.borrow_mut();
        let render = |desktop: &Desktop, with_marks| {
            let Session::Picking {
                shots,
                selection,
                marks,
                ..
            } = &desktop.session
            else {
                panic!("expected a frozen frame");
            };
            let frame = &shots[0];
            let rect = selection.rectangle(&frame.shot).unwrap();
            let (w, _, rgba) = frame
                .render_crop(rect, if with_marks { marks } else { &[] })
                .unwrap();
            [(162, 150), (307, 180), (318, 217), (175, 257)].map(|(x, y)| {
                let offset = ((y - rect.min.1) * w + x - rect.min.0) as usize * 4;
                let pixel: [u8; 4] = rgba[offset..offset + 4].try_into().unwrap();
                pixel
            })
        };
        let unmarked = render(&desktop, false);
        let original = render(&desktop, true);
        for (background, marked) in unmarked.into_iter().zip(original) {
            assert_ne!(background, marked);
        }

        desktop.command(Command::Undo, &mut Tx::default());
        assert_eq!(
            render(&desktop, true),
            [original[0], original[1], original[2], unmarked[3]]
        );
    }
}
