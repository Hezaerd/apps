use crate::shot::{Point, Rect};

use super::Error;

type BgrPixel = [u8; 3];

pub(super) const ENLARGEMENT: u32 = 2;

const BLANK_SCANLINE_MARGIN_DIVISOR: u32 = 3;
const INK_REFERENCE_INSET_DIVISOR: u32 = 4;
const LINE_PADDING_DIVISOR: u32 = 5;
const ISOLATION_BAND_GAP_DIVISOR: u32 = 2;
const ISOLATION_INTERNAL_GAP_MULTIPLIER: u32 = 2;
const ISOLATION_MIN_INTERNAL_GAPS: u32 = 2;
const TEXT_FRINGE_MIN: f64 = 0.10;
const FLAT_FRINGE_MAX: f64 = 0.025;
const INK_COLOR_DISTANCE_MAX: f64 = 0.25;

const DETECTOR_PADDING_MIN_HEIGHT: u32 = 30;
const DETECTOR_PADDING_ASPECT_RATIO: u32 = 8;
const TENSOR_VALUE_SCALE: f32 = 127.5;
const TENSOR_VALUE_OFFSET: f32 = 1.0;
const SAMPLE_WEIGHT_BITS: u32 = 11;
const SAMPLE_WEIGHT_SCALE: u32 = 1 << SAMPLE_WEIGHT_BITS;
const DETECTOR_STRIDE: u32 = 32;

pub(super) struct Image {
    pub(super) size: Point,
    pixels: Vec<BgrPixel>,
}

impl Image {
    pub(super) fn from_rgba((w, h): Point, rgba: &[u8]) -> Result<Option<Self>, Error> {
        let length = (w as usize)
            .checked_mul(h as usize)
            .and_then(|n| n.checked_mul(4));
        if length != Some(rgba.len()) || w > u32::MAX / ENLARGEMENT || h > u32::MAX / ENLARGEMENT {
            return Err(Error::InvalidImage);
        }
        if w == 0 || h == 0 {
            return Ok(None);
        }
        Ok(Some(Self {
            size: (w, h),
            pixels: rgba
                .as_chunks::<4>()
                .0
                .iter()
                .map(|px| [px[2], px[1], px[0]])
                .collect(),
        }))
    }

    pub(super) fn content_bounds(&self, rect: Rect) -> Option<Rect> {
        let stride = self.size.0 as usize;
        let (left, right) = (rect.min.0 as usize, rect.max.0 as usize);
        let background = self.pixels[rect.min.1 as usize * stride + left];
        let mut bounds = Rect {
            min: rect.max,
            max: rect.min,
        };
        for y in rect.min.1..rect.max.1 {
            let offset = y as usize * stride;
            let row = &self.pixels[offset + left..offset + right];
            let different = |&pixel: &BgrPixel| pixel != background;
            if let Some(x) = row.iter().position(different) {
                let last = row.iter().rposition(different).unwrap();
                bounds.min.0 = bounds.min.0.min(rect.min.0 + x as u32);
                bounds.max.0 = bounds.max.0.max(rect.min.0 + last as u32 + 1);
                bounds.min.1 = bounds.min.1.min(y);
                bounds.max.1 = y + 1;
            }
        }
        (bounds.min.1 < bounds.max.1).then_some(bounds)
    }

    pub(super) fn complete_line(&self, rect: Rect) -> Rect {
        let source = covering_source_rect(rect);
        let Some(band) = RowBand::find(self, source) else {
            return rect;
        };
        let mut columns = source.min.0..source.max.0;
        let Some(first) = columns.find(|&x| band.has_ink(x)) else {
            return rect;
        };
        let last = (first..source.max.0).rfind(|&x| band.has_ink(x)).unwrap();
        let inset = (last - first) / INK_REFERENCE_INSET_DIVISOR;
        let reference = band.ink_style(first + inset, last + 1 - inset);
        let left = band.complete_edge(first, last, -1, reference.as_ref());
        let right = band.complete_edge(last, first, 1, reference.as_ref());
        if left.ink > right.ink {
            return rect;
        }
        let extended = left.ink < source.min.0 || right.ink >= source.max.0;
        if !extended && !left.trimmed && !right.trimmed {
            return rect;
        }
        let left_x = left
            .ink
            .saturating_sub(band.padding)
            .max(left.blank.min(left.ink));
        let right_x = (right.ink + band.padding).min(right.blank.max(right.ink)) + 1;
        let (left_x, right_x) = (ENLARGEMENT * left_x, ENLARGEMENT * right_x);
        let (top, bottom) = if extended {
            (ENLARGEMENT * band.above, ENLARGEMENT * (band.below + 1))
        } else {
            (rect.min.1, rect.max.1)
        };
        Rect {
            min: (
                if left.trimmed {
                    left_x
                } else {
                    rect.min.0.min(left_x)
                },
                top,
            ),
            max: (
                if right.trimmed {
                    right_x
                } else {
                    rect.max.0.max(right_x)
                },
                bottom,
            ),
        }
    }

    pub(super) fn crop_tensor(&self, rect: Rect, size: Point, stride: usize, output: &mut [f32]) {
        let crop = self.upscale(covering_source_rect(rect));
        let (x, y) = (rect.min.0 % ENLARGEMENT, rect.min.1 % ENLARGEMENT);
        let (w, h) = rect.size();
        crop.tensor(
            Rect {
                min: (x, y),
                max: (x + w, y + h),
            },
            size,
            stride,
            output,
        );
    }

    pub(super) fn upscale(&self, rect: Rect) -> Self {
        let (w, h) = (self.size.0 as usize, self.size.1 as usize);
        let (left, top, right, bottom) = (
            rect.min.0 as usize,
            rect.min.1 as usize,
            rect.max.0 as usize,
            rect.max.1 as usize,
        );
        let first_row = top.saturating_sub(2);
        let past_last_row = (bottom + 2).min(h);
        let width = (right - left) * ENLARGEMENT as usize;
        let height = (bottom - top) * ENLARGEMENT as usize;
        let mut horizontal = Vec::with_capacity(width * (past_last_row - first_row));
        for row in self.pixels[first_row * w..past_last_row * w].chunks_exact(w) {
            for x in left..right {
                let at =
                    |offset: isize| row[(x as isize + offset).clamp(0, w as isize - 1) as usize];
                horizontal.push(cubic_quarter_phase(at(1), at(0), at(-1), at(-2)));
                horizontal.push(cubic_quarter_phase(at(-1), at(0), at(1), at(2)));
            }
        }
        let mut pixels = Vec::with_capacity(width * height);
        for y in top..bottom {
            let row = |offset: isize| {
                let source_y = (y as isize + offset).clamp(0, h as isize - 1) as usize;
                let start = (source_y - first_row) * width;
                &horizontal[start..start + width]
            };
            let [a, b, c, d, e] = [-2, -1, 0, 1, 2].map(row);
            for x in 0..width {
                pixels.push(cubic_quarter_phase(d[x], c[x], b[x], a[x]));
            }
            for x in 0..width {
                pixels.push(cubic_quarter_phase(b[x], c[x], d[x], e[x]));
            }
        }
        Self {
            size: (width as u32, height as u32),
            pixels,
        }
    }

    pub(super) fn rect(&self) -> Rect {
        Rect {
            min: (0, 0),
            max: self.size,
        }
    }

    pub(super) fn padded(&self) -> Option<(Self, u32)> {
        let (w, h) = self.size;
        if h > DETECTOR_PADDING_MIN_HEIGHT && w <= h * DETECTOR_PADDING_ASPECT_RATIO {
            return None;
        }
        let pad = ((w / DETECTOR_PADDING_ASPECT_RATIO).max(DETECTOR_PADDING_MIN_HEIGHT) * 2)
            .abs_diff(h)
            / 2;
        let border = w as usize * pad as usize;
        let mut pixels = vec![[0; 3]; self.pixels.len() + 2 * border];
        pixels[border..border + self.pixels.len()].copy_from_slice(&self.pixels);
        Some((
            Self {
                size: (w, h + 2 * pad),
                pixels,
            },
            pad,
        ))
    }

    pub(super) fn tensor(&self, rect: Rect, size: Point, stride: usize, output: &mut [f32]) {
        let plane = stride * size.1 as usize;
        self.sample(rect, size, |x, y, pixel| {
            let start = y * stride + x;
            for (channel, value) in pixel.into_iter().enumerate() {
                output[channel * plane + start] =
                    f32::from(value) / TENSOR_VALUE_SCALE - TENSOR_VALUE_OFFSET;
            }
        });
    }

    fn sample(&self, rect: Rect, size: Point, mut take: impl FnMut(usize, usize, BgrPixel)) {
        let (w, h) = rect.size();
        let stride = self.size.0 as usize;
        let axis = |i, n, old| {
            let position = ((f64::from(i) + 0.5) * f64::from(old) / f64::from(n) - 0.5)
                .clamp(0.0, f64::from(old) - 1.0);
            let lo = position as u32;
            let hi = (lo + 1).min(old - 1);
            let weight =
                ((position - f64::from(lo)) * f64::from(SAMPLE_WEIGHT_SCALE)).round() as u32;
            (lo as usize, hi as usize, weight)
        };
        let weight_bits = 2 * SAMPLE_WEIGHT_BITS;
        let round = 1 << (weight_bits - 1);
        let xs: Vec<_> = (0..size.0).map(|x| axis(x, size.0, w)).collect();
        for y in 0..size.1 {
            let (y0, y1, weight_y) = axis(y, size.1, h);
            let top = (rect.min.1 as usize + y0) * stride + rect.min.0 as usize;
            let bottom = (rect.min.1 as usize + y1) * stride + rect.min.0 as usize;
            for (x, &(x0, x1, weight_x)) in xs.iter().enumerate() {
                let lerp = |lo, hi, weight| lo * (SAMPLE_WEIGHT_SCALE - weight) + hi * weight;
                let pixel = std::array::from_fn(|c| {
                    let a = lerp(
                        u32::from(self.pixels[top + x0][c]),
                        u32::from(self.pixels[top + x1][c]),
                        weight_x,
                    );
                    let b = lerp(
                        u32::from(self.pixels[bottom + x0][c]),
                        u32::from(self.pixels[bottom + x1][c]),
                        weight_x,
                    );
                    ((lerp(a, b, weight_y) + round) >> weight_bits) as u8
                });
                take(x, y as usize, pixel);
            }
        }
    }
}

fn covering_source_rect(rect: Rect) -> Rect {
    Rect {
        min: (rect.min.0 / ENLARGEMENT, rect.min.1 / ENLARGEMENT),
        max: (
            rect.max.0.div_ceil(ENLARGEMENT),
            rect.max.1.div_ceil(ENLARGEMENT),
        ),
    }
}

fn cubic_quarter_phase(a: BgrPixel, b: BgrPixel, c: BgrPixel, d: BgrPixel) -> BgrPixel {
    std::array::from_fn(|channel| {
        let [a, b, c, d] = [a, b, c, d].map(|p| i32::from(p[channel]));
        ((-9 * a + 111 * b + 29 * c - 3 * d + 64) / 128).clamp(0, 255) as u8
    })
}

struct RowBand<'a> {
    image: &'a Image,
    background: BgrPixel,
    above: u32,
    below: u32,
    detection_height: u32,
    padding: u32,
}

struct LineEdge {
    ink: u32,
    blank: u32,
    trimmed: bool,
}

impl<'a> RowBand<'a> {
    fn find(image: &'a Image, rect: Rect) -> Option<Self> {
        let ((left, top), (right, bottom)) = (rect.min, rect.max);
        let height = bottom - top;
        let stride = image.size.0 as usize;
        let row = |y: u32| {
            let offset = y as usize * stride;
            image.pixels[offset + left as usize..offset + right as usize]
                .iter()
                .copied()
        };
        let background = majority_color((top..bottom).flat_map(row))?;
        let blank = |y| row(y).all(|p| p == background);
        let middle = top + height / 2;
        let margin = height / BLANK_SCANLINE_MARGIN_DIVISOR;
        let above = (top.saturating_sub(margin)..middle)
            .filter(|&y| blank(y))
            .min_by_key(|&y| y.abs_diff(top))?;
        let below = (middle..(bottom + margin + 1).min(image.size.1))
            .filter(|&y| blank(y))
            .min_by_key(|&y| y.abs_diff(bottom - 1))?;
        Some(Self {
            image,
            background,
            above,
            below,
            detection_height: height,
            padding: height.div_ceil(LINE_PADDING_DIVISOR),
        })
    }

    fn pixel(&self, x: u32, y: u32) -> BgrPixel {
        self.image.pixels[y as usize * self.image.size.0 as usize + x as usize]
    }

    fn has_ink(&self, x: u32) -> bool {
        (self.above + 1..self.below).any(|y| self.pixel(x, y) != self.background)
    }

    fn crosses_band(&self, x: u32) -> bool {
        self.pixel(x, self.above) != self.background || self.pixel(x, self.below) != self.background
    }

    fn has_horizontal_rule(&self, x: u32, y: u32) -> bool {
        let color = self.pixel(x, y);
        if color == self.background {
            return false;
        }
        let span = self.detection_height - 1;
        let before = (x.saturating_sub(span)..x)
            .rev()
            .take_while(|&col| self.pixel(col, y) == color)
            .count() as u32;
        let end = x + (span - before);
        end < self.image.size.0 && (x + 1..=end).all(|col| self.pixel(col, y) == color)
    }

    fn blocks_extension(&self, x: u32) -> bool {
        self.crosses_band(x) || (self.above + 1..self.below).any(|y| self.has_horizontal_rule(x, y))
    }

    fn contains_column(&self, x: i64) -> bool {
        (0..i64::from(self.image.size.0)).contains(&x)
    }

    fn ink_style(&self, start: u32, end: u32) -> Option<InkStyle> {
        InkStyle::measure(
            (self.above + 1..self.below).flat_map(|y| (start..end).map(move |x| self.pixel(x, y))),
            self.background,
        )
    }

    fn has_incompatible_ink(&self, a: u32, b: u32, reference: Option<&InkStyle>) -> bool {
        let Some(reference) = reference else {
            return false;
        };
        self.ink_style(a.min(b), a.max(b) + 1)
            .is_some_and(|candidate| {
                (reference.fringe >= TEXT_FRINGE_MIN && candidate.fringe < FLAT_FRINGE_MAX)
                    || candidate.color_distance(reference) > INK_COLOR_DISTANCE_MAX
            })
    }

    fn gap_isolates_run(
        &self,
        gap: u32,
        first: u32,
        last: u32,
        reference: Option<&InkStyle>,
    ) -> bool {
        let band_gap = (self.below - self.above).div_ceil(ISOLATION_BAND_GAP_DIVISOR);
        if !reference.is_some_and(|ink| ink.fringe < TEXT_FRINGE_MIN) || gap < band_gap {
            return false;
        }
        let mut spaces = 0;
        let mut previous = first;
        for x in first + 1..=last {
            if self.has_ink(x) {
                if x > previous + 1 {
                    spaces += 1;
                    if ISOLATION_INTERNAL_GAP_MULTIPLIER * (x - previous - 1) > gap {
                        return false;
                    }
                }
                previous = x;
            }
        }
        spaces >= ISOLATION_MIN_INTERNAL_GAPS
    }

    fn complete_edge(
        &self,
        start: u32,
        other: u32,
        outward: i64,
        reference: Option<&InkStyle>,
    ) -> LineEdge {
        if let Some(ink) = self.trim(start, other, -outward, reference) {
            let blank = if outward < 0 {
                ink.saturating_sub(self.padding)
            } else {
                ink + self.padding
            };
            LineEdge {
                ink,
                blank,
                trimmed: true,
            }
        } else {
            let (ink, blank) = self.extend(start, other, outward, reference);
            LineEdge {
                ink,
                blank,
                trimmed: false,
            }
        }
    }

    fn extend(
        &self,
        start: u32,
        other: u32,
        step: i64,
        reference: Option<&InkStyle>,
    ) -> (u32, u32) {
        let (first, last) = (start.min(other), start.max(other));
        let mut edge = start;
        let mut x = i64::from(edge) + step;
        let mut last_blank = edge;
        loop {
            while self.contains_column(x) && edge.abs_diff(x as u32) <= self.detection_height {
                let col = x as u32;
                if self.has_ink(col) || self.blocks_extension(col) {
                    break;
                }
                last_blank = col;
                x += step;
            }
            if !self.contains_column(x) || edge.abs_diff(x as u32) > self.detection_height {
                break;
            }
            let near = x as u32;
            while self.contains_column(x)
                && !self.blocks_extension(x as u32)
                && self.has_ink(x as u32)
            {
                x += step;
            }
            if self.contains_column(x) && self.blocks_extension(x as u32) {
                break;
            }
            let far = (x - step) as u32;
            let gap = near.abs_diff(edge) - 1;
            let joins_next_run = (1..self.padding)
                .map(|i| x + i64::from(i) * step)
                .take_while(|col| self.contains_column(*col))
                .any(|col| self.has_ink(col as u32));
            if gap >= self.padding
                && (self.has_incompatible_ink(near, far, reference)
                    || (!joins_next_run && self.gap_isolates_run(gap, first, last, reference)))
            {
                break;
            }
            edge = far;
        }
        (edge, last_blank)
    }

    fn trim(&self, start: u32, other: u32, step: i64, reference: Option<&InkStyle>) -> Option<u32> {
        let mut outer = i64::from(start) - step;
        while self.contains_column(outer) && self.has_ink(outer as u32) {
            outer -= step;
        }
        let outer = (outer + step) as u32;
        let mut inner = i64::from(start);
        let other = i64::from(other);
        while inner != other && self.has_ink(inner as u32) {
            inner += step;
        }
        let start_gap = inner;
        while inner != other && !self.has_ink(inner as u32) {
            if self.crosses_band(inner as u32) {
                return None;
            }
            inner += step;
        }
        let gap = inner.abs_diff(start_gap) as u32;
        let candidate_end = (start_gap - step) as u32;
        let inner = inner as u32;
        let other = other as u32;
        (gap >= self.padding
            && (self.has_incompatible_ink(outer, candidate_end, reference)
                || self.gap_isolates_run(gap, inner.min(other), inner.max(other), reference)))
        .then_some(inner)
    }
}

struct InkStyle {
    color: [f64; 3],
    fringe: f64,
}

impl InkStyle {
    fn measure(
        pixels: impl Iterator<Item = BgrPixel> + Clone,
        background: BgrPixel,
    ) -> Option<Self> {
        let deltas = pixels.map(|p| {
            std::array::from_fn::<_, 3, _>(|c| f64::from(p[c]) - f64::from(background[c]))
        });
        let mass = |v: [f64; 3]| v.into_iter().map(f64::abs).sum::<f64>();
        let (sum, total) = deltas.clone().fold(([0.0; 3], 0.0), |(sum, total), v| {
            (std::array::from_fn(|c| sum[c] + v[c]), total + mass(v))
        });
        if total == 0.0 {
            return None;
        }
        let color = sum.map(|x| x / total);
        let fringe = deltas
            .map(|v| {
                let weight = mass(v);
                mass(std::array::from_fn(|c| v[c] - weight * color[c]))
            })
            .sum::<f64>()
            / total;
        Some(Self { color, fringe })
    }

    fn color_distance(&self, other: &Self) -> f64 {
        (0..3).map(|c| (self.color[c] - other.color[c]).abs()).sum()
    }
}

fn majority_color(pixels: impl Iterator<Item = BgrPixel> + Clone) -> Option<BgrPixel> {
    let mut candidate = pixels.clone().next()?;
    let mut balance = 0;
    for color in pixels.clone() {
        if balance == 0 {
            candidate = color;
        }
        if color == candidate {
            balance += 1;
        } else {
            balance -= 1;
        }
    }
    let (mut matching, mut others) = (0, 0);
    for color in pixels {
        if color == candidate {
            matching += 1;
        } else {
            others += 1;
        }
    }
    (matching > others).then_some(candidate)
}

pub(super) fn aligned_size((w, h): Point, ratio: f64) -> Point {
    let align = |side| {
        (((f64::from(side) * ratio).floor() / f64::from(DETECTOR_STRIDE)).round_ties_even() as u32)
            .max(1)
            * DETECTOR_STRIDE
    };
    (align(w), align(h))
}
