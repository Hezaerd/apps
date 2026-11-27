use std::borrow::Cow;
use std::collections::HashMap;
use std::fs::File;
use std::io::{self, BufWriter, Write};
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use std::sync::mpsc::{Receiver, SyncSender, TrySendError, sync_channel};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use gif::{DisposalMethod, Encoder, EncodingError, Frame, Repeat};
use rune::prefs::Prefs;
use windows_capture::capture::{CaptureControl, Context, GraphicsCaptureApiHandler};
use windows_capture::frame::Frame as CaptureFrame;
use windows_capture::graphics_capture_api::InternalCaptureControl;
use windows_capture::monitor::Monitor;
use windows_capture::settings::{
    ColorFormat, CursorCaptureSettings, DirtyRegionSettings, DrawBorderSettings,
    MinimumUpdateIntervalSettings, SecondaryWindowSettings, Settings,
};

use crate::io::PendingSave;
use crate::shot::{Display, Point, Rect};

const CENTISECOND_NS: i128 = 10_000_000;
const MIN_DELAY: i128 = 2;
const MAX_DELAY: i128 = u16::MAX as i128;
const TRANSPARENT: u8 = 0;

pub const FPS_CHOICES: [u32; 3] = [10, 15, 30];
pub const LIMIT_CHOICES: [u64; 3] = [30, 60, 300];
pub const FPS_KEY: &str = "gif_fps";
pub const LIMIT_KEY: &str = "gif_limit_seconds";
pub const CURSOR_KEY: &str = "gif_show_cursor";

pub struct Options {
    pub fps: u32,
    pub limit: Duration,
    pub cursor: bool,
}

impl Options {
    pub fn load(prefs: &Prefs) -> Self {
        let fps = prefs
            .get(FPS_KEY)
            .filter(|fps| FPS_CHOICES.contains(fps))
            .unwrap_or(FPS_CHOICES[1]);
        let seconds = prefs
            .get(LIMIT_KEY)
            .filter(|seconds| LIMIT_CHOICES.contains(seconds))
            .unwrap_or(LIMIT_CHOICES[1]);
        Self {
            fps,
            limit: Duration::from_secs(seconds),
            cursor: prefs.get(CURSOR_KEY).unwrap_or(true),
        }
    }
}

struct GifStream<W: Write> {
    encoder: Encoder<W>,
    size: Point,
    rgba_len: usize,
    previous: Vec<u8>,
    pending: Option<(Duration, Frame<'static>)>,
    last_sample: Duration,
    delay_remainder_ns: i128,
}

impl<W: Write> GifStream<W> {
    fn new(out: W, (width, height): Point) -> io::Result<Self> {
        let rgba_len = (width as usize)
            .checked_mul(height as usize)
            .and_then(|area| area.checked_mul(4));
        let (Ok(width), Ok(height), Some(rgba_len)) =
            (u16::try_from(width), u16::try_from(height), rgba_len)
        else {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "GIF dimensions are too large",
            ));
        };
        if rgba_len == 0 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "GIF dimensions are empty",
            ));
        }
        let mut encoder = Encoder::new(out, width, height, &[]).map_err(gif_error)?;
        encoder.set_repeat(Repeat::Infinite).map_err(gif_error)?;
        Ok(Self {
            encoder,
            size: (u32::from(width), u32::from(height)),
            rgba_len,
            previous: Vec::new(),
            pending: None,
            last_sample: Duration::ZERO,
            delay_remainder_ns: 0,
        })
    }

    /// `rgba` is row-major at the recording size. `at` is time since recording began.
    fn push(&mut self, at: Duration, rgba: &[u8]) -> io::Result<()> {
        if rgba.len() != self.rgba_len {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "wrong GIF frame size",
            ));
        }
        self.check_timestamp(at)?;
        self.last_sample = at;
        let previous = (!self.previous.is_empty()).then_some(self.previous.as_slice());
        if let Some(frame) = delta_frame(self.size, previous, rgba) {
            if self.pending.is_some() {
                self.write_pending(at)?;
            }
            self.pending = Some((at, frame));
            self.previous.clear();
            self.previous.extend_from_slice(rgba);
        }
        Ok(())
    }

    /// `at` is when recording stopped. It sets the last frame's delay.
    fn finish(mut self, at: Duration) -> io::Result<W> {
        self.check_timestamp(at)?;
        self.write_pending(at)?;
        let mut out = self.encoder.into_inner().map_err(gif_error)?;
        out.flush()?;
        Ok(out)
    }

    fn check_timestamp(&self, at: Duration) -> io::Result<()> {
        if at < self.last_sample {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "GIF timestamp went backwards",
            ));
        }
        Ok(())
    }

    fn write_pending(&mut self, until: Duration) -> io::Result<()> {
        let Some((start, mut frame)) = self.pending.take() else {
            return Err(io::Error::new(
                io::ErrorKind::UnexpectedEof,
                "no GIF frames captured",
            ));
        };
        let elapsed = (until - start).as_nanos() as i128 + self.delay_remainder_ns;
        let mut delay = ((elapsed + CENTISECOND_NS / 2) / CENTISECOND_NS).max(MIN_DELAY);
        self.delay_remainder_ns = elapsed - delay * CENTISECOND_NS;

        loop {
            let chunk = if delay == MAX_DELAY + 1 {
                MAX_DELAY - 1
            } else {
                delay.min(MAX_DELAY)
            };
            frame.delay = chunk as u16;
            self.encoder.write_frame(&frame).map_err(gif_error)?;
            delay -= chunk;
            if delay == 0 {
                return Ok(());
            }
            frame = Frame {
                width: 1,
                height: 1,
                dispose: DisposalMethod::Keep,
                transparent: Some(TRANSPARENT),
                palette: Some(vec![0; 3]),
                buffer: Cow::Borrowed(&[TRANSPARENT]),
                ..Frame::default()
            };
        }
    }
}

fn gif_error(error: EncodingError) -> io::Error {
    match error {
        EncodingError::Io(error) => error,
        error => io::Error::other(error),
    }
}

fn delta_frame(size: Point, previous: Option<&[u8]>, rgba: &[u8]) -> Option<Frame<'static>> {
    let bounds = if let Some(previous) = previous {
        changed_bounds(size, previous, rgba)?
    } else {
        Rect {
            min: (0, 0),
            max: size,
        }
    };
    let (width, height) = bounds.size();
    let stride = size.0 as usize * 4;
    let changed = || {
        (bounds.min.1..bounds.max.1)
            .flat_map(|y| {
                (bounds.min.0..bounds.max.0).map(move |x| y as usize * stride + x as usize * 4)
            })
            .enumerate()
            .filter_map(|(index, offset)| {
                let rgb = &rgba[offset..offset + 3];
                if previous.is_some_and(|prev| &prev[offset..offset + 3] == rgb) {
                    return None;
                }
                Some((index, [rgb[0], rgb[1], rgb[2]]))
            })
    };
    let mut buffer = vec![TRANSPARENT; width as usize * height as usize];
    let mut palette = vec![0; 3];
    let mut indices = HashMap::new();
    let mut run = None;
    for (index, rgb) in changed() {
        if let Some((_, color)) = run.filter(|&(last, _)| last == rgb) {
            buffer[index] = color;
        } else if let Some(&color) = indices.get(&rgb) {
            buffer[index] = color;
            run = Some((rgb, color));
        } else if palette.len() < 256 * 3 {
            let color = (palette.len() / 3) as u8;
            palette.extend_from_slice(&rgb);
            indices.insert(rgb, color);
            buffer[index] = color;
            run = Some((rgb, color));
        } else {
            let pixels: Vec<u8> = changed()
                .flat_map(|(_, [r, g, b])| [r, g, b, 255])
                .collect();
            let sample = if pixels.len() > 4 * 200_000 { 30 } else { 10 };
            let quantizer = color_quant::NeuQuant::new(sample, 255, &pixels);
            palette.truncate(3);
            palette.extend(quantizer.color_map_rgb());
            let mut lookup = [0; 1 << 15];
            for ((index, [r, g, b]), pixel) in changed().zip(pixels.as_chunks::<4>().0) {
                let key =
                    usize::from(r >> 3) << 10 | usize::from(g >> 3) << 5 | usize::from(b >> 3);
                if lookup[key] == TRANSPARENT {
                    lookup[key] = quantizer.index_of(pixel) as u8 + 1;
                }
                buffer[index] = lookup[key];
            }
            break;
        }
    }
    Some(Frame {
        left: bounds.min.0 as u16,
        top: bounds.min.1 as u16,
        width: width as u16,
        height: height as u16,
        dispose: DisposalMethod::Keep,
        transparent: previous.is_some().then_some(TRANSPARENT),
        palette: Some(palette),
        buffer: Cow::Owned(buffer),
        ..Frame::default()
    })
}

fn changed_bounds(size: Point, previous: &[u8], rgba: &[u8]) -> Option<Rect> {
    let stride = size.0 as usize * 4;
    let mut min = size;
    let mut max = (0, 0);
    for (y, (before, after)) in previous
        .chunks_exact(stride)
        .zip(rgba.chunks_exact(stride))
        .enumerate()
    {
        if before == after {
            continue;
        }
        let mut changed = before
            .as_chunks::<4>()
            .0
            .iter()
            .zip(after.as_chunks::<4>().0)
            .enumerate()
            .filter(|(_, (before, after))| before[..3] != after[..3]);
        if let Some((first, _)) = changed.next() {
            let last = changed.next_back().map_or(first, |(x, _)| x);
            min.0 = min.0.min(first as u32);
            min.1 = min.1.min(y as u32);
            max.0 = max.0.max(last as u32 + 1);
            max.1 = y as u32 + 1;
        }
    }
    (max.0 != 0).then_some(Rect { min, max })
}

pub struct Gif {
    pub path: PathBuf,
    pub bytes: u64,
}

pub struct Recorder {
    workers: Option<Workers>,
    started: Instant,
    limit: Duration,
    bytes: Arc<AtomicU64>,
}

struct Workers {
    capture: CaptureControl<Capture, io::Error>,
    sender: SyncSender<Encode>,
    encoder: JoinHandle<io::Result<Option<Gif>>>,
}

enum Encode {
    Frame(Duration, Vec<u8>),
    Finish(Duration),
}

impl Recorder {
    /// `rect` is in physical pixels relative to `display`.
    pub fn start(display: Display, rect: Rect, options: Options) -> io::Result<Self> {
        let monitor = Monitor::from_raw_hmonitor(display as usize as *mut _);
        let width = monitor.width().map_err(io::Error::other)?;
        let height = monitor.height().map_err(io::Error::other)?;
        if rect.min.0 >= rect.max.0
            || rect.min.1 >= rect.max.1
            || rect.max.0 > width
            || rect.max.1 > height
        {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "recording region is outside the display",
            ));
        }

        let (save, file) = PendingSave::new("gif")?;
        let (sender, receiver) = sync_channel(2);
        let bytes = Arc::new(AtomicU64::new(0));
        let started = Instant::now();
        let cursor = if options.cursor {
            CursorCaptureSettings::WithCursor
        } else {
            CursorCaptureSettings::WithoutCursor
        };
        let settings = Settings::new(
            monitor,
            cursor,
            DrawBorderSettings::WithoutBorder,
            SecondaryWindowSettings::Default,
            MinimumUpdateIntervalSettings::Custom(Duration::from_secs(1) / options.fps),
            DirtyRegionSettings::Default,
            ColorFormat::Rgba8,
            Capture {
                rect,
                started,
                sender: sender.clone(),
            },
        );
        let capture = Capture::start_free_threaded(settings).map_err(io::Error::other)?;
        let out = CountedFile {
            file,
            bytes: Arc::clone(&bytes),
        };
        let encoder = match thread::Builder::new()
            .name("aperture-gif".into())
            .spawn(move || encode(receiver, rect.size(), save, out))
        {
            Ok(encoder) => encoder,
            Err(error) => {
                let _ = capture.stop();
                return Err(error);
            }
        };
        Ok(Self {
            workers: Some(Workers {
                capture,
                sender,
                encoder,
            }),
            started,
            limit: options.limit,
            bytes,
        })
    }

    /// Returns the number of bytes written to the part file.
    pub fn bytes(&self) -> u64 {
        self.bytes.load(Relaxed)
    }

    pub fn elapsed(&self) -> Duration {
        self.started.elapsed()
    }

    pub fn remaining(&self) -> Duration {
        self.limit.saturating_sub(self.elapsed())
    }

    pub fn is_finished(&self) -> bool {
        self.workers
            .as_ref()
            .is_some_and(|workers| workers.capture.is_finished() || workers.encoder.is_finished())
    }

    /// Returns after the encoder closes and renames the complete GIF.
    pub fn stop(mut self) -> io::Result<Gif> {
        self.shutdown(Some(self.elapsed()))?.ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::BrokenPipe,
                "GIF encoder stopped before finishing",
            )
        })
    }

    pub fn discard(self) {
        drop(self);
    }

    fn shutdown(&mut self, stop_at: Option<Duration>) -> io::Result<Option<Gif>> {
        let Some(Workers {
            capture,
            sender,
            encoder,
        }) = self.workers.take()
        else {
            return Ok(None);
        };
        let capture_result = capture.stop().map_err(io::Error::other);
        if let (Ok(()), Some(at)) = (&capture_result, stop_at) {
            let _ = sender.send(Encode::Finish(at));
        }
        drop(sender);
        let encoded = encoder.join();
        capture_result?;
        encoded.map_err(|_| io::Error::other("GIF encoder thread panicked"))?
    }
}

impl Drop for Recorder {
    fn drop(&mut self) {
        let _ = self.shutdown(None);
    }
}

struct Capture {
    rect: Rect,
    started: Instant,
    sender: SyncSender<Encode>,
}

impl GraphicsCaptureApiHandler for Capture {
    type Flags = Self;
    type Error = io::Error;

    fn new(context: Context<Self>) -> io::Result<Self> {
        Ok(context.flags)
    }

    fn on_frame_arrived(
        &mut self,
        frame: &mut CaptureFrame,
        control: InternalCaptureControl,
    ) -> io::Result<()> {
        let at = self.started.elapsed();
        let Rect {
            min: (left, top),
            max: (right, bottom),
        } = self.rect;
        if right > frame.width() || bottom > frame.height() {
            return Err(io::Error::other(
                "display resized outside the recording region",
            ));
        }
        let mut crop = frame
            .buffer_crop(left, top, right, bottom)
            .map_err(io::Error::other)?;
        let pixels = crop
            .as_nopadding_buffer()
            .map_err(io::Error::other)?
            .to_vec();
        if let Err(TrySendError::Disconnected(_)) = self.sender.try_send(Encode::Frame(at, pixels))
        {
            control.stop();
        }
        Ok(())
    }

    fn on_closed(&mut self) -> io::Result<()> {
        Err(io::Error::new(
            io::ErrorKind::BrokenPipe,
            "recording display closed",
        ))
    }
}

struct CountedFile {
    file: File,
    bytes: Arc<AtomicU64>,
}

impl Write for CountedFile {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        let count = self.file.write(data)?;
        self.bytes.fetch_add(count as u64, Relaxed);
        Ok(count)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.file.flush()
    }
}

fn encode(
    receiver: Receiver<Encode>,
    size: Point,
    save: PendingSave,
    out: CountedFile,
) -> io::Result<Option<Gif>> {
    let mut stream = GifStream::new(BufWriter::new(out), size)?;
    stream.encoder.get_mut().flush()?;
    for message in receiver {
        match message {
            Encode::Frame(at, rgba) => {
                stream.push(at, &rgba)?;
                stream.encoder.get_mut().flush()?;
            }
            Encode::Finish(at) => {
                let end = at.max(stream.last_sample);
                let out = stream.finish(end)?;
                let bytes = out.get_ref().bytes.load(Relaxed);
                drop(out);
                return Ok(Some(Gif {
                    path: save.persist()?,
                    bytes,
                }));
            }
        }
    }
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn composite(data: &[u8]) -> (Vec<Vec<u8>>, Vec<u16>) {
        let mut options = gif::DecodeOptions::new();
        options.set_color_output(gif::ColorOutput::RGBA);
        let mut reader = options.read_info(data).unwrap();
        let stride = usize::from(reader.width()) * 4;
        let mut canvas = vec![0; stride * usize::from(reader.height())];
        let mut images = Vec::new();
        let mut delays = Vec::new();
        assert_eq!(reader.repeat(), Repeat::Infinite);
        while let Some(frame) = reader.read_next_frame().unwrap() {
            let row_bytes = usize::from(frame.width) * 4;
            for (y, row) in frame.buffer.chunks_exact(row_bytes).enumerate() {
                let offset = (y + usize::from(frame.top)) * stride + usize::from(frame.left) * 4;
                let target = &mut canvas[offset..offset + row_bytes];
                for (pixel, target) in row
                    .as_chunks::<4>()
                    .0
                    .iter()
                    .zip(target.as_chunks_mut::<4>().0)
                {
                    if pixel[3] != 0 {
                        target.copy_from_slice(pixel);
                    }
                }
            }
            images.push(canvas.clone());
            delays.push(frame.delay);
        }
        (images, delays)
    }

    #[test]
    fn exact_colors_survive_transparent_deltas() {
        let size = (17, 15);
        let first: Vec<u8> = (0..255).flat_map(|r| [r, 5, 20, 255]).collect();
        let mut second = first.clone();
        second[4..8].copy_from_slice(&[4, 12, 53, 255]);
        second[960..964].copy_from_slice(&[49, 23, 200, 255]);
        let mut stream = GifStream::new(Vec::new(), size).unwrap();
        stream.push(Duration::ZERO, &first).unwrap();
        stream.push(Duration::from_millis(70), &second).unwrap();
        stream.push(Duration::from_millis(140), &first).unwrap();
        let data = stream.finish(Duration::from_millis(210)).unwrap();
        let (images, _) = composite(&data);
        assert_eq!(images, [first.clone(), second, first]);
    }

    #[test]
    fn identical_rgb_extends_playback_and_delays_carry_rounding() {
        let red = [255, 0, 0, 255];
        let green = [0, 255, 0, 255];
        let blue = [0, 0, 255, 255];
        let mut stream = GifStream::new(Vec::new(), (1, 1)).unwrap();
        for (ms, rgba) in [
            (28, red),
            (52, [255, 0, 0, 0]),
            (84, red),
            (102, green),
            (176, blue),
            (250, red),
            (308, red),
        ] {
            stream.push(Duration::from_millis(ms), &rgba).unwrap();
        }
        let data = stream.finish(Duration::from_millis(324)).unwrap();
        let (images, delays) = composite(&data);
        assert_eq!(images, [red, green, blue, red]);
        assert_eq!(delays, [7, 8, 7, 8]);
        assert!(delays.iter().all(|&delay| delay >= 2));
        assert!(delays.into_iter().sum::<u16>().abs_diff(30) <= 1);
    }

    #[test]
    fn quantized_colors_stay_close_to_input() {
        const CHANNEL_TOLERANCE: u8 = 52;
        let rgba: Vec<u8> = (0..32)
            .flat_map(|y| (0..32).flat_map(move |x| [x * 7, y * 7, (x + y) * 4, 255]))
            .collect();
        let mut stream = GifStream::new(Vec::new(), (32, 32)).unwrap();
        stream.push(Duration::ZERO, &rgba).unwrap();
        let data = stream.finish(Duration::from_millis(70)).unwrap();
        let (images, _) = composite(&data);
        assert_eq!(images.len(), 1);
        let max_error = images[0]
            .iter()
            .zip(rgba)
            .map(|(&actual, expected)| actual.abs_diff(expected))
            .max()
            .unwrap();
        assert!(
            max_error <= CHANNEL_TOLERANCE,
            "maximum channel error {max_error}"
        );
    }

    #[test]
    fn long_hold_stays_visible_for_its_full_duration() {
        let pixel = [10, 20, 30, 255];
        let mut stream = GifStream::new(Vec::new(), (1, 1)).unwrap();
        stream.push(Duration::ZERO, &pixel).unwrap();
        let data = stream.finish(Duration::from_millis(655_360)).unwrap();
        let (images, delays) = composite(&data);
        assert!(images.iter().all(|image| image == &pixel));
        assert!(delays.iter().all(|&delay| delay >= 2));
        assert_eq!(delays.into_iter().map(u32::from).sum::<u32>(), 65_536);
    }

    #[test]
    #[ignore = "captures the primary Windows display"]
    fn records_primary_display_region() -> Result<(), Box<dyn std::error::Error>> {
        let display = Monitor::primary()?.as_raw_hmonitor() as Display;
        let recorder = Recorder::start(
            display,
            Rect::between((0, 0), (320, 240)),
            Options::load(&Prefs::memory()),
        )?;
        thread::sleep(Duration::from_secs(1));
        let live_bytes = recorder.bytes();
        let gif = recorder.stop()?;
        let data = std::fs::read(&gif.path);
        std::fs::remove_file(&gif.path)?;
        let data = data?;
        assert_eq!(
            gif.path.extension().and_then(|ext| ext.to_str()),
            Some("gif")
        );
        assert!(!gif.path.with_extension("gif.part").exists());
        assert!(live_bytes > 0 && live_bytes <= gif.bytes);
        assert_eq!(gif.bytes, data.len() as u64);
        let mut reader = gif::DecodeOptions::new().read_info(data.as_slice())?;
        assert_eq!((reader.width(), reader.height()), (320, 240));
        assert!(reader.read_next_frame()?.is_some());
        while reader.read_next_frame()?.is_some() {}
        Ok(())
    }
}
