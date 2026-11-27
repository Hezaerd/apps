use std::ffi::OsString;
use std::os::windows::process::CommandExt;
use std::process::Command;
use std::time::{Duration, Instant};

use rune::{ClipboardContent, Color, Cursor, El, OverlayInput, Tx, el, row, text};
use windows_sys::Win32::UI::WindowsAndMessaging::SetForegroundWindow;

use super::{Desktop, Picker, Session, allow_picker_activation, toolbar::toolbar_origin};
use crate::record::{Gif, Recorder};
use crate::shot::{Display, Point, Rect, Shot};

const LIMIT: Duration = Duration::from_secs(60);
const REFRESH: Duration = Duration::from_millis(250);
const RESULT_TIME: Duration = Duration::from_secs(3);
const HEIGHT: f32 = 38.0;
const ACTIVE_WIDTH: f32 = 260.0;
const RESULT_WIDTH: f32 = 152.0;

#[derive(Clone, Copy)]
pub(super) struct Region {
    display: Display,
    rect: Rect,
    size_px: Point,
    scale: f64,
}

impl Region {
    pub(super) fn new(shot: &Shot, rect: Rect) -> Self {
        Self {
            display: shot.display,
            rect,
            size_px: shot.size_px,
            scale: shot.scale,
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

    pub(super) fn start_recording(&mut self, region: Region) {
        let Some(foreground) = self.release_picker() else {
            return;
        };
        allow_picker_activation(false);
        for surface in &self.surfaces {
            if surface.display == region.display {
                surface.overlay.set_input(OverlayInput::Regions);
            } else {
                surface.overlay.hide();
            }
        }
        if !foreground.is_null() {
            unsafe { SetForegroundWindow(foreground) };
        }
        match Recorder::start(region.display, region.rect) {
            Ok(recorder) => {
                self.session = Session::Recording { region, recorder };
                self.update_tray_menu();
                self.wake_recording(region.display);
            }
            Err(error) => {
                eprintln!("Aperture recording failed: {error}");
                self.show_recorded(region, None);
            }
        }
    }

    pub(super) fn stop_recording(&mut self, tx: &mut Tx) {
        let Session::Recording { region, recorder } = std::mem::take(&mut self.session) else {
            unreachable!();
        };
        let gif = match recorder.stop() {
            Ok(gif) => {
                tx.copy_rich(ClipboardContent::default().with_files([gif.path.clone()]));
                eprintln!("Aperture recorded {}", gif.path.display());
                Some(gif)
            }
            Err(error) => {
                eprintln!("Aperture recording failed: {error}");
                None
            }
        };
        self.update_tray_menu();
        self.show_recorded(region, gif);
    }

    fn discard_recording(&mut self) {
        if !matches!(self.session, Session::Recording { .. }) {
            return;
        }
        let Session::Recording { region, recorder } = std::mem::take(&mut self.session) else {
            unreachable!();
        };
        recorder.discard();
        self.update_tray_menu();
        self.hide_recording(region.display);
    }

    fn show_recorded(&mut self, region: Region, gif: Option<Gif>) {
        self.session = Session::Recorded {
            region,
            gif,
            expires: Instant::now() + RESULT_TIME,
        };
        self.wake_recording(region.display);
    }

    pub(super) fn end_recorded(&mut self) {
        let Session::Recorded { region, .. } = std::mem::take(&mut self.session) else {
            unreachable!();
        };
        self.hide_recording(region.display);
    }

    fn hide_recording(&self, display: Display) {
        if let Some(surface) = self
            .surfaces
            .iter()
            .find(|surface| surface.display == display)
        {
            surface.overlay.hide();
        }
    }

    fn wake_recording(&self, display: Display) {
        if let Some(surface) = self
            .surfaces
            .iter()
            .find(|surface| surface.display == display)
        {
            surface.overlay.update(|_, tx| {
                tx.instant();
                tx.wake_after(Duration::ZERO);
            });
        }
    }
}

pub fn poll(picker: &mut Picker, _: f64, tx: &mut Tx) -> bool {
    let mut desktop = picker.desktop.borrow_mut();
    match &desktop.session {
        Session::Recording { region, recorder } if region.display == picker.display => {
            let remaining = LIMIT.saturating_sub(recorder.elapsed());
            if remaining.is_zero() || recorder.is_finished() {
                desktop.stop_recording(tx);
            } else {
                tx.wake_after(remaining.min(REFRESH));
            }
            true
        }
        Session::Recorded {
            region, expires, ..
        } if region.display == picker.display => {
            let remaining = expires.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                desktop.end_recorded();
            } else {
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
        Session::Recorded { region, gif, .. } if region.display == display => Some(
            gif.as_ref()
                .map_or(Pill::Failed, |gif| Pill::Copied(gif.bytes))
                .view(*region),
        ),
        _ => None,
    }
}

#[derive(Clone, Copy)]
enum Pill {
    Recording(u64, u64),
    Copied(u64),
    Failed,
}

impl Pill {
    fn view(self, region: Region) -> El {
        let logical = |px: u32| (f64::from(px) / region.scale) as f32;
        let (sw, sh) = (logical(region.size_px.0), logical(region.size_px.1));
        let x1 = logical(region.rect.min.0);
        let x2 = logical(region.rect.max.0);
        let y1 = logical(region.rect.min.1);
        let y2 = logical(region.rect.max.1);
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
        let (x, y) = toolbar_origin([x1, y1, x2, y2], (w, h), (sw, sh));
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
                for (x, y, w, h) in [
                    (x1 - line, y1 - line, x2 - x1 + 2.0 * line, line),
                    (x1 - line, y2, x2 - x1 + 2.0 * line, line),
                    (x1 - line, y1, line, y2 - y1),
                    (x2, y1, line, y2 - y1),
                ] {
                    root = root.child(el().absolute(x, y).size(w, h).fill(red));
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
                        picker.desktop.borrow_mut().discard_recording();
                    }))
            }
            Self::Copied(bytes) => pill
                .center()
                .hit()
                .cursor(Cursor::Pointer)
                .hover(Color::BLACK)
                .help("Show in Explorer")
                .on_press(|picker: &mut Picker| {
                    let desktop = picker.desktop.borrow();
                    if let Session::Recorded { gif: Some(gif), .. } = &desktop.session {
                        let mut arg = OsString::from("/select,\"");
                        arg.push(&gif.path);
                        arg.push("\"");
                        if let Err(error) = Command::new("explorer.exe").raw_arg(arg).spawn() {
                            eprintln!("Aperture could not show the GIF in Explorer: {error}");
                        }
                    }
                })
                .child(label(format!("Copied {}", file_size(bytes)))),
            Self::Failed => pill.center().child(label("Recording failed".into())),
        };
        root.child(pill)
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
pub(crate) struct Preview(Region, Pill);

#[cfg(feature = "tooling")]
impl Preview {
    pub(super) fn view(&self) -> El {
        el().w_full()
            .h_full()
            .fill(super::swatch_color(crate::annotate::Swatch::Blue).alpha(0.25))
            .child(self.1.view(self.0))
    }
}

#[cfg(feature = "tooling")]
fn sample(picker: &mut Picker, pill: Pill) {
    picker.preview = Some(Preview(
        Region {
            display: picker.display,
            rect: Rect::between((128, 107), (476, 296)),
            size_px: super::SCENE_SIZE,
            scale: 1.0,
        },
        pill,
    ));
}

#[cfg(feature = "tooling")]
pub fn sample_recording(picker: &mut Picker) {
    sample(picker, Pill::Recording(7, 1_200_000));
}

#[cfg(feature = "tooling")]
pub fn sample_recorded(picker: &mut Picker) {
    sample(picker, Pill::Copied(1_200_000));
}
