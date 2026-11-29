use std::ffi::OsString;
use std::os::windows::process::CommandExt;
use std::path::Path;
use std::process::Command;
use std::time::{Duration, Instant};

use rune::prefs::Prefs;
use rune::{ClipboardContent, Color, Cursor, El, Tx, el, row, text};

use super::{Desktop, Notice, Picker, Session, Surface, toolbar::toolbar_origin};
use crate::PREFS;
use crate::record::{Format, Options, Recorder};
use crate::shot::{Display, Point, Rect, Shot};

const REFRESH: Duration = Duration::from_millis(250);
const RESULT_TIME: Duration = Duration::from_secs(3);
const HEIGHT: f32 = 38.0;
const ACTIVE_WIDTH: f32 = 260.0;
const RESULT_WIDTH: f32 = 152.0;

#[derive(Clone, Copy)]
pub(super) struct Region {
    display: Display,
    rect: Option<Rect>,
    size_px: Point,
    scale: f64,
}

impl Region {
    pub(super) fn new(shot: &Shot, rect: Rect) -> Self {
        Self {
            display: shot.display,
            rect: Some(rect),
            size_px: shot.size_px,
            scale: shot.scale,
        }
    }

    pub(super) fn centered(surface: &Surface) -> Self {
        Self {
            display: surface.display,
            rect: None,
            size_px: surface.size_px,
            scale: surface.scale,
        }
    }
}

impl Desktop {
    pub(crate) fn update_tray_menu(&self) {
        if let Some(tray) = &self.tray {
            tray.set_menu(crate::tray_menu(matches!(
                self.session,
                Session::Recording { .. }
            )));
        }
    }

    pub(super) fn start_recording(&mut self, region: Region, rect: Rect, format: Format) {
        if !self.release_picker() {
            return;
        }
        let options = Options::load(&Prefs::open(PREFS), format);
        match Recorder::start(region.display, rect, format, options) {
            Ok(recorder) => {
                self.session = Session::Recording { region, recorder };
                self.update_tray_menu();
                self.show_recording(region.display);
            }
            Err(error) => {
                crate::log::log!("Aperture recording failed: {error}");
                self.show_notice(region, Notice::Failed("Recording failed".into()));
            }
        }
    }

    pub(super) fn stop_recording(&mut self, tx: &mut Tx) {
        let Session::Recording { region, recorder } = std::mem::take(&mut self.session) else {
            unreachable!();
        };
        let notice = match recorder.stop() {
            Ok(clip) => {
                tx.copy_rich(ClipboardContent::default().with_files([clip.path.clone()]));
                let format = match clip.format {
                    Format::Gif => "GIF",
                    Format::Mp4 => "MP4",
                };
                crate::log::log!("Aperture recorded {format} at {}", clip.path.display());
                Notice::Recorded { clip }
            }
            Err(error) => {
                crate::log::log!("Aperture recording failed: {error}");
                Notice::Failed("Recording failed".into())
            }
        };
        self.update_tray_menu();
        if self
            .pending_notices
            .front()
            .is_some_and(|(next, _)| next.display != region.display)
        {
            self.hide_recording(region.display);
        }
        self.show_notice(region, notice);
    }

    /// Drops the recording and its part file. Also runs when Aperture quits.
    pub(crate) fn discard_recording(&mut self) {
        if !matches!(self.session, Session::Recording { .. }) {
            return;
        }
        let Session::Recording { region, recorder } = std::mem::take(&mut self.session) else {
            unreachable!();
        };
        recorder.discard();
        self.update_tray_menu();
        self.hide_recording(region.display);
        self.show_next_notice();
    }

    pub(super) fn show_notice(&mut self, region: Region, notice: Notice) {
        self.pending_notices.push_back((region, notice));
        self.show_next_notice();
    }

    pub(super) fn show_next_notice(&mut self) {
        if !matches!(self.session, Session::Idle) {
            return;
        }
        let Some((region, notice)) = self.pending_notices.pop_front() else {
            return;
        };
        self.show_notice_now(region, notice);
    }

    pub(super) fn show_notice_now(&mut self, region: Region, notice: Notice) {
        let duration = match notice {
            Notice::ReadingText(_) => None,
            Notice::Copied { .. } => Some(Duration::from_millis(1500)),
            _ => Some(RESULT_TIME),
        };
        self.session = Session::Notice {
            region,
            notice,
            expires: duration.map(|duration| Instant::now() + duration),
        };
        self.show_recording(region.display);
    }

    pub(super) fn dismiss_notice(&mut self) {
        let Session::Notice { region, .. } = std::mem::take(&mut self.session) else {
            unreachable!();
        };
        self.hide_recording(region.display);
    }

    fn notice_remaining(&mut self, display: Display, now: Instant) -> Option<Duration> {
        let Session::Notice {
            region, expires, ..
        } = &self.session
        else {
            return None;
        };
        if region.display != display {
            return None;
        }
        let remaining = (*expires)?.saturating_duration_since(now);
        if remaining.is_zero() {
            self.dismiss_notice();
            self.show_next_notice();
            self.finish_deferred_relaunch();
            None
        } else {
            Some(remaining)
        }
    }

    fn hide_recording(&self, display: Display) {
        if let Some(surface) = self
            .surfaces
            .iter()
            .find(|surface| surface.display == display)
        {
            surface.recorder.hide();
        }
    }

    fn show_recording(&self, display: Display) {
        if let Some(surface) = self
            .surfaces
            .iter()
            .find(|surface| surface.display == display)
        {
            surface.recorder.update(|_, tx| {
                tx.instant();
                tx.wake_after(Duration::ZERO);
            });
            surface.recorder.show();
        }
    }
}

pub fn poll(picker: &mut Picker, _: f64, tx: &mut Tx) -> bool {
    let mut desktop = picker.desktop.borrow_mut();
    match &desktop.session {
        Session::Recording { region, recorder } if region.display == picker.display => {
            let remaining = recorder.remaining();
            if remaining.is_zero() || recorder.is_finished() {
                desktop.stop_recording(tx);
            } else {
                tx.wake_after(remaining.min(REFRESH));
            }
            true
        }
        Session::Notice { .. } => {
            if let Some(remaining) = desktop.notice_remaining(picker.display, Instant::now()) {
                tx.wake_after(remaining);
            }
            false
        }
        _ => false,
    }
}

pub(super) fn view(session: &Session, display: Display) -> Option<El> {
    match session {
        Session::Recording { region, recorder } if region.display == display => {
            Some(Pill::Recording(recorder.elapsed().as_secs(), recorder.bytes()).view(*region))
        }
        Session::Notice { region, notice, .. } if region.display == display => {
            Some(Pill::Notice(notice).view(*region))
        }
        _ => None,
    }
}

enum Pill<'a> {
    Recording(u64, u64),
    Notice(&'a Notice),
}

impl Pill<'_> {
    fn view(self, region: Region) -> El {
        let logical = |px: u32| (f64::from(px) / region.scale) as f32;
        let (sw, sh) = (logical(region.size_px.0), logical(region.size_px.1));
        let bounds = region.rect.map(|rect| {
            [
                logical(rect.min.0),
                logical(rect.min.1),
                logical(rect.max.0),
                logical(rect.max.1),
            ]
        });
        let red = super::swatch_color(crate::annotate::Swatch::Red);
        let (mut root, width) = (
            el().w_full().h_full(),
            match self {
                Self::Recording(..) => ACTIVE_WIDTH,
                _ => RESULT_WIDTH,
            },
        );
        let scale = (sw / width).min(sh / HEIGHT).min(1.0);
        let (w, h) = (width * scale, HEIGHT * scale);
        let (x, y) = bounds.map_or(((sw - w) / 2.0, (sh - h) / 2.0), |bounds| {
            toolbar_origin(bounds, (w, h), (sw, sh))
        });
        let label = |value: String| {
            let mut font = rune::tok::type_::LABEL;
            font.size *= scale;
            text(value).font(font).color(Color::WHITE)
        };
        let pill = row()
            .key("recording-pill")
            .absolute(x, y)
            .size(w, h)
            .radius(h / 2.0)
            .fill(Color::BLACK.alpha(0.92))
            .items_center();
        let pill = match self {
            Self::Recording(elapsed, bytes) => {
                let line = logical(2);
                if let Some([x1, y1, x2, y2]) = bounds {
                    for (x, y, w, h) in [
                        (x1 - line, y1 - line, x2 - x1 + 2.0 * line, line),
                        (x1 - line, y2, x2 - x1 + 2.0 * line, line),
                        (x1 - line, y1, line, y2 - y1),
                        (x2, y1, line, y2 - y1),
                    ] {
                        root = root.child(el().absolute(x, y).size(w, h).fill(red));
                    }
                }
                let button = |name: &'static str, width, press: fn(&mut Picker, &mut Tx)| {
                    el().size(width * scale, 30.0 * scale)
                        .key(name)
                        .radius(15.0 * scale)
                        .center()
                        .hit()
                        .cursor(Cursor::Pointer)
                        .fill(Color::WHITE.alpha(0.12))
                        .hover(Color::WHITE.alpha(0.22))
                        .press(Color::WHITE.alpha(0.32))
                        .label_static(name)
                        .on_press_tx(press)
                        .child(label(name.into()))
                };
                pill.padding(4.0 * scale)
                    .gap(4.0 * scale)
                    .child(
                        el().w(24.0 * scale).center().child(
                            el().size(8.0 * scale, 8.0 * scale)
                                .radius(4.0 * scale)
                                .fill(red),
                        ),
                    )
                    .child(el().w(36.0 * scale).child(label(format!(
                        "{}:{:02}",
                        elapsed / 60,
                        elapsed % 60
                    ))))
                    .child(el().w(56.0 * scale).child(label(file_size(bytes))))
                    .child(button("Stop", 52.0, |picker, tx| {
                        let mut desktop = picker.desktop.borrow_mut();
                        if matches!(desktop.session, Session::Recording { .. }) {
                            desktop.stop_recording(tx);
                        }
                    }))
                    .child(button("Discard", 68.0, |picker, _| {
                        let mut desktop = picker.desktop.borrow_mut();
                        desktop.discard_recording();
                        desktop.finish_deferred_relaunch();
                    }))
            }
            Self::Notice(notice) => {
                let name = match notice {
                    Notice::Copied { .. } => "Copied".into(),
                    Notice::Saved { .. } => "Saved".into(),
                    Notice::Recorded { clip } => format!("Copied {}", file_size(clip.bytes)),
                    Notice::ReadingText(_) => "Reading text".into(),
                    Notice::CopiedText { rows: 1 } => "Copied 1 line".into(),
                    Notice::CopiedText { rows } => format!("Copied {rows} lines"),
                    Notice::Failed(reason) => reason.to_string(),
                };
                let pill = pill.center().label(&name).child(label(name));
                match notice {
                    Notice::Saved { .. } | Notice::Recorded { .. } => pill
                        .hit()
                        .cursor(Cursor::Pointer)
                        .hover(Color::BLACK)
                        .role("button")
                        .help("Show in Explorer")
                        .on_press(|picker: &mut Picker| {
                            let desktop = picker.desktop.borrow();
                            if let Session::Notice { notice, .. } = &desktop.session {
                                match notice {
                                    Notice::Saved { path } => reveal(path),
                                    Notice::Recorded { clip } => reveal(&clip.path),
                                    _ => {}
                                }
                            }
                        }),
                    Notice::Copied { size: (w, h) } => pill
                        .role("status")
                        .description(format!("{w} by {h} pixels")),
                    Notice::ReadingText(_) | Notice::CopiedText { .. } | Notice::Failed(_) => {
                        pill.role("status")
                    }
                }
            }
        };
        root.child(pill)
    }
}

fn reveal(path: &Path) {
    let mut arg = OsString::from("/select,\"");
    arg.push(path);
    arg.push("\"");
    if let Err(error) = Command::new("explorer.exe").raw_arg(arg).spawn() {
        crate::log::log!(
            "Aperture could not show {} in Explorer: {error}",
            path.display()
        );
    }
}

fn file_size(bytes: u64) -> String {
    if bytes >= 1_000_000 {
        format!("{:.1} MB", bytes as f64 / 1_000_000.0)
    } else if bytes >= 1_000 {
        format!("{:.1} KB", bytes as f64 / 1_000.0)
    } else {
        format!("{bytes} B")
    }
}

#[cfg(feature = "tooling")]
pub(crate) struct Preview(Region, Option<Notice>);

#[cfg(feature = "tooling")]
impl Preview {
    pub(super) fn view(&self) -> El {
        let pill = self
            .1
            .as_ref()
            .map_or(Pill::Recording(7, 1_200_000), Pill::Notice);
        el().w_full()
            .h_full()
            .fill(super::swatch_color(crate::annotate::Swatch::Blue).alpha(0.25))
            .child(pill.view(self.0))
    }
}

#[cfg(feature = "tooling")]
fn sample(picker: &mut Picker, notice: Option<Notice>) {
    let region = Region {
        display: picker.display,
        rect: Some(Rect::between((128, 107), (476, 296))),
        size_px: super::SCENE_SIZE,
        scale: 1.0,
    };
    picker.preview = Some(Preview(region, notice));
}

#[cfg(feature = "tooling")]
pub fn sample_recording(picker: &mut Picker) {
    sample(picker, None);
}

#[cfg(feature = "tooling")]
pub fn sample_recorded(picker: &mut Picker) {
    sample(
        picker,
        Some(Notice::Recorded {
            clip: crate::record::Clip {
                path: Default::default(),
                bytes: 1_200_000,
                format: crate::record::Format::Gif,
            },
        }),
    );
}

#[cfg(feature = "tooling")]
pub fn sample_text_reading(picker: &mut Picker) {
    sample(picker, Some(Notice::ReadingText(super::TextReadId(0))));
}

#[cfg(feature = "tooling")]
pub fn sample_text_copied(picker: &mut Picker) {
    sample(picker, Some(Notice::CopiedText { rows: 3 }));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn copied_notice_expires_and_saved_notice_can_be_dismissed() {
        let mut desktop = Desktop::default();
        let shot = Shot {
            display: 1,
            origin_px: (0, 0),
            size_px: (640, 480),
            scale: 1.0,
        };
        let region = Region::new(&shot, Rect::between((10, 10), (40, 40)));

        let before = Instant::now();
        desktop.show_notice(region, Notice::Copied { size: (30, 30) });
        assert!(
            desktop
                .notice_remaining(1, before + Duration::from_secs(1))
                .is_some()
        );
        assert!(view(&desktop.session, 1).is_some());
        assert!(view(&desktop.session, 2).is_none());
        assert!(
            desktop
                .notice_remaining(1, Instant::now() + Duration::from_millis(1500))
                .is_none()
        );
        assert!(view(&desktop.session, 1).is_none());

        let before = Instant::now();
        desktop.show_notice(
            region,
            Notice::Saved {
                path: "Aperture.png".into(),
            },
        );
        assert!(
            desktop
                .notice_remaining(1, before + Duration::from_millis(2500))
                .is_some()
        );
        assert!(view(&desktop.session, 1).is_some());
        desktop.dismiss_notice();
        assert!(view(&desktop.session, 1).is_none());
        assert!(desktop.notice_remaining(1, before).is_none());
    }

    #[test]
    fn reading_notice_stays_visible_until_dismissed_or_replaced() {
        let mut desktop = Desktop::default();
        let shot = Shot {
            display: 1,
            origin_px: (0, 0),
            size_px: (640, 480),
            scale: 1.0,
        };
        let region = Region::new(&shot, Rect::between((10, 10), (40, 40)));
        desktop.show_notice_now(region, Notice::ReadingText(crate::picker::TextReadId(0)));
        assert!(
            desktop
                .notice_remaining(1, Instant::now() + Duration::from_secs(60))
                .is_none()
        );
        assert!(view(&desktop.session, 1).is_some());
        desktop.dismiss_notice();
        assert!(view(&desktop.session, 1).is_none());
    }
}
