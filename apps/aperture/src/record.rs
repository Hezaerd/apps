use std::borrow::Cow;
use std::collections::HashMap;
use std::io::{self, Write};
use std::time::Duration;

use gif::{DisposalMethod, Encoder, EncodingError, Frame, Repeat};

use crate::shot::{Point, Rect};

const CENTISECOND_NS: i128 = 10_000_000;
const MIN_DELAY: i128 = 2;
const MAX_DELAY: i128 = u16::MAX as i128;
const TRANSPARENT: u8 = 0;

pub struct GifStream<W: Write> {
    encoder: Encoder<W>,
    size: Point,
    rgba_len: usize,
    previous: Vec<u8>,
    pending: Option<(Duration, Frame<'static>)>,
    last_sample: Duration,
    delay_remainder_ns: i128,
}

impl<W: Write> GifStream<W> {
    pub fn new(out: W, (width, height): Point) -> io::Result<Self> {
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
    pub fn push(&mut self, at: Duration, rgba: &[u8]) -> io::Result<()> {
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
    pub fn finish(mut self, at: Duration) -> io::Result<W> {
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
    for (index, rgb) in changed() {
        if let Some(&color) = indices.get(&rgb) {
            buffer[index] = color;
        } else if palette.len() < 256 * 3 {
            let color = (palette.len() / 3) as u8;
            palette.extend_from_slice(&rgb);
            indices.insert(rgb, color);
            buffer[index] = color;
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
}
