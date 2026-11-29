pub(crate) mod keys;
mod recording;
pub(crate) mod toolbar;

use std::borrow::Cow;
use std::cell::RefCell;
use std::collections::VecDeque;
use std::path::PathBuf;
use std::rc::Rc;
use std::time::Instant;

use rune::{
    Color, Cursor, Cx, Drag, El, ImageCache, LineCap, OverlayHandle, Phase, Pixels, Shape, Tx,
    canvas, el, text,
};
use windows_sys::Win32::Foundation::POINT;
use windows_sys::Win32::Graphics::Gdi::{MONITOR_DEFAULTTONULL, MonitorFromPoint};
use windows_sys::Win32::UI::WindowsAndMessaging::{GetCursorPos, GetPhysicalCursorPos};

use crate::annotate::{
    Cap, Mark, Primitive, STROKE_PT, Swatch, Tool, burn, pixelate_blocks, primitives,
    redaction_block_px,
};
use crate::features::{Feature, Features};
use crate::io::{capture, save_png};
use crate::ocr;
use crate::record::{Clip, Format, Recorder};
use crate::shot::{Display, Edges, Grab, Point, Rect, Shot, crop};
use crate::snap::{self, SnapTarget};
use recording::Region;
use toolbar::Toolbar;

use keys::Command;
use keys::Keymap;
pub use keys::key;
pub use recording::poll;
#[cfg(feature = "tooling")]
pub use recording::{sample_recorded, sample_recording, sample_text_copied, sample_text_reading};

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
    next_text_read_id: u64,
    pub surfaces: Vec<Surface>,
    pub tray: Option<rune::Tray>,
    pub(crate) startup: crate::autostart::Startup,
    pub(crate) toggle_startup: Option<std::sync::mpsc::Sender<()>>,
    pub app: Option<rune::AppHandle<State>>,
    pub(crate) settings_window: Option<rune::AppHandle<crate::settings::Settings>>,
    pub hotkeys: [crate::hotkey::Binding; 2],
}

#[derive(Default)]
enum Session {
    #[default]
    Idle,
    Picking {
        shots: Vec<FrozenShot>,
        selection: Selection,
        mode: Mode,
        annotations: Annotations,
        config: PickerConfig,
        shortcuts: Vec<rune::ShortcutId>,
    },
    Recording {
        region: Region,
        recorder: Recorder,
    },
    Notice {
        region: Region,
        notice: Notice,
        expires: Option<Instant>,
    },
}

#[derive(Default)]
struct PickerConfig {
    features: Features,
    keymap: Keymap,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) enum Mode {
    #[default]
    Screenshot,
    Gif,
    Video,
    Text,
}

impl Mode {
    fn cycle(self, backwards: bool, features: Features) -> Self {
        let mut next = self.step(backwards);
        while !features.allows(Feature::for_mode(next)) {
            next = next.step(backwards);
        }
        next
    }

    fn step(self, backwards: bool) -> Self {
        match (self, backwards) {
            (Self::Screenshot, false) | (Self::Video, true) => Self::Gif,
            (Self::Gif, false) | (Self::Text, true) => Self::Video,
            (Self::Video, false) | (Self::Screenshot, true) => Self::Text,
            (Self::Text, false) | (Self::Gif, true) => Self::Screenshot,
        }
    }

    fn primary(self) -> Command {
        match self {
            Self::Screenshot | Self::Text => Command::Copy,
            Self::Gif => Command::Record(Format::Gif),
            Self::Video => Command::Record(Format::Mp4),
        }
    }
}

#[derive(Default)]
struct Annotations {
    marks: Vec<Mark>,
    redo: Vec<Mark>,
    tool: Option<Tool>,
    swatch: Swatch,
}

impl Annotations {
    fn add(&mut self, mark: Mark) {
        self.marks.push(mark);
        self.redo.clear();
    }

    fn undo(&mut self) {
        if let Some(mark) = self.marks.pop() {
            self.redo.push(mark);
        }
    }

    fn redo(&mut self) {
        if let Some(mark) = self.redo.pop() {
            self.marks.push(mark);
        }
    }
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

#[derive(Clone, Copy, PartialEq, Eq)]
struct TextReadId(u64);

#[derive(Clone, Copy)]
struct TextRead {
    id: TextReadId,
    region: Region,
}

enum Notice {
    Copied { size: Point },
    Saved { path: PathBuf },
    Recorded { clip: Clip },
    ReadingText(TextReadId),
    CopiedText { rows: usize },
    Failed(Cow<'static, str>),
}

struct FrozenShot {
    shot: Shot,
    pixels: Pixels,
    targets: Vec<SnapTarget>,
}

impl FrozenShot {
    fn new(shot: Shot, rgba: Vec<u8>, targets: Vec<SnapTarget>) -> Self {
        let pixels = Pixels::new();
        pixels.set(shot.size_px.0, shot.size_px.1, rgba);
        Self {
            shot,
            pixels,
            targets,
        }
    }

    fn display_rect(&self) -> Rect {
        Rect::between((0, 0), self.shot.size_px)
    }

    fn hovering(&self, point: Point) -> Selection {
        Selection::Hovering {
            display: self.shot.display,
            target: snap::target_at(&self.targets, self.display_rect(), point),
        }
    }

    fn render_crop(&self, rect: Rect, marks: &[Mark]) -> Option<(u32, u32, Vec<u8>)> {
        self.pixels.with_rgba(|_, _, base| {
            let (w, h, mut rgba) = crop(&self.shot, base, rect);
            if !marks.is_empty() {
                burn(base, &self.shot, &mut rgba, rect, marks);
            }
            (w, h, rgba)
        })
    }
}

enum Selection {
    None,
    Hovering {
        display: Display,
        target: Rect,
    },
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
    fn select_hovered(&mut self) {
        if let Self::Hovering { display, target } = *self {
            *self = Self::Selected {
                display,
                rect: target,
            };
        }
    }

    fn cancel_mark(&mut self) {
        if let Self::Marking { display, rect, .. } = *self {
            *self = Self::Selected { display, rect };
        }
    }

    fn display(&self) -> Option<Display> {
        match *self {
            Self::None => None,
            Self::Hovering { display, .. }
            | Self::Drawing { display, .. }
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
            Self::Hovering { target, .. } => Some(target),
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
    pub(crate) fn request_startup_toggle(&self) {
        if self
            .toggle_startup
            .as_ref()
            .is_none_or(|toggle| toggle.send(()).is_err())
        {
            crate::log::log!("Aperture Start with Windows is unavailable");
        }
    }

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
        let started = Instant::now();
        let windows = snap::enumerate();
        crate::log::log!(
            "Aperture enumerated {} windows in {} us",
            windows.len(),
            started.elapsed().as_micros()
        );
        let shots: Vec<_> = shots
            .into_iter()
            .map(|(shot, rgba)| {
                let targets = snap::for_display(&windows, &shot);
                FrozenShot::new(shot, rgba, targets)
            })
            .collect();
        let mut cursor = POINT::default();
        let selection = if unsafe { GetPhysicalCursorPos(&mut cursor) } != 0 {
            shots.iter().find_map(|frame| {
                let (left, top) = frame.shot.origin_px;
                let (x, y) = (cursor.x.checked_sub(left)?, cursor.y.checked_sub(top)?);
                let point = (u32::try_from(x).ok()?, u32::try_from(y).ok()?);
                let (width, height) = frame.shot.size_px;
                (point.0 < width && point.1 < height).then(|| frame.hovering(point))
            })
        } else {
            None
        };
        let prefs = rune::prefs::Prefs::open(crate::PREFS);
        let config = PickerConfig {
            features: Features::load(&prefs),
            keymap: Keymap::load(&prefs),
        };
        let shortcuts = self.register_commands(&config.keymap);
        self.session = Session::Picking {
            shots,
            selection: selection.unwrap_or(Selection::None),
            mode: Mode::default(),
            annotations: Annotations::default(),
            shortcuts,
            config,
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
            Vec::new(),
        )],
        shortcuts: Vec::new(),
        config: PickerConfig::default(),
        mode: Mode::default(),
        annotations: Annotations::default(),
        selection: rect.map_or(Selection::None, |rect| Selection::Selected {
            display: picker.display,
            rect,
        }),
    };
}

#[cfg(feature = "tooling")]
pub fn sample_reduced(picker: &mut Picker) {
    sample(picker, Some(Rect::between((128, 107), (476, 296))));
    if let Session::Picking { config, .. } = &mut picker.desktop.borrow_mut().session {
        let mut prefs = rune::prefs::Prefs::memory();
        for feature in [Feature::Gif, Feature::Video, Feature::Text, Feature::Redact] {
            config.features = config
                .features
                .set(&mut prefs, feature, false)
                .expect("in-memory preferences");
        }
    }
}

#[cfg(feature = "tooling")]
pub fn sample_text(picker: &mut Picker) {
    sample(picker, Some(Rect::between((128, 107), (476, 296))));
    picker
        .desktop
        .borrow_mut()
        .command(Command::SetMode(Mode::Text), &mut Tx::default());
}

pub fn sample_annotated(picker: &mut Picker) {
    use crate::annotate::Stroke;

    sample(picker, Some(Rect::between((128, 107), (476, 296))));
    if let Session::Picking { annotations, .. } = &mut picker.desktop.borrow_mut().session {
        annotations.tool = Some(Tool::Pen);
        annotations.marks.extend(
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
        mode,
        annotations,
        config,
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
        .on_key_preview(key)
        .on_pointer_move_local(|picker: &mut Picker, point, tx| {
            hover(picker, Some((point.x, point.y)), tx);
        })
        .on_hover_change(|picker: &mut Picker, inside, tx| {
            if inside {
                tx.live_only();
            } else {
                hover(picker, None, tx);
            }
        })
        .on_drag(drag);
    match selection.rectangle(&frame.shot) {
        Some(rect) if rect.size().0 > 0 && rect.size().1 > 0 => {
            reveal(root, frame, rect, selection, *mode, annotations, config)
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

fn mark_shape<'a>(
    base: &[u8],
    shot: &Shot,
    rect: Rect,
    marks: impl Iterator<Item = &'a Mark>,
) -> Shape {
    let logical = |[x, y]: [f32; 2]| {
        [
            ((f64::from(x) - f64::from(rect.min.0)) / shot.scale) as f32,
            ((f64::from(y) - f64::from(rect.min.1)) / shot.scale) as f32,
        ]
    };
    let mut shape = Shape::new();
    for mark in marks {
        if let Some(area) = mark.redaction(rect) {
            for (block, rgb) in
                pixelate_blocks(base, shot.size_px, area, redaction_block_px(shot.scale))
            {
                let (x1, y1) = (block.min.0 as f32, block.min.1 as f32);
                let (x2, y2) = (block.max.0 as f32, block.max.1 as f32);
                shape = shape.fill(
                    [[x1, y1], [x2, y1], [x2, y2], [x1, y2]].map(logical),
                    rgb_color(rgb),
                );
            }
            continue;
        }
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

pub(crate) fn swatch_color(swatch: Swatch) -> Color {
    rgb_color(swatch.rgb())
}

fn rgb_color(rgb: [u8; 3]) -> Color {
    let [r, g, b] = rgb.map(|channel| rune::color::srgb_decode(f32::from(channel) / 255.0));
    Color { r, g, b, a: 1.0 }
}

fn reveal(
    mut root: El,
    frame: &FrozenShot,
    rect: Rect,
    selection: &Selection,
    mode: Mode,
    annotations: &Annotations,
    config: &PickerConfig,
) -> El {
    let shot = &frame.shot;
    let logical = |px: u32| (f64::from(px) / shot.scale) as f32;
    let (x1, y1) = (logical(rect.min.0), logical(rect.min.1));
    let (x2, y2) = (logical(rect.max.0), logical(rect.max.1));
    let (sw, sh) = (logical(shot.size_px.0), logical(shot.size_px.1));
    let toolbar = matches!(
        selection,
        Selection::Selected { .. } | Selection::Marking { .. }
    )
    .then(|| Toolbar::new([x1, y1, x2, y2], (sw, sh), mode, config.features));
    for (key, x, y, w, h) in [
        ("top", 0.0, 0.0, sw, y1),
        ("bottom", 0.0, y2, sw, sh - y2),
        ("left", 0.0, y1, x1, y2 - y1),
        ("right", x2, y1, sw - x2, y2 - y1),
    ] {
        root = root.child(el().key(key).absolute(x, y).size(w, h).fill(shade()));
    }
    if mode == Mode::Screenshot {
        let draft = match selection {
            Selection::Marking { draft, .. } => Some(draft),
            _ => None,
        };
        let shape = frame
            .pixels
            .with_rgba(|_, _, base| {
                mark_shape(base, shot, rect, annotations.marks.iter().chain(draft))
            })
            .unwrap_or_default();
        if !shape.is_empty() {
            root = root.child(
                canvas(shape)
                    .key("marks")
                    .absolute(x1, y1)
                    .size(x2 - x1, y2 - y1)
                    .clip_rounded(0.0),
            );
        }
    }
    let stroke = logical(1);
    let (w, h) = rect.size();
    let (prefix, label_w): (&str, f32) = match selection {
        Selection::Hovering { .. } => {
            let on_desktop = rect == frame.display_rect()
                && !frame.targets.iter().any(|target| target.rect_px == rect);
            (if on_desktop { "Display " } else { "Window " }, 176.0)
        }
        _ => ("", 116.0),
    };
    let label_w = label_w.min(sw);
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
                    text(format!("{prefix}{w} \u{00d7} {h} px"))
                        .font(rune::tok::type_::LABEL)
                        .color(Color::WHITE),
                ),
        );
    if annotations.tool.is_none()
        && matches!(
            selection,
            Selection::Selected { .. } | Selection::Adjusting { .. }
        )
    {
        root = handles(root, shot, rect, [x1, y1, x2, y2], (sw, sh));
    }
    if let Some(toolbar) = toolbar {
        root = root.child(toolbar.view(annotations.tool, annotations.swatch, &config.keymap));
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

fn hover(picker: &mut Picker, point: Option<(f32, f32)>, tx: &mut Tx) {
    let display = picker.display;
    let mut desktop = picker.desktop.borrow_mut();
    let Session::Picking {
        shots, selection, ..
    } = &mut desktop.session
    else {
        return;
    };
    let next = match (point, &*selection) {
        (Some(point), Selection::None | Selection::Hovering { .. }) => shots
            .iter()
            .find(|frame| frame.shot.display == display)
            .map(|frame| frame.hovering(frame.shot.to_pixels(point))),
        (None, Selection::Hovering { display: owner, .. }) if *owner == display => {
            Some(Selection::None)
        }
        _ => None,
    };
    let Some(next) = next else {
        tx.live_only();
        return;
    };
    if let (
        Selection::Hovering {
            display: from,
            target: old,
        },
        Selection::Hovering {
            display: to,
            target: new,
        },
    ) = (&*selection, &next)
        && from == to
        && old == new
    {
        tx.live_only();
        return;
    }
    let previous = selection.display();
    *selection = next;
    tx.instant();
    desktop.redraw_other_picker(previous, display);
}

fn drag(picker: &mut Picker, drag: &mut Drag, tx: &mut Tx) {
    let display = picker.display;
    let mut desktop = picker.desktop.borrow_mut();
    let Session::Picking {
        shots,
        selection,
        annotations,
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
    if let Some(tool) = annotations.tool
        && matches!(selection, Selection::Selected { display: owner, .. } | Selection::Marking { display: owner, .. } if *owner == display)
    {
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
                    draft: Mark::start(tool, annotations.swatch, cursor),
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
                        annotations.add(draft);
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
        (Phase::Down, Selection::None | Selection::Hovering { .. }) => {
            drag.data = 1.0;
            frame.hovering(cursor)
        }
        (Phase::Move | Phase::Up, Selection::None | Selection::Hovering { .. })
            if drag.data != 0.0 =>
        {
            let anchor = frame.shot.to_pixels((x - drag.dx, y - drag.dy));
            let physical = |delta| (f64::from(delta) * frame.shot.scale).round();
            let past_slop = physical(drag.dx).hypot(physical(drag.dy)) >= 4.0;
            match drag.phase {
                Phase::Move if past_slop => Selection::Drawing {
                    display,
                    anchor,
                    cursor,
                },
                Phase::Up if drag.cancelled() => Selection::None,
                Phase::Up if !past_slop => {
                    let mut hovered = frame.hovering(anchor);
                    hovered.select_hovered();
                    hovered
                }
                Phase::Up => finish_drawing(display, anchor, cursor),
                _ => return,
            }
        }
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
            if drag.cancelled() {
                Selection::None
            } else {
                finish_drawing(display, *anchor, cursor)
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
        annotations.marks.clear();
        annotations.redo.clear();
    }
    tx.instant();
    desktop.redraw_other_picker(previous_display, display);
}

fn finish_drawing(display: Display, anchor: Point, cursor: Point) -> Selection {
    let rect = Rect::between(anchor, cursor);
    if rect.size().0 == 0 || rect.size().1 == 0 {
        Selection::None
    } else {
        Selection::Selected { display, rect }
    }
}

impl Desktop {
    fn redraw_other_picker(&self, previous: Option<Display>, display: Display) {
        if let Some(other) = self
            .surfaces
            .iter()
            .find(|surface| Some(surface.display) == previous && surface.display != display)
        {
            other.overlay.update(|_, tx| tx.instant());
        }
    }

    fn command(&mut self, command: Command, tx: &mut Tx) {
        self.command_with(command, tx, Self::start_recording, Self::read_text);
    }

    fn command_with(
        &mut self,
        command: Command,
        tx: &mut Tx,
        record: impl FnOnce(&mut Self, Region, Rect, Format),
        read: impl FnOnce(&Self, TextRead, Point, Vec<u8>),
    ) {
        let Session::Picking {
            shots,
            selection,
            mode,
            annotations,
            config,
            ..
        } = &mut self.session
        else {
            return;
        };
        let features = config.features;
        let command = match command {
            Command::Primary => mode.primary(),
            Command::CycleMode { backwards } => Command::SetMode(mode.cycle(backwards, features)),
            Command::Copy if !matches!(mode, Mode::Screenshot | Mode::Text) => return,
            Command::Save if *mode != Mode::Screenshot => return,
            command => command,
        };
        match command {
            Command::SetMode(chosen) if !features.allows(Feature::for_mode(chosen)) => return,
            Command::Tool(chosen) if !features.enabled(Feature::for_tool(chosen)) => return,
            Command::SetColor(_) | Command::CycleColor if !features.has_annotations() => return,
            Command::SetMode(chosen) => {
                if chosen == Mode::Text && *mode != chosen && self.app.is_some() {
                    ocr::Reader::shared().warm();
                }
                *mode = chosen;
                if chosen != Mode::Screenshot {
                    annotations.tool = None;
                    selection.cancel_mark();
                }
            }
            Command::Tool(chosen) => {
                *mode = Mode::Screenshot;
                annotations.tool = (annotations.tool != Some(chosen)).then_some(chosen);
                selection.cancel_mark();
            }
            Command::SetColor(color) => annotations.swatch = color,
            Command::CycleColor => annotations.swatch = annotations.swatch.next(),
            Command::Undo => annotations.undo(),
            Command::Redo => annotations.redo(),
            Command::SelectHovered => selection.select_hovered(),
            Command::Escape
                if !matches!(selection, Selection::Hovering { .. })
                    && annotations.tool.take().is_some() =>
            {
                selection.cancel_mark();
            }
            Command::Close | Command::Escape => {
                self.release_picker();
                self.show_next_notice();
                return;
            }
            Command::Nudge(..) | Command::Copy | Command::Save | Command::Record(_) => {
                let Selection::Selected { display, rect } = selection else {
                    return;
                };
                let Some(frame) = shots.iter().find(|frame| frame.shot.display == *display) else {
                    return;
                };
                match command {
                    Command::Nudge(grab, delta) if annotations.tool.is_none() => {
                        *rect = rect.adjusted(grab, delta, frame.shot.size_px);
                    }
                    Command::Nudge(..) => return,
                    Command::Copy | Command::Save => {
                        let region = Region::new(&frame.shot, *rect);
                        let reading = *mode == Mode::Text;
                        let marks = if reading { &[][..] } else { &annotations.marks };
                        let Some((w, h, rgba)) = frame.render_crop(*rect, marks) else {
                            let failure = if reading {
                                "Text copy failed"
                            } else if command == Command::Save {
                                "Save failed"
                            } else {
                                "Copy failed"
                            };
                            crate::log::log!(
                                "Aperture {}: could not crop the selection",
                                failure.to_lowercase()
                            );
                            self.release_picker();
                            self.show_notice(region, Notice::Failed(failure.into()));
                            return;
                        };
                        if reading {
                            self.release_picker();
                            let id = TextReadId(self.next_text_read_id);
                            self.next_text_read_id += 1;
                            self.show_notice_now(region, Notice::ReadingText(id));
                            let request = TextRead { id, region };
                            read(self, request, (w, h), rgba);
                        } else {
                            self.export(command, region, (w, h), rgba, tx);
                        }
                        return;
                    }
                    Command::Record(format) => {
                        let rect = *rect;
                        let region = Region::new(&frame.shot, rect);
                        record(self, region, rect, format);
                        return;
                    }
                    _ => unreachable!(),
                }
            }
            Command::Primary | Command::CycleMode { .. } => unreachable!(),
        }
        if let Some(surface) = self
            .surfaces
            .iter()
            .find(|surface| Some(surface.display) == selection.display())
        {
            surface.overlay.update(|_, tx| tx.instant());
        }
    }

    fn read_text(&self, request: TextRead, size: Point, rgba: Vec<u8>) {
        if let Some(app) = self.app.clone() {
            ocr::Reader::shared().read(size, rgba, move |result| {
                app.update(move |state, tx| {
                    state.borrow_mut().finish_text_read(request, result, tx);
                });
            });
        }
    }

    fn finish_text_read(
        &mut self,
        request: TextRead,
        result: Result<Vec<ocr::Line>, ocr::Error>,
        tx: &mut Tx,
    ) {
        let notice = match result {
            Ok(lines) => {
                let text = ocr::text(&lines);
                if text.is_empty() {
                    Notice::Failed("No text found".into())
                } else {
                    let rows = text.lines().count();
                    tx.copy(text);
                    Notice::CopiedText { rows }
                }
            }
            Err(error) => {
                crate::log::log!("Aperture text copy failed: {error}");
                Notice::Failed("Text copy failed".into())
            }
        };
        if matches!(
            &self.session,
            Session::Notice { notice: Notice::ReadingText(active), .. } if *active == request.id
        ) {
            self.show_notice_now(request.region, notice);
        } else {
            self.show_notice(request.region, notice);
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

#[cfg(test)]
mod tests {
    use rune::accesskit::{Role, Toggled};
    use rune::{Env, Key, KeyEvent, Runtime};

    use super::*;

    fn runtime(mut picker: Picker, init: impl FnOnce(&mut Picker)) -> Runtime<Picker> {
        init(&mut picker);
        let mut rt = Runtime::new(
            picker,
            |picker, cx| {
                if matches!(picker.desktop.borrow().session, Session::Notice { .. }) {
                    recorder_view(picker, cx)
                } else {
                    view(picker, cx)
                }
            },
            (SCENE_SIZE.0 as f32, SCENE_SIZE.1 as f32),
            Env {
                system_dark: true,
                scale: 1.0,
            },
        );
        rt.frame(0.0);
        rt
    }

    #[test]
    fn disabled_modes_and_tools_are_skipped() {
        let mut prefs = rune::prefs::Prefs::memory();
        prefs.set("feature_gif", &false).unwrap();
        prefs.set("feature_redact", &false).unwrap();
        let features = Features::load(&prefs);
        assert_eq!(Mode::Screenshot.cycle(false, features), Mode::Video);
        assert_eq!(Mode::Video.cycle(true, features), Mode::Screenshot);
        prefs.set("feature_video", &false).unwrap();
        let text_only = Features::load(&prefs);
        assert_eq!(Mode::Screenshot.cycle(false, text_only), Mode::Text);
        assert_eq!(Mode::Screenshot.cycle(true, text_only), Mode::Text);
        assert_eq!(Mode::Text.cycle(false, text_only), Mode::Screenshot);
        prefs.set("feature_text", &false).unwrap();
        assert_eq!(
            Mode::Screenshot.cycle(false, Features::load(&prefs)),
            Mode::Screenshot
        );

        let mut desktop = Desktop::default();
        let mut picker = Picker::default();
        sample(&mut picker, None);
        desktop.session = std::mem::take(&mut picker.desktop.borrow_mut().session);
        let Session::Picking { config, .. } = &mut desktop.session else {
            panic!("expected a picker session");
        };
        config.features = features;
        let mut tx = Tx::default();
        desktop.command(Command::SetMode(Mode::Gif), &mut tx);
        desktop.command(Command::Tool(Tool::Redact), &mut tx);
        let Session::Picking {
            mode, annotations, ..
        } = &desktop.session
        else {
            panic!("expected a picker session");
        };
        assert_eq!(*mode, Mode::Screenshot);
        assert_eq!(annotations.tool, None);
    }

    fn run(rt: &mut Runtime<Picker>, command: Command) {
        rt.update(|picker, tx| picker.desktop.borrow_mut().command(command, tx));
        rt.frame(1.0);
    }

    fn hover_fixture() -> (Runtime<Picker>, Rect) {
        let rect = Rect::between((30, 30), (200, 150));
        let mut rt = runtime(Picker::default(), |picker| {
            sample(picker, None);
            if let Session::Picking { shots, .. } = &mut picker.desktop.borrow_mut().session {
                shots[0].targets.push(SnapTarget { rect_px: rect });
            }
        });
        rt.pointer_move(100.0, 80.0);
        rt.frame(0.1);
        assert!(rt.find("selection").is_some());
        assert!(rt.find("toolbar").is_none());
        (rt, rect)
    }

    #[test]
    fn sub_four_pixel_click_selects_the_hovered_window() {
        let (mut rt, expected) = hover_fixture();
        rt.pointer_down(100.0, 80.0);
        rt.frame(0.2);
        rt.pointer_move(103.0, 80.0);
        rt.frame(0.3);
        rt.pointer_up(103.0, 80.0);
        rt.frame(0.4);
        assert!(matches!(
            rt.state.desktop.borrow().session,
            Session::Picking { selection: Selection::Selected { rect, .. }, .. } if rect == expected
        ));
    }

    #[test]
    fn four_pixel_drag_draws_from_the_press_even_if_it_returns_under_the_threshold() {
        let (mut rt, _) = hover_fixture();
        rt.pointer_down(100.0, 80.0);
        rt.frame(0.2);
        rt.pointer_move(104.0, 80.0);
        rt.frame(0.3);
        assert!(matches!(
            rt.state.desktop.borrow().session,
            Session::Picking {
                selection: Selection::Drawing {
                    anchor: (100, 80),
                    cursor: (104, 80),
                    ..
                },
                ..
            }
        ));
        rt.pointer_up(102.0, 82.0);
        rt.frame(0.4);
        assert!(matches!(
            rt.state.desktop.borrow().session,
            Session::Picking { selection: Selection::Selected { rect, .. }, .. }
                if rect == Rect::between((100, 80), (102, 82))
        ));
    }

    #[test]
    fn escape_closes_the_picker_while_hovering() {
        let (mut rt, _) = hover_fixture();
        run(&mut rt, Command::Escape);
        assert!(rt.find("picker").is_none());
    }

    #[test]
    fn undo_redo_and_new_marks_change_the_exported_pixels() {
        let mut rt = runtime(Picker::default(), sample_annotated);
        let render = |rt: &Runtime<Picker>, with_marks| {
            let desktop = rt.state.desktop.borrow();
            let Session::Picking {
                shots,
                selection,
                annotations,
                ..
            } = &desktop.session
            else {
                panic!("expected a frozen frame");
            };
            let frame = &shots[0];
            let rect = selection.rectangle(&frame.shot).unwrap();
            let (w, _, rgba) = frame
                .render_crop(rect, if with_marks { &annotations.marks } else { &[] })
                .unwrap();
            [(162, 150), (307, 180), (318, 217), (175, 257), (350, 270)].map(|(x, y)| {
                let offset = ((y - rect.min.1) * w + x - rect.min.0) as usize * 4;
                let pixel: [u8; 4] = rgba[offset..offset + 4].try_into().unwrap();
                pixel
            })
        };
        let unmarked = render(&rt, false);
        let original = render(&rt, true);
        for (background, marked) in unmarked.into_iter().zip(original).take(4) {
            assert_ne!(background, marked);
        }

        run(&mut rt, Command::Undo);
        let undone = [
            original[0],
            original[1],
            original[2],
            unmarked[3],
            unmarked[4],
        ];
        assert_eq!(render(&rt, true), undone);
        run(&mut rt, Command::Redo);
        assert_eq!(render(&rt, true), original);

        run(&mut rt, Command::Undo);
        run(&mut rt, Command::SetColor(Swatch::Green));
        rt.pointer_down(340.0, 270.0);
        rt.pointer_move(350.0, 270.0);
        rt.pointer_up(360.0, 270.0);
        rt.frame(1.0);
        run(&mut rt, Command::Redo);
        let with_new_mark = render(&rt, true);
        assert_eq!(&with_new_mark[..4], &undone[..4]);
        assert_eq!(with_new_mark[4], [63, 214, 110, 255]);
    }

    #[test]
    fn redaction_fills_match_the_burned_crop_at_fractional_scale() {
        let shot = Shot {
            display: 0,
            origin_px: (0, 0),
            size_px: (52, 52),
            scale: 1.25,
        };
        let base = (0..52)
            .flat_map(|y| (0..52).flat_map(move |x| [x * 3, y * 3, x + y, 255]))
            .collect();
        let frame = FrozenShot::new(shot, base, Vec::new());
        let rect = Rect::between((12, 16), (31, 40));
        let mut mark = Mark::start(Tool::Redact, Swatch::Green, (9, 14));
        mark.extend((29, 37));
        let shape = frame
            .pixels
            .with_rgba(|_, _, base| mark_shape(base, &frame.shot, rect, [&mark].into_iter()))
            .unwrap();
        let (w, _, burned) = frame.render_crop(rect, &[mark]).unwrap();
        let (_, _, reference) = frame.render_crop(rect, &[]).unwrap();
        let mut preview = vec![None; burned.len() / 4];
        for op in shape.ops {
            let rune::shape::Op::Fill { points, color } = op else {
                panic!("expected a filled block");
            };
            let physical = |point: [f32; 2]| point.map(|p| (f64::from(p) * 1.25).round() as usize);
            let [left, top] = physical(points[0]);
            let [right, bottom] = physical(points[2]);
            for y in top..bottom {
                for x in left..right {
                    assert!(preview[y * w as usize + x].replace(color).is_none());
                }
            }
        }
        for (i, fill) in preview.into_iter().enumerate() {
            let [r, g, b, _] = burned.as_chunks::<4>().0[i];
            let (x, y) = (i as u32 % w + rect.min.0, i as u32 / w + rect.min.1);
            if (12..29).contains(&x) && (16..37).contains(&y) {
                assert_eq!(fill, Some(rgb_color([r, g, b])));
            } else {
                assert_eq!(fill, None);
                assert_eq!([r, g, b, 255], reference.as_chunks::<4>().0[i]);
            }
        }
    }

    #[test]
    fn x_selects_and_toggles_redact_in_screenshot_mode() {
        let mut rt = runtime(Picker::default(), sample_annotated);
        run(&mut rt, Command::SetMode(Mode::Gif));
        let press_x = |rt: &mut Runtime<Picker>| {
            rt.update(|picker, tx| {
                let command = picker
                    .desktop
                    .borrow()
                    .resolve(
                        &KeyEvent {
                            key: Key::Text("x".into()),
                            mods: Default::default(),
                        },
                        tx,
                    )
                    .unwrap();
                picker.desktop.borrow_mut().command(command, tx);
            });
            rt.frame(0.1);
        };
        for tool in [Some(Tool::Redact), None] {
            press_x(&mut rt);
            assert!(matches!(
                &rt.state.desktop.borrow().session,
                Session::Picking {
                    mode: Mode::Screenshot,
                    annotations,
                    ..
                } if annotations.tool == tool
            ));
        }
    }

    #[test]
    fn undo_restores_the_frozen_pixels_after_redacting() {
        let rect = Rect::between((128, 107), (476, 296));
        let mut rt = runtime(Picker::default(), |picker| sample(picker, Some(rect)));
        let render = |rt: &Runtime<Picker>| {
            let desktop = rt.state.desktop.borrow();
            let Session::Picking {
                shots, annotations, ..
            } = &desktop.session
            else {
                panic!("expected a frozen frame");
            };
            shots[0].render_crop(rect, &annotations.marks).unwrap().2
        };
        let reference = render(&rt);
        run(&mut rt, Command::Tool(Tool::Redact));
        rt.pointer_down(180.0, 150.0);
        rt.pointer_move(295.0, 220.0);
        rt.pointer_up(295.0, 220.0);
        rt.frame(0.2);
        let redacted = render(&rt);
        assert_ne!(redacted, reference);
        run(&mut rt, Command::Undo);
        assert_eq!(render(&rt), reference);
        run(&mut rt, Command::Redo);
        assert_eq!(render(&rt), redacted);
    }

    #[test]
    fn escape_drops_the_tool_before_closing_the_picker() {
        let mut rt = runtime(Picker::default(), |picker| sample(picker, None));
        run(&mut rt, Command::Tool(Tool::Pen));
        run(&mut rt, Command::Escape);
        assert!(rt.find("picker").is_some());
        run(&mut rt, Command::Escape);
        assert!(rt.find("picker").is_none());
    }

    #[test]
    fn switching_modes_updates_the_toolbar_and_preserves_marks() {
        let mut rt = runtime(Picker::default(), sample_annotated);
        for (cmd, label, screenshot) in [
            (Command::SetMode(Mode::Screenshot), "Screenshot", true),
            (Command::CycleMode { backwards: false }, "GIF", false),
            (Command::CycleMode { backwards: false }, "Video", false),
            (Command::CycleMode { backwards: false }, "Text", false),
            (Command::CycleMode { backwards: true }, "Video", false),
            (Command::CycleMode { backwards: true }, "GIF", false),
            (Command::Tool(Tool::Pen), "Screenshot", true),
        ] {
            run(&mut rt, cmd);
            let tree = rt.accessibility_tree();
            let checked: Vec<_> = tree
                .nodes
                .iter()
                .filter(|(_, node)| {
                    node.role() == Role::RadioButton && node.toggled() == Some(Toggled::True)
                })
                .filter_map(|(_, node)| node.label())
                .collect();
            assert_eq!(checked, [label]);
            for control in [
                "Pen", "Line", "Arrow", "Box", "Redact", "Color", "Undo", "Copy", "Save",
            ] {
                assert_eq!(rt.find(control).is_some(), screenshot, "{label}: {control}");
            }
            assert_eq!(rt.find("marks").is_some(), screenshot, "{label}");
            assert_eq!(
                rt.find("Record").is_some(),
                matches!(label, "GIF" | "Video")
            );
            assert_eq!(rt.find("Copy text").is_some(), label == "Text");
            assert!(rt.find("Close").is_some());
        }
    }

    #[test]
    fn enter_copies_or_dispatches_the_selected_region_to_the_right_recorder() {
        let rect = Rect::between((80, 84), (300, 244));
        for (mode, expected) in [
            (Mode::Screenshot, None),
            (Mode::Gif, Some(Format::Gif)),
            (Mode::Video, Some(Format::Mp4)),
        ] {
            let mut picker = Picker::default();
            sample(&mut picker, Some(rect));
            let mut desktop = picker.desktop.borrow_mut();
            let tx = &mut Tx::default();
            desktop.command(Command::SetMode(mode), tx);
            assert!(matches!(desktop.session, Session::Picking { .. }));
            if expected.is_some() {
                desktop.command(Command::Copy, tx);
                desktop.command(Command::Save, tx);
                assert!(matches!(desktop.session, Session::Picking { .. }));
            }
            let enter = desktop
                .resolve(
                    &KeyEvent {
                        key: Key::Enter,
                        mods: Default::default(),
                    },
                    tx,
                )
                .unwrap();
            let mut started = None;
            desktop.command_with(
                enter,
                tx,
                |_, _, picked, format| started = Some((picked, format)),
                |_, _, _, _| panic!("unexpected text read"),
            );
            assert_eq!(started, expected.map(|format| (rect, format)));
            if expected.is_none() {
                assert!(matches!(desktop.session, Session::Idle));
            }
        }
    }

    fn submit_text(rt: &mut Runtime<Picker>, key: KeyEvent) -> TextRead {
        let mut request = None;
        rt.update(|picker, tx| {
            let mut desktop = picker.desktop.borrow_mut();
            let command = desktop.resolve(&key, tx).unwrap();
            let Session::Picking {
                shots, selection, ..
            } = &desktop.session
            else {
                panic!("expected a frozen frame");
            };
            let frame = &shots[0];
            let rect = selection.rectangle(&frame.shot).unwrap();
            let (_, _, expected) = frame.render_crop(rect, &[]).unwrap();
            desktop.command_with(
                command,
                tx,
                |_, _, _, _| panic!("unexpected recording"),
                |_, job, size, rgba| {
                    assert_eq!(size, rect.size());
                    assert_eq!(rgba, expected);
                    request = Some(job);
                },
            );
        });
        rt.frame(1.0);
        assert!(rt.find("picker").is_none());
        assert_eq!(text_pill(rt).0, "Reading text");
        request.unwrap()
    }

    fn text_pill(rt: &Runtime<Picker>) -> (String, [f32; 4]) {
        let pill = rt
            .elements()
            .into_iter()
            .find(|element| element.key.as_deref() == Some("recording-pill"))
            .unwrap();
        (pill.label.unwrap(), pill.rect)
    }

    #[test]
    fn text_copy_reports_rows_and_errors_after_leaving_the_picker() {
        let line = |text: &str, x, y| ocr::Line {
            text: text.into(),
            rect: Rect::between((x, y), (x + 20, y + 12)),
        };
        let mut rt = runtime(Picker::default(), |_| {});
        let clipboard = rune::clipboard::memory();
        rt.use_clipboard(&clipboard);
        for (key, result, expected_text, notice) in [
            (
                Key::Enter,
                Ok(vec![line("Hello", 10, 10), line("world", 40, 10)]),
                Some("Hello world"),
                "Copied 1 line",
            ),
            (
                Key::Command('c'),
                Ok(vec![line("First", 10, 10), line("Second", 10, 30)]),
                Some("First\nSecond"),
                "Copied 2 lines",
            ),
            (
                Key::Enter,
                Ok(Vec::new()),
                Some("First\nSecond"),
                "No text found",
            ),
            (
                Key::Enter,
                Err(ocr::Error::InvalidImage),
                Some("First\nSecond"),
                "Text copy failed",
            ),
        ] {
            rt.update(|picker, _| sample_annotated(picker));
            run(&mut rt, Command::SetMode(Mode::Text));
            run(&mut rt, Command::Save);
            assert!(rt.find("Copy text").is_some());
            let request = submit_text(
                &mut rt,
                KeyEvent {
                    mods: rune::Mods {
                        ctrl: matches!(key, Key::Command(_)),
                        ..Default::default()
                    },
                    key,
                },
            );
            let (_, position) = text_pill(&rt);
            rt.update(|picker, tx| {
                picker
                    .desktop
                    .borrow_mut()
                    .finish_text_read(request, result, tx);
            });
            rt.frame(1.1);
            assert_eq!(
                clipboard.text().as_deref().map(String::as_str),
                expected_text
            );
            assert_eq!(text_pill(&rt), (notice.into(), position));
        }
    }

    #[test]
    fn a_text_result_copies_while_a_new_capture_is_open_and_waits_to_show() {
        let mut rt = runtime(Picker::default(), sample_annotated);
        let clipboard = rune::clipboard::memory();
        rt.use_clipboard(&clipboard);
        run(&mut rt, Command::SetMode(Mode::Text));
        let request = submit_text(
            &mut rt,
            KeyEvent {
                key: Key::Enter,
                mods: Default::default(),
            },
        );
        rt.update(|picker, tx| {
            picker.desktop.borrow_mut().dismiss_notice();
            sample_annotated(picker);
            picker.desktop.borrow_mut().finish_text_read(
                request,
                Ok(vec![ocr::Line {
                    text: "Earlier capture".into(),
                    rect: Rect::between((10, 10), (100, 22)),
                }]),
                tx,
            );
        });
        rt.frame(1.1);
        assert_eq!(
            clipboard.text().as_deref().map(String::as_str),
            Some("Earlier capture"),
        );
        assert!(rt.find("picker").is_some());
        assert!(rt.find("recording-pill").is_none());
        run(&mut rt, Command::Close);
        assert_eq!(text_pill(&rt).0, "Copied 1 line");
    }
}
