use std::time::Instant;

use windows::AI::MachineLearning::{LearningModel, LearningModelSession};
use windows::core::{HSTRING, h};

use crate::log::log;
use crate::shot::{Point, Rect};

use super::image::{ENLARGEMENT, Image, aligned_size};
use super::winml::{self, Device};
use super::{Error, Line, center_y};

static DETECTOR: &[u8] = include_bytes!("../../models/PP-OCRv6_det_small.onnx");
static RECOGNIZER: &[u8] = include_bytes!("../../models/PP-OCRv6_rec_medium.onnx");

const DET_MAP_THRESHOLD: f32 = 0.3;
const DET_MIN_BOX_SCORE: f64 = 0.5;
const DET_UNCLIP_RATIO: f64 = 1.6;
const DET_MAX_CANDIDATES: usize = 1000;
const DET_MIN_COMPONENT_SIDE: usize = 3;
const DET_MIN_UNCLIPPED_SIDE: f64 = 5.0;
const DET_MIN_MAPPED_SIDE: u32 = 4;
const DET_MIN_INPUT_SIDE: f64 = 736.0;

const REC_HEIGHT: usize = 48;
const REC_CLASSES: usize = 18710;
const REC_BATCH: usize = 6;
const REC_MIN_WIDTH: usize = 320;
const REC_MAX_WIDTH: f64 = 4096.0;
const REC_MIN_CONFIDENCE: f64 = 0.5;
const REC_CHARACTER_KEY: &HSTRING = h!("character");

const TILE_SIZE: Point = (1024, 768);
const TILE_OVERLAP: Point = (192, 128);
const TILE_CONTEXT: u32 = 128;

pub(super) struct Engine {
    device: Device,
    sessions: Sessions,
}

struct Sessions {
    detector: LearningModelSession,
    recognizer: LearningModelSession,
    characters: Vec<String>,
}

impl Engine {
    pub(super) fn load(device: Device) -> windows::core::Result<Self> {
        match Self::on_device(device) {
            Err(error) if device == Device::Auto => {
                log!("ocr GPU load failed: {error}");
                Self::on_device(Device::Cpu)
            }
            result => result,
        }
    }

    fn on_device(device: Device) -> windows::core::Result<Self> {
        let start = Instant::now();
        let sessions = Sessions::load(device)?;
        let name = if device == Device::Cpu { "CPU" } else { "GPU" };
        log!("ocr device={name} load_ms={}", start.elapsed().as_millis());
        Ok(Self { device, sessions })
    }

    pub(super) fn read(&mut self, size: Point, rgba: Vec<u8>) -> Result<Vec<Line>, Error> {
        let start = Instant::now();
        let Some(image) = Image::from_rgba(size, &rgba)? else {
            log!(
                "ocr image={}x{} lines=0 detect_ms=0 recognize_ms=0",
                size.0,
                size.1
            );
            return Ok(Vec::new());
        };
        drop(rgba);
        match self.sessions.read(start, &image) {
            Err(error) if self.device == Device::Auto => {
                log!("ocr GPU inference failed: {error}");
                let cpu = Self::on_device(Device::Cpu).map_err(|source| Error::Model {
                    operation: "load CPU OCR models",
                    source,
                })?;
                *self = cpu;
                self.sessions.read(Instant::now(), &image)
            }
            result => result,
        }
    }
}

impl Sessions {
    fn load(device: Device) -> windows::core::Result<Self> {
        let device = device.create()?;
        let detector = winml::load(DETECTOR)?;
        let detector = LearningModelSession::CreateFromModelOnDevice(&detector, &device)?;
        let recognizer = winml::load(RECOGNIZER)?;
        let characters = ctc_alphabet(&recognizer)?;
        let recognizer = LearningModelSession::CreateFromModelOnDevice(&recognizer, &device)?;
        Ok(Self {
            detector,
            recognizer,
            characters,
        })
    }

    fn read(&self, start: Instant, image: &Image) -> Result<Vec<Line>, Error> {
        let boxes = join_line_fragments(self.detect(image)?, FragmentJoin::Nearby);
        let boxes = boxes
            .into_iter()
            .map(|rect| image.complete_line(rect))
            .collect();
        let boxes = join_line_fragments(boxes, FragmentJoin::Overlapping);
        let detect_ms = start.elapsed().as_millis();
        let start = Instant::now();
        let mut lines = self.recognize(image, boxes)?;
        for line in &mut lines {
            let point = |(x, y): Point| (x.div_ceil(ENLARGEMENT), y.div_ceil(ENLARGEMENT));
            line.rect = Rect {
                min: point(line.rect.min),
                max: point(line.rect.max),
            };
        }
        let (w, h) = image.size;
        log!(
            "ocr image={w}x{h} lines={} detect_ms={detect_ms} recognize_ms={}",
            lines.len(),
            start.elapsed().as_millis()
        );
        Ok(lines)
    }

    fn detect(&self, image: &Image) -> Result<Vec<Rect>, Error> {
        let mut boxes = Vec::new();
        let (xs, ys) = tile_axes(image.size);
        for y in &ys {
            for x in &xs {
                let window = Rect {
                    min: (x.start, y.start),
                    max: (x.end, y.end),
                };
                let Some(content) = image.content_bounds(window) else {
                    continue;
                };
                let margin = TILE_CONTEXT;
                let source = Rect {
                    min: (
                        content.min.0.saturating_sub(margin).max(window.min.0),
                        content.min.1.saturating_sub(margin).max(window.min.1),
                    ),
                    max: (
                        (content.max.0 + margin).min(window.max.0),
                        (content.max.1 + margin).min(window.max.1),
                    ),
                };
                let tile = image.upscale(source);
                let padded = tile.padded();
                let (work, top) = padded.as_ref().map_or((&tile, 0), |(im, top)| (im, *top));
                let to_image = |(x, y): Point| {
                    (
                        ENLARGEMENT * source.min.0 + x,
                        ENLARGEMENT * source.min.1 + y.saturating_sub(top).min(tile.size.1),
                    )
                };
                for found in self.detect_tile(work)? {
                    let rect = Rect {
                        min: to_image(found.min),
                        max: to_image(found.max),
                    };
                    if rect.size().1 >= DET_MIN_MAPPED_SIDE
                        && (ENLARGEMENT * y.core_start..ENLARGEMENT * y.core_end)
                            .contains(&center_y(rect))
                        && rect.min.0 < ENLARGEMENT * x.core_end
                        && rect.max.0 > ENLARGEMENT * x.core_start
                    {
                        boxes.push(rect);
                    }
                }
            }
        }
        Ok(boxes)
    }

    fn detect_tile(&self, image: &Image) -> Result<Vec<Rect>, Error> {
        let (w, h) = image.size;
        let gain = (DET_MIN_INPUT_SIDE / f64::from(w.min(h)))
            .max(1.0)
            .min(f64::from(ENLARGEMENT * TILE_SIZE.0) / f64::from(w))
            .min(f64::from(ENLARGEMENT * TILE_SIZE.1) / f64::from(h));
        let (det_w, det_h) = aligned_size(image.size, gain);
        let (width, height) = (det_w as usize, det_h as usize);
        let mut input = vec![0.0; 3 * width * height];
        image.tensor(image.rect(), (det_w, det_h), width, &mut input);
        let shape = [1, 3, i64::from(det_h), i64::from(det_w)];
        let (out, scores) = winml::evaluate::<4>(&self.detector, &shape, &input)?;
        if out != [1, 1, height, width] || scores.len() != width * height {
            return Err(Error::Output("unexpected OCR detector output shape"));
        }
        Ok(detection_boxes(&scores, width, height, image.size))
    }

    fn recognize(&self, image: &Image, boxes: Vec<Rect>) -> Result<Vec<Line>, Error> {
        let mut crops: Vec<_> = boxes
            .into_iter()
            .map(|rect| {
                let (w, h) = rect.size();
                let ideal = REC_HEIGHT as f64 * (f64::from(w) / f64::from(h));
                (ideal.min(REC_MAX_WIDTH), rect)
            })
            .collect();
        crops.sort_by(|a, b| a.0.total_cmp(&b.0));
        let mut lines = Vec::new();
        for batch in crops.chunks(REC_BATCH) {
            let width = (batch.last().unwrap().0 as usize).max(REC_MIN_WIDTH);
            let area = 3 * REC_HEIGHT * width;
            let mut input = vec![0.0; batch.len() * area];
            for (&(ideal, rect), slot) in batch.iter().zip(input.chunks_exact_mut(area)) {
                let w = (ideal.ceil() as usize).min(width);
                let size = (w as u32, REC_HEIGHT as u32);
                image.crop_tensor(rect, size, width, slot);
            }
            let shape = [batch.len() as i64, 3, REC_HEIGHT as i64, width as i64];
            let ([n, steps, classes], scores) =
                winml::evaluate::<3>(&self.recognizer, &shape, &input)?;
            if n != batch.len()
                || classes != REC_CLASSES
                || steps == 0
                || scores.len() != n * steps * classes
            {
                return Err(Error::Output("unexpected OCR recognizer output shape"));
            }
            for (&(_, rect), slot) in batch.iter().zip(scores.chunks_exact(steps * classes)) {
                if let Some(text) = self.decode(slot) {
                    lines.push(Line { text, rect });
                }
            }
        }
        Ok(lines)
    }

    fn decode(&self, scores: &[f32]) -> Option<String> {
        let mut text = String::new();
        let (mut previous, mut confidence, mut count) = (0, 0.0, 0);
        for step in scores.as_chunks::<REC_CLASSES>().0 {
            let (mut class, mut score) = (0, step[0]);
            for (id, &candidate) in step.iter().enumerate().skip(1) {
                if candidate > score {
                    (class, score) = (id, candidate);
                }
            }
            if class != 0 && class != previous {
                text.push_str(&self.characters[class]);
                confidence += f64::from(score);
                count += 1;
            }
            previous = class;
        }
        (confidence >= f64::from(count) * REC_MIN_CONFIDENCE && !text.trim().is_empty())
            .then_some(text)
    }
}

fn ctc_alphabet(recognizer: &LearningModel) -> windows::core::Result<Vec<String>> {
    let metadata = recognizer.Metadata()?.Lookup(REC_CHARACTER_KEY)?;
    let characters: Vec<_> = std::iter::once("")
        .chain(metadata.to_string().lines())
        .chain(std::iter::once(" "))
        .map(str::to_owned)
        .collect();
    if characters.len() != REC_CLASSES {
        return Err(windows::core::Error::new(
            windows::Win32::Foundation::E_FAIL,
            "unexpected OCR character count",
        ));
    }
    Ok(characters)
}

pub(super) struct TileAxis {
    pub(super) start: u32,
    end: u32,
    core_start: u32,
    pub(super) core_end: u32,
}

pub(super) fn tile_axes((width, height): Point) -> (Vec<TileAxis>, Vec<TileAxis>) {
    (
        tiles(width, TILE_SIZE.0, TILE_OVERLAP.0),
        tiles(height, TILE_SIZE.1, TILE_OVERLAP.1),
    )
}

fn tiles(length: u32, limit: u32, overlap: u32) -> Vec<TileAxis> {
    let span = length.saturating_sub(limit);
    let steps = span.div_ceil(limit - overlap);
    let start = |i: u32| (u64::from(span) * u64::from(i) / u64::from(steps.max(1))) as u32;
    (0..=steps)
        .map(|i| TileAxis {
            start: start(i),
            end: (start(i) + limit).min(length),
            core_start: if i == 0 {
                0
            } else {
                (start(i) + start(i - 1) + limit) / 2
            },
            core_end: if i == steps {
                length
            } else {
                (start(i + 1) + start(i) + limit) / 2
            },
        })
        .collect()
}

enum FragmentJoin {
    Nearby,
    Overlapping,
}

fn join_line_fragments(mut boxes: Vec<Rect>, join: FragmentJoin) -> Vec<Rect> {
    boxes.sort_unstable_by_key(|rect| rect.min.0);
    let mut joined: Vec<Rect> = Vec::new();
    for rect in boxes {
        let other = joined.iter_mut().rev().find(|other| {
            let (shorter, taller) = if rect.size().1 <= other.size().1 {
                (rect, **other)
            } else {
                (**other, rect)
            };
            let short = shorter.size().1;
            let tall = taller.size().1;
            let center_gap = center_y(shorter).abs_diff(center_y(taller));
            let within_row = taller.min.1 <= shorter.min.1 && shorter.max.1 <= taller.max.1;
            let same_row = center_gap <= tall / 3
                && (within_row || (tall <= 2 * short && center_gap <= short / 3));
            same_row
                && match join {
                    FragmentJoin::Nearby => {
                        rect.min.0.saturating_sub(other.max.0) <= tall + tall / 2
                    }
                    FragmentJoin::Overlapping => rect.min.0 < other.max.0,
                }
        });
        if let Some(other) = other {
            other.min.1 = other.min.1.min(rect.min.1);
            other.max.0 = other.max.0.max(rect.max.0);
            other.max.1 = other.max.1.max(rect.max.1);
        } else {
            joined.push(rect);
        }
    }
    joined
}

fn dilate_mask_2x2(mask: &mut [bool], width: usize, height: usize) {
    for y in (0..height).rev() {
        for x in (0..width).rev() {
            let i = y * width + x;
            mask[i] |= (x > 0 && mask[i - 1])
                || (y > 0 && mask[i - width])
                || (x > 0 && y > 0 && mask[i - width - 1]);
        }
    }
}

fn detection_boxes(scores: &[f32], width: usize, height: usize, size: Point) -> Vec<Rect> {
    let mut mask: Vec<_> = scores
        .iter()
        .map(|&score| score > DET_MAP_THRESHOLD)
        .collect();
    dilate_mask_2x2(&mut mask, width, height);

    let mut boxes = Vec::new();
    let mut stack = Vec::new();
    let mut candidates = 0;
    for seed in (0..mask.len()).rev() {
        if !mask[seed] {
            continue;
        }
        if candidates == DET_MAX_CANDIDATES {
            break;
        }
        candidates += 1;
        stack.push(seed);
        mask[seed] = false;
        let (mut left, mut top, mut right, mut bottom) = (width, height, 0, 0);
        while let Some(i) = stack.pop() {
            let (x, y) = (i % width, i / width);
            (left, top, right, bottom) = (left.min(x), top.min(y), right.max(x), bottom.max(y));
            for adjacent_y in y.saturating_sub(1)..=(y + 1).min(height - 1) {
                for adjacent_x in x.saturating_sub(1)..=(x + 1).min(width - 1) {
                    let adjacent = adjacent_y * width + adjacent_x;
                    if mask[adjacent] {
                        mask[adjacent] = false;
                        stack.push(adjacent);
                    }
                }
            }
        }
        let (w, h) = (right - left, bottom - top);
        if w.min(h) < DET_MIN_COMPONENT_SIDE {
            continue;
        }
        let score: f64 = (top..=bottom)
            .map(|y| {
                scores[y * width + left..=y * width + right]
                    .iter()
                    .map(|&v| f64::from(v))
                    .sum::<f64>()
            })
            .sum();
        if score < ((w + 1) * (h + 1)) as f64 * DET_MIN_BOX_SCORE {
            continue;
        }
        let pad = (DET_UNCLIP_RATIO * (w * h) as f64 / (2 * (w + h)) as f64).round();
        if w.min(h) as f64 + 2.0 * pad < DET_MIN_UNCLIPPED_SIDE {
            continue;
        }
        let map = |pos: usize, pad: f64, in_side: usize, out_side: u32| {
            ((pos as f64 + pad) * f64::from(out_side) / in_side as f64)
                .round_ties_even()
                .clamp(0.0, f64::from(out_side - 1)) as u32
        };
        let rect = Rect {
            min: (
                map(left, -pad, width, size.0),
                map(top, -pad, height, size.1),
            ),
            max: (
                map(right, pad, width, size.0),
                map(bottom, pad, height, size.1),
            ),
        };
        let (w, h) = rect.size();
        if w.min(h) >= DET_MIN_MAPPED_SIDE {
            boxes.push(rect);
        }
    }
    boxes
}
