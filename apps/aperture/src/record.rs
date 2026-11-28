use std::borrow::Cow;
use std::collections::HashMap;
use std::ffi::OsString;
use std::fs::{self, File};
use std::io::{self, BufWriter, Write};
use std::os::windows::{ffi::OsStringExt, io::AsRawHandle};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use std::sync::mpsc::{Receiver, RecvTimeoutError, SyncSender, TrySendError, sync_channel};
use std::sync::{Arc, OnceLock};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use gif::{DisposalMethod, Encoder, EncodingError, Frame, Repeat};
use rune::prefs::Prefs;
use windows_capture::capture::{CaptureControl, Context, GraphicsCaptureApiHandler};
use windows_capture::encoder::{
    AudioSettingsBuilder, ContainerSettingsBuilder, VideoEncoder, VideoSettingsBuilder,
    VideoSettingsSubType,
};
use windows_capture::frame::Frame as CaptureFrame;
use windows_capture::graphics_capture_api::InternalCaptureControl;
use windows_capture::monitor::Monitor;
use windows_capture::settings::{
    ColorFormat, CursorCaptureSettings, DirtyRegionSettings, DrawBorderSettings,
    MinimumUpdateIntervalSettings, SecondaryWindowSettings, Settings,
};
use windows_sys::Win32::Storage::FileSystem::GetFinalPathNameByHandleW;

use crate::io::PendingSave;
use crate::shot::{Display, Point, Rect};

const CENTISECOND_NS: i128 = 10_000_000;
const MIN_DELAY: i128 = 2;
const MAX_DELAY: i128 = u16::MAX as i128;
const TRANSPARENT: u8 = 0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Format {
    Gif,
    Mp4,
}

pub struct Choice<T: 'static> {
    pub key: &'static str,
    pub values: &'static [T],
    pub default: T,
}

impl Format {
    fn extension(self) -> &'static str {
        match self {
            Self::Gif => "gif",
            Self::Mp4 => "mp4",
        }
    }

    pub fn fps(self) -> Choice<u32> {
        match self {
            Self::Gif => Choice {
                key: "gif_fps",
                values: &[10, 15, 30],
                default: 15,
            },
            Self::Mp4 => Choice {
                key: "video_fps",
                values: &[30, 60],
                default: 30,
            },
        }
    }

    pub fn cursor_key(self) -> &'static str {
        match self {
            Self::Gif => "gif_show_cursor",
            Self::Mp4 => "video_show_cursor",
        }
    }

    pub fn limit(self) -> Choice<u64> {
        match self {
            Self::Gif => Choice {
                key: "gif_limit_seconds",
                values: &[30, 60, 300],
                default: 60,
            },
            Self::Mp4 => Choice {
                key: "video_limit_seconds",
                values: &[300, 900, 3600],
                default: 900,
            },
        }
    }
}

pub struct Options {
    pub fps: u32,
    pub limit: Duration,
    pub cursor: bool,
}

impl Options {
    pub fn load(prefs: &Prefs, format: Format) -> Self {
        let fps = format.fps();
        let fps = prefs
            .get(fps.key)
            .filter(|value| fps.values.contains(value))
            .unwrap_or(fps.default);
        let limit = format.limit();
        let seconds = prefs
            .get(limit.key)
            .filter(|value| limit.values.contains(value))
            .unwrap_or(limit.default);
        Self {
            fps,
            limit: Duration::from_secs(seconds),
            cursor: prefs.get(format.cursor_key()).unwrap_or(true),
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

pub struct Clip {
    pub path: PathBuf,
    pub bytes: u64,
    pub format: Format,
}

pub struct Recorder {
    workers: Option<Workers>,
    clock: Arc<RecordingClock>,
    limit: Duration,
    bytes: Arc<AtomicU64>,
}

#[derive(Default)]
struct RecordingClock {
    started: OnceLock<Instant>,
    stopped: OnceLock<Instant>,
}

struct Workers {
    capture: CaptureControl<Capture, io::Error>,
    sender: SyncSender<Encode>,
    encoder: JoinHandle<io::Result<Option<Clip>>>,
}

struct EvenRect(Rect);

impl EvenRect {
    fn round_down(rect: Rect) -> io::Result<Self> {
        let (width, height) = rect.size();
        if width < 2 || height < 2 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "video region must be at least 2 by 2 pixels",
            ));
        }
        Ok(Self(Rect {
            min: rect.min,
            max: (rect.max.0 - width % 2, rect.max.1 - height % 2),
        }))
    }
}

enum Region {
    Gif(Rect),
    Mp4(EvenRect),
}

impl Region {
    fn rect(&self) -> Rect {
        match self {
            Self::Gif(rect) => *rect,
            Self::Mp4(EvenRect(rect)) => *rect,
        }
    }
}

enum Encode {
    Frame(Instant, Vec<u8>),
    Finish(Instant),
}

impl Recorder {
    /// `rect` is in physical pixels relative to `display`.
    pub fn start(
        display: Display,
        rect: Rect,
        format: Format,
        options: Options,
    ) -> io::Result<Self> {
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

        let (region, color) = match format {
            Format::Gif => (Region::Gif(rect), ColorFormat::Rgba8),
            Format::Mp4 => (Region::Mp4(EvenRect::round_down(rect)?), ColorFormat::Bgra8),
        };
        let (save, file) = PendingSave::new(format.extension())?;
        let (sender, receiver) = sync_channel(2);
        let bytes = Arc::new(AtomicU64::new(0));
        let clock = Arc::new(RecordingClock::default());
        if format == Format::Gif {
            clock.started.get_or_init(Instant::now);
        }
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
            color,
            Capture {
                rect: region.rect(),
                sender: sender.clone(),
            },
        );
        let capture = Capture::start_free_threaded(settings).map_err(io::Error::other)?;
        let live_bytes = Arc::clone(&bytes);
        let encoder_clock = Arc::clone(&clock);
        let encoder = match thread::Builder::new()
            .name("aperture-encoder".into())
            .spawn(move || {
                encode(
                    receiver,
                    region,
                    options.fps,
                    save,
                    file,
                    live_bytes,
                    &encoder_clock,
                )
            }) {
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
            clock,
            limit: options.limit,
            bytes,
        })
    }

    /// Returns the number of bytes written to the part file.
    pub fn bytes(&self) -> u64 {
        self.bytes.load(Relaxed)
    }

    pub fn elapsed(&self) -> Duration {
        self.clock
            .started
            .get()
            .map_or(Duration::ZERO, Instant::elapsed)
    }

    pub fn remaining(&self) -> Duration {
        self.limit.saturating_sub(self.elapsed())
    }

    pub fn is_finished(&self) -> bool {
        self.workers
            .as_ref()
            .is_some_and(|workers| workers.capture.is_finished() || workers.encoder.is_finished())
    }

    /// Returns after the encoder closes and renames the complete clip.
    pub fn stop(mut self) -> io::Result<Clip> {
        self.shutdown(Some(Instant::now()))?.ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::BrokenPipe,
                "recording encoder stopped before finishing",
            )
        })
    }

    pub fn discard(self) {
        drop(self);
    }

    fn shutdown(&mut self, stop_at: Option<Instant>) -> io::Result<Option<Clip>> {
        let Some(Workers {
            capture,
            sender,
            encoder,
        }) = self.workers.take()
        else {
            return Ok(None);
        };
        self.clock
            .stopped
            .get_or_init(|| stop_at.unwrap_or_else(Instant::now));
        let capture_result = capture.stop().map_err(io::Error::other);
        if let (Ok(()), Some(at)) = (&capture_result, stop_at) {
            let _ = sender.send(Encode::Finish(at));
        }
        drop(sender);
        let encoded = encoder.join();
        capture_result?;
        encoded.map_err(|_| io::Error::other("recording encoder thread panicked"))?
    }
}

impl Drop for Recorder {
    fn drop(&mut self) {
        let _ = self.shutdown(None);
    }
}

struct Capture {
    rect: Rect,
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
        let at = Instant::now();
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

struct Mp4Stream {
    encoder: VideoEncoder,
    path: PathBuf,
    fps: u32,
    row_bytes: usize,
    next_frame: u64,
    last_frame: Option<Vec<u8>>,
    next_size_update: Duration,
}

impl Mp4Stream {
    const PROGRESS_INTERVAL: Duration = Duration::from_millis(250);

    fn new(EvenRect(rect): EvenRect, fps: u32, file: File) -> io::Result<Self> {
        let path = part_path(&file)?;
        drop(file);
        let (width, height) = rect.size();
        let bitrate = (u64::from(width) * u64::from(height) * u64::from(fps) / 6)
            .clamp(500_000, 25_000_000) as u32;
        let encoder = VideoEncoder::new(
            VideoSettingsBuilder::new(width, height)
                .sub_type(VideoSettingsSubType::H264)
                .frame_rate(fps)
                .bitrate(bitrate),
            AudioSettingsBuilder::new().disabled(true),
            ContainerSettingsBuilder::new(),
            &path,
        )
        .map_err(io::Error::other)?;
        Ok(Self {
            encoder,
            path,
            fps,
            row_bytes: width as usize * 4,
            next_frame: 0,
            last_frame: None,
            next_size_update: Duration::ZERO,
        })
    }

    fn push(&mut self, at: Duration, mut bgra: Vec<u8>, bytes: &AtomicU64) -> io::Result<()> {
        let midpoint = bgra.len() / 2;
        let (top, bottom) = bgra.split_at_mut(midpoint);
        for (top_row, bottom_row) in top
            .chunks_exact_mut(self.row_bytes)
            .zip(bottom.rchunks_exact_mut(self.row_bytes))
        {
            top_row.swap_with_slice(bottom_row);
        }

        if self.last_frame.is_none() {
            self.last_frame = Some(bgra);
            return self.repeat(at.max(Duration::from_nanos(1)), bytes);
        }
        self.repeat(at, bytes)?;
        self.last_frame = Some(bgra);
        Ok(())
    }

    fn repeat(&mut self, at: Duration, bytes: &AtomicU64) -> io::Result<()> {
        let Some(bgra) = &self.last_frame else {
            return Ok(());
        };
        loop {
            let sample =
                Duration::from_nanos(self.next_frame * 1_000_000_000 / u64::from(self.fps));
            if sample >= at {
                break;
            }
            Self::send(&mut self.encoder, sample, bgra)?;
            self.next_frame += 1;
        }
        self.update_bytes(at, bytes)
    }

    fn update_bytes(&mut self, at: Duration, bytes: &AtomicU64) -> io::Result<()> {
        if at >= self.next_size_update {
            self.next_size_update = at + Self::PROGRESS_INTERVAL;
            bytes.store(fs::metadata(&self.path)?.len(), Relaxed);
        }
        Ok(())
    }

    fn send(encoder: &mut VideoEncoder, at: Duration, bgra: &[u8]) -> io::Result<()> {
        encoder
            .send_frame_buffer(bgra, (at.as_nanos() / 100) as i64)
            .map_err(io::Error::other)
    }

    fn finish(mut self, at: Duration, bytes: &AtomicU64) -> io::Result<()> {
        if self.last_frame.is_none() {
            return Err(io::Error::new(
                io::ErrorKind::UnexpectedEof,
                "no video frames captured",
            ));
        }
        self.repeat(at, bytes)?;
        self.encoder.finish().map_err(io::Error::other)?;
        bytes.store(fs::metadata(&self.path)?.len(), Relaxed);
        Ok(())
    }
}

fn part_path(file: &File) -> io::Result<PathBuf> {
    let mut path = vec![0; 32_768];
    let len = unsafe {
        GetFinalPathNameByHandleW(
            file.as_raw_handle(),
            path.as_mut_ptr(),
            path.len() as u32,
            0,
        )
    } as usize;
    if len == 0 {
        return Err(io::Error::last_os_error());
    }
    let path = path
        .get(..len)
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "recording path is too long"))?;
    Ok(PathBuf::from(OsString::from_wide(path)))
}

enum Sink {
    Gif(GifStream<BufWriter<CountedFile>>),
    Mp4(Mp4Stream),
}

impl Sink {
    fn new(region: Region, fps: u32, file: File, bytes: Arc<AtomicU64>) -> io::Result<Self> {
        match region {
            Region::Gif(rect) => {
                let out = BufWriter::new(CountedFile { file, bytes });
                let mut stream = GifStream::new(out, rect.size())?;
                stream.encoder.get_mut().flush()?;
                Ok(Self::Gif(stream))
            }
            Region::Mp4(rect) => Ok(Self::Mp4(Mp4Stream::new(rect, fps, file)?)),
        }
    }

    fn receive(
        &mut self,
        receiver: &Receiver<Encode>,
        started: Instant,
        stopped: &OnceLock<Instant>,
        bytes: &AtomicU64,
    ) -> io::Result<Option<Encode>> {
        match self {
            Self::Gif(_) => Ok(receiver.recv().ok()),
            Self::Mp4(stream) => loop {
                match receiver.recv_timeout(Mp4Stream::PROGRESS_INTERVAL) {
                    Ok(message) => return Ok(Some(message)),
                    Err(RecvTimeoutError::Disconnected) => return Ok(None),
                    Err(RecvTimeoutError::Timeout) => {
                        let at = started.elapsed();
                        if stopped.get().is_none() {
                            stream.repeat(at, bytes)?;
                        }
                    }
                }
            },
        }
    }

    fn push(&mut self, at: Duration, pixels: Vec<u8>, bytes: &AtomicU64) -> io::Result<()> {
        match self {
            Self::Gif(stream) => {
                stream.push(at, &pixels)?;
                stream.encoder.get_mut().flush()
            }
            Self::Mp4(stream) => stream.push(at, pixels, bytes),
        }
    }

    fn finish(self, at: Duration, bytes: &AtomicU64) -> io::Result<Format> {
        match self {
            Self::Gif(stream) => {
                let end = at.max(stream.last_sample);
                stream.finish(end)?;
                Ok(Format::Gif)
            }
            Self::Mp4(stream) => {
                stream.finish(at, bytes)?;
                Ok(Format::Mp4)
            }
        }
    }
}

fn encode(
    receiver: Receiver<Encode>,
    region: Region,
    fps: u32,
    save: PendingSave,
    file: File,
    bytes: Arc<AtomicU64>,
    clock: &RecordingClock,
) -> io::Result<Option<Clip>> {
    let mut sink = Sink::new(region, fps, file, Arc::clone(&bytes))?;
    let started = *clock.started.get_or_init(Instant::now);
    while let Some(message) = sink.receive(&receiver, started, &clock.stopped, &bytes)? {
        match message {
            Encode::Frame(at, pixels) => {
                if clock.stopped.get().is_none_or(|stop| at <= *stop) {
                    sink.push(at.saturating_duration_since(started), pixels, &bytes)?;
                }
            }
            Encode::Finish(at) => {
                let format = sink.finish(at.saturating_duration_since(started), &bytes)?;
                return Ok(Some(Clip {
                    path: save.persist()?,
                    bytes: bytes.load(Relaxed),
                    format,
                }));
            }
        }
    }
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "uses the Windows video encoder and ffmpeg"]
    fn mp4_preserves_frame_orientation() -> Result<(), Box<dyn std::error::Error>> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("orientation.mp4");
        let width = 216;
        let height = 138;
        let rect = EvenRect::round_down(Rect::between((0, 0), (width, height)))?;
        let bytes = AtomicU64::new(0);
        let mut stream = Mp4Stream::new(rect, 30, File::create(&path)?)?;
        let half_pixels = (width * height / 2) as usize;
        let mut bgra = [0, 0, 255, 255].repeat(half_pixels);
        bgra.extend([255, 0, 0, 255].repeat(half_pixels));
        stream.push(Duration::ZERO, bgra, &bytes)?;
        stream.finish(Duration::from_millis(100), &bytes)?;

        let decoded = std::process::Command::new("ffmpeg")
            .args(["-v", "error", "-i"])
            .arg(&path)
            .args(["-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"])
            .output()?;
        assert!(
            decoded.status.success(),
            "{}",
            String::from_utf8_lossy(&decoded.stderr)
        );
        assert_eq!(decoded.stdout.len(), (width * height * 3) as usize);
        let pixel = |row| {
            let offset = ((row * width + width / 2) * 3) as usize;
            &decoded.stdout[offset..offset + 3]
        };
        let top = pixel(height / 4);
        let bottom = pixel(3 * height / 4);
        assert!(
            top[0] > 200 && top[2] < 50 && bottom[2] > 200 && bottom[0] < 50,
            "expected red above blue, got top RGB {top:?} and bottom RGB {bottom:?}"
        );
        Ok(())
    }

    #[test]
    #[ignore = "uses the Windows video encoder and ffprobe"]
    fn sparse_mp4_samples_keep_the_recorded_duration() -> Result<(), Box<dyn std::error::Error>> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("sparse.mp4");
        let rect = EvenRect::round_down(Rect::between((0, 0), (216, 138)))?;
        let bytes = AtomicU64::new(0);
        let mut stream = Mp4Stream::new(rect, 30, File::create(&path)?)?;
        stream.push(Duration::ZERO, vec![0; 216 * 138 * 4], &bytes)?;
        for tick in 1..8 {
            stream.repeat(Duration::from_millis(tick * 250), &bytes)?;
        }
        stream.finish(Duration::from_secs(2), &bytes)?;
        let probe = std::process::Command::new("ffprobe")
            .args([
                "-v",
                "error",
                "-select_streams",
                "v:0",
                "-show_entries",
                "stream=duration",
                "-of",
                "csv=p=0",
            ])
            .arg(&path)
            .output()?;
        assert!(
            probe.status.success(),
            "{}",
            String::from_utf8_lossy(&probe.stderr)
        );
        let duration: f64 = std::str::from_utf8(&probe.stdout)?.trim().parse()?;
        println!("Sparse 2 s MP4 sample probe: {duration:.3} s decoded");
        assert!((1.95..=2.05).contains(&duration), "{duration} s");
        Ok(())
    }

    #[test]
    fn options_load_independent_format_settings() {
        let mut prefs = Prefs::memory();
        let gif = Options::load(&prefs, Format::Gif);
        let video = Options::load(&prefs, Format::Mp4);
        assert_eq!((gif.fps, gif.limit.as_secs(), gif.cursor), (15, 60, true));
        assert_eq!(
            (video.fps, video.limit.as_secs(), video.cursor),
            (30, 900, true)
        );

        prefs.set("gif_fps", &10).unwrap();
        prefs.set("gif_limit_seconds", &300).unwrap();
        prefs.set("video_fps", &60).unwrap();
        prefs.set("video_limit_seconds", &3600).unwrap();
        prefs.set("gif_show_cursor", &false).unwrap();

        let gif = Options::load(&prefs, Format::Gif);
        let video = Options::load(&prefs, Format::Mp4);
        assert_eq!((gif.fps, gif.limit.as_secs(), gif.cursor), (10, 300, false));
        assert_eq!(
            (video.fps, video.limit.as_secs(), video.cursor),
            (60, 3600, true)
        );
        prefs.set("gif_show_cursor", &true).unwrap();
        prefs.set("video_show_cursor", &false).unwrap();
        assert!(Options::load(&prefs, Format::Gif).cursor);
        assert!(!Options::load(&prefs, Format::Mp4).cursor);
    }

    #[test]
    fn video_region_rounds_down_without_moving_the_origin() {
        let odd = Rect::between((1, 3), (322, 244));
        let even = Rect::between((1, 3), (321, 243));
        assert_eq!(EvenRect::round_down(odd).unwrap().0, even);
        assert_eq!(EvenRect::round_down(even).unwrap().0, even);
        for size in [(1, 240), (320, 1)] {
            assert!(EvenRect::round_down(Rect::between((0, 0), size)).is_err());
        }
    }

    #[test]
    fn gif_sink_writes_a_decodable_clip_and_counts_bytes() -> io::Result<()> {
        let file = tempfile::NamedTempFile::new()?;
        let bytes = Arc::new(AtomicU64::new(0));
        let region = Region::Gif(Rect::between((0, 0), (1, 1)));
        let mut sink = Sink::new(region, 15, file.reopen()?, Arc::clone(&bytes))?;
        let pixel = [20, 50, 100, 255];
        sink.push(Duration::ZERO, pixel.into(), &bytes)?;
        assert!(bytes.load(Relaxed) > 0);
        assert_eq!(sink.finish(Duration::from_millis(70), &bytes)?, Format::Gif);
        let data = fs::read(file.path())?;
        assert_eq!(bytes.load(Relaxed), data.len() as u64);
        assert_eq!(composite(&data), (vec![pixel.into()], vec![7]));
        Ok(())
    }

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
            Format::Gif,
            Options::load(&Prefs::memory(), Format::Gif),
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
        assert_eq!(gif.format, Format::Gif);
        let mut reader = gif::DecodeOptions::new().read_info(data.as_slice())?;
        assert_eq!((reader.width(), reader.height()), (320, 240));
        assert!(reader.read_next_frame()?.is_some());
        while reader.read_next_frame()?.is_some() {}
        println!(
            "GIF 320x240, live {live_bytes} bytes, final {} bytes",
            gif.bytes
        );
        Ok(())
    }

    #[test]
    #[ignore = "captures the primary Windows display and requires ffprobe"]
    fn records_primary_display_region_as_mp4() -> Result<(), Box<dyn std::error::Error>> {
        let display = Monitor::primary()?.as_raw_hmonitor() as Display;
        let recorder = Recorder::start(
            display,
            Rect::between((0, 0), (321, 241)),
            Format::Mp4,
            Options::load(&Prefs::memory(), Format::Mp4),
        )?;
        let deadline = Instant::now() + Duration::from_secs(30);
        let duration = Duration::from_secs(2);
        while recorder.elapsed() < duration && !recorder.is_finished() {
            assert!(Instant::now() < deadline, "MP4 encoder did not start");
            thread::sleep(Duration::from_millis(10));
        }
        let live_bytes = recorder.bytes();
        let elapsed = recorder.elapsed();
        let clip = recorder.stop()?;
        let data = fs::read(&clip.path);
        let probe = std::process::Command::new("ffprobe")
            .args([
                "-v",
                "error",
                "-count_frames",
                "-show_entries",
                "stream=codec_name,width,height,duration,nb_read_frames",
                "-of",
                "csv=p=0",
            ])
            .arg(&clip.path)
            .output();
        fs::remove_file(&clip.path)?;
        let data = data?;
        assert_eq!(clip.format, Format::Mp4);
        assert_eq!(
            clip.path.extension().and_then(|ext| ext.to_str()),
            Some("mp4")
        );
        assert!(!clip.path.with_extension("mp4.part").exists());
        assert_eq!(data.get(4..8), Some(b"ftyp".as_slice()));
        assert_eq!(clip.bytes, data.len() as u64);
        let probe = probe?;
        assert!(
            probe.status.success(),
            "{}",
            String::from_utf8_lossy(&probe.stderr)
        );
        assert!(
            probe.stderr.is_empty(),
            "{}",
            String::from_utf8_lossy(&probe.stderr)
        );
        let stream = String::from_utf8(probe.stdout)?;
        let mut streams = stream.lines();
        let fields: Vec<_> = streams.next().unwrap_or_default().split(',').collect();
        println!("ffprobe: {}", stream.trim());
        assert_eq!(fields.len(), 5);
        assert_eq!(&fields[..3], ["h264", "320", "240"]);
        let duration: f64 = fields[3].parse()?;
        let frames: u32 = fields[4].parse()?;
        println!(
            "MP4 320x240, live {live_bytes} bytes, final {} bytes, {elapsed:.3?} captured, {duration:.3} s decoded, {frames} decoded frames",
            clip.bytes
        );
        assert!(live_bytes > 0 && live_bytes <= clip.bytes);
        assert!((1.8..=2.2).contains(&duration), "{duration} s");
        assert!(frames > 0);
        assert!(streams.all(|stream| stream.ends_with(",N/A")), "{stream}");
        Ok(())
    }
}
