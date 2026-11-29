use tiny_skia::{FillRule, LineCap, LineJoin, Paint, PathBuilder, PixmapMut, Transform};

use crate::shot::{Point, Rect, Shot};

pub const STROKE_PT: f32 = 3.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tool {
    Pen,
    Line,
    Arrow,
    Box,
    Redact,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Swatch {
    #[default]
    Red,
    Yellow,
    Green,
    Blue,
    White,
}

impl Swatch {
    pub fn next(self) -> Self {
        match self {
            Self::Red => Self::Yellow,
            Self::Yellow => Self::Green,
            Self::Green => Self::Blue,
            Self::Blue => Self::White,
            Self::White => Self::Red,
        }
    }

    pub fn rgb(self) -> [u8; 3] {
        match self {
            Self::Red => [255, 48, 56],
            Self::Yellow => [255, 219, 66],
            Self::Green => [63, 214, 110],
            Self::Blue => [61, 148, 255],
            Self::White => [255, 255, 255],
        }
    }
}

pub struct Mark {
    pub shape: Stroke,
    pub color: Swatch,
}

pub enum Stroke {
    Pen(Vec<Point>),
    Line(Point, Point),
    Arrow(Point, Point),
    Box(Point, Point),
    Redact(Point, Point),
}

impl Mark {
    pub fn start(tool: Tool, color: Swatch, at: Point) -> Self {
        let shape = match tool {
            Tool::Pen => Stroke::Pen(vec![at]),
            Tool::Line => Stroke::Line(at, at),
            Tool::Arrow => Stroke::Arrow(at, at),
            Tool::Box => Stroke::Box(at, at),
            Tool::Redact => Stroke::Redact(at, at),
        };
        Self { shape, color }
    }

    pub fn extend(&mut self, at: Point) {
        match &mut self.shape {
            Stroke::Pen(points) => {
                if points.last().is_none_or(|&last| distance(last, at) >= 2.0) {
                    points.push(at);
                }
            }
            Stroke::Line(_, end)
            | Stroke::Arrow(_, end)
            | Stroke::Box(_, end)
            | Stroke::Redact(_, end) => *end = at,
        }
    }

    pub fn is_visible(&self) -> bool {
        match &self.shape {
            Stroke::Pen(points) => points.len() >= 2,
            Stroke::Line(a, b) | Stroke::Arrow(a, b) | Stroke::Box(a, b) => distance(*a, *b) >= 3.0,
            Stroke::Redact(a, b) => a.0 != b.0 && a.1 != b.1 && distance(*a, *b) >= 3.0,
        }
    }

    pub fn redaction(&self, clip: Rect) -> Option<Rect> {
        match self.shape {
            Stroke::Redact(a, b) if self.is_visible() => Rect::between(a, b).intersect(clip),
            _ => None,
        }
    }
}

fn distance(a: Point, b: Point) -> f32 {
    (a.0.abs_diff(b.0) as f32).hypot(a.1.abs_diff(b.1) as f32)
}

#[derive(Clone, Copy)]
pub enum Cap {
    Round,
    Butt,
}

pub enum Primitive {
    Polyline {
        points: Vec<[f32; 2]>,
        closed: bool,
        cap: Cap,
    },
    Polygon([[f32; 2]; 3]),
}

pub fn primitives(mark: &Mark, width: f32) -> Vec<Primitive> {
    if !mark.is_visible() {
        return Vec::new();
    }
    let center = |(x, y): Point| [x as f32 + 0.5, y as f32 + 0.5];
    let polyline = |points, closed, cap| Primitive::Polyline {
        points,
        closed,
        cap,
    };
    match &mark.shape {
        Stroke::Pen(points) => vec![polyline(
            points.iter().copied().map(center).collect(),
            false,
            Cap::Round,
        )],
        Stroke::Line(a, b) => vec![polyline(vec![center(*a), center(*b)], false, Cap::Round)],
        Stroke::Box(a, b) => {
            let [x1, y1] = center(*a);
            let [x2, y2] = center(*b);
            if x1 == x2 || y1 == y2 {
                vec![polyline(vec![[x1, y1], [x2, y2]], false, Cap::Round)]
            } else {
                vec![polyline(
                    vec![[x1, y1], [x2, y1], [x2, y2], [x1, y2]],
                    true,
                    Cap::Round,
                )]
            }
        }
        Stroke::Arrow(a, b) => {
            let start = center(*a);
            let tip = center(*b);
            let (dx, dy) = (tip[0] - start[0], tip[1] - start[1]);
            let length = dx.hypot(dy);
            let (ux, uy) = (dx / length, dy / length);
            let head = (width * 3.5).min(length * 0.8);
            let half = head * 0.55;
            let base = [tip[0] - ux * head, tip[1] - uy * head];
            let shaft_end = [base[0] + ux * head * 0.2, base[1] + uy * head * 0.2];
            vec![
                polyline(vec![start, shaft_end], false, Cap::Butt),
                Primitive::Polygon([
                    tip,
                    [base[0] - uy * half, base[1] + ux * half],
                    [base[0] + uy * half, base[1] - ux * half],
                ]),
            ]
        }
        Stroke::Redact(..) => Vec::new(),
    }
}

pub fn redaction_block_px(scale: f64) -> u32 {
    (10.0 * scale).round().max(4.0) as u32
}

pub fn pixelate_blocks(
    base: &[u8],
    frame_size: Point,
    area: Rect,
    block_px: u32,
) -> Vec<(Rect, [u8; 3])> {
    let Some(area) = area.intersect(Rect::between((0, 0), frame_size)) else {
        return Vec::new();
    };
    let (w, h) = frame_size;
    let stride = w as usize * 4;
    let first = |coord| coord / block_px * block_px;
    let mut blocks = Vec::new();
    for y in (first(area.min.1)..area.max.1).step_by(block_px as usize) {
        let bottom = y.saturating_add(block_px).min(h);
        for x in (first(area.min.0)..area.max.0).step_by(block_px as usize) {
            let right = x.saturating_add(block_px).min(w);
            let fill = Rect {
                min: (x.max(area.min.0), y.max(area.min.1)),
                max: (right.min(area.max.0), bottom.min(area.max.1)),
            };
            // A one-pixel corner cell also samples its neighbor.
            let sample_left = if right - x == 1 && bottom - y == 1 {
                x.saturating_sub(1)
            } else {
                x
            };
            let mut sums = [0u64; 3];
            for row in y as usize..bottom as usize {
                let pixels = &base
                    [row * stride + sample_left as usize * 4..row * stride + right as usize * 4];
                for &[r, g, b, _] in pixels.as_chunks::<4>().0 {
                    sums[0] += u64::from(r);
                    sums[1] += u64::from(g);
                    sums[2] += u64::from(b);
                }
            }
            let count = u64::from(right - sample_left) * u64::from(bottom - y);
            blocks.push((fill, sums.map(|sum| ((sum + count / 2) / count) as u8)));
        }
    }
    blocks
}

pub fn burn(base: &[u8], shot: &Shot, rgba: &mut [u8], crop: Rect, marks: &[Mark]) {
    let (w, h) = crop.size();
    let Some(mut pixmap) = PixmapMut::from_bytes(rgba, w, h) else {
        return;
    };
    let transform = Transform::from_translate(-(crop.min.0 as f32), -(crop.min.1 as f32));
    let width = STROKE_PT * shot.scale as f32;
    for mark in marks {
        if let Some(area) = mark.redaction(crop) {
            for (block, [r, g, b]) in
                pixelate_blocks(base, shot.size_px, area, redaction_block_px(shot.scale))
            {
                let left = (block.min.0 - crop.min.0) as usize;
                let right = (block.max.0 - crop.min.0) as usize;
                let stride = w as usize;
                for y in block.min.1 - crop.min.1..block.max.1 - crop.min.1 {
                    let row = y as usize * stride;
                    pixmap.data_mut()[(row + left) * 4..(row + right) * 4]
                        .as_chunks_mut::<4>()
                        .0
                        .fill([r, g, b, 255]);
                }
            }
            continue;
        }
        let [r, g, b] = mark.color.rgb();
        let mut paint = Paint::default();
        paint.set_color_rgba8(r, g, b, 255);
        for primitive in primitives(mark, width) {
            let (points, closed, cap) = match &primitive {
                Primitive::Polyline {
                    points,
                    closed,
                    cap,
                } => (points.as_slice(), *closed, Some(*cap)),
                Primitive::Polygon(points) => (points.as_slice(), true, None),
            };
            let mut path = PathBuilder::new();
            path.move_to(points[0][0], points[0][1]);
            for &[x, y] in &points[1..] {
                path.line_to(x, y);
            }
            if closed {
                path.close();
            }
            let Some(path) = path.finish() else {
                continue;
            };
            if let Some(cap) = cap {
                let stroke = tiny_skia::Stroke {
                    width,
                    line_cap: match cap {
                        Cap::Round => LineCap::Round,
                        Cap::Butt => LineCap::Butt,
                    },
                    line_join: LineJoin::Round,
                    ..Default::default()
                };
                pixmap.stroke_path(&path, &paint, &stroke, transform, None);
            } else {
                pixmap.fill_path(&path, &paint, FillRule::Winding, transform, None);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const CROP: Rect = Rect {
        min: (10, 10),
        max: (34, 34),
    };
    const BACKGROUND: [u8; 4] = [19, 28, 37, 255];
    const RED: [u8; 4] = [255, 48, 56, 255];
    const SHOT: Shot = Shot {
        display: 0,
        origin_px: (0, 0),
        size_px: (40, 40),
        scale: 1.0,
    };

    fn render(shapes: impl IntoIterator<Item = Stroke>) -> Vec<u8> {
        render_on(&BACKGROUND.repeat(40 * 40), shapes)
    }

    fn render_on(base: &[u8], shapes: impl IntoIterator<Item = Stroke>) -> Vec<u8> {
        let marks: Vec<_> = shapes
            .into_iter()
            .map(|shape| Mark {
                shape,
                color: Swatch::Red,
            })
            .collect();
        let (_, _, mut rgba) = crate::shot::crop(&SHOT, base, CROP);
        burn(base, &SHOT, &mut rgba, CROP, &marks);
        rgba
    }

    fn pixel(rgba: &[u8], (x, y): Point) -> &[u8] {
        let offset = ((y - CROP.min.1) * CROP.size().0 + x - CROP.min.0) as usize * 4;
        &rgba[offset..offset + 4]
    }

    #[test]
    fn box_colors_the_outline_and_clips_at_crop_edges() {
        let rgba = render([Stroke::Box((6, 14), (26, 28))]);
        assert_eq!(rgba.len(), 24 * 24 * 4);
        assert_eq!(pixel(&rgba, (10, 14)), RED);
        assert_eq!(pixel(&rgba, (26, 20)), RED);
        assert_eq!(pixel(&rgba, (20, 20)), BACKGROUND);
        assert_eq!(pixel(&rgba, (31, 20)), BACKGROUND);
        assert_eq!(pixel(&rgba, (33, 13)), BACKGROUND);
    }

    #[test]
    fn arrow_colors_the_tip_pixel_and_short_head_stays_between_endpoints() {
        let rgba = render([Stroke::Arrow((14, 20), (18, 20))]);
        assert_eq!(pixel(&rgba, (13, 20)), BACKGROUND);
        assert!(pixel(&rgba, (18, 20))[0] > BACKGROUND[0]);
        assert_eq!(pixel(&rgba, (19, 20)), BACKGROUND);
    }

    #[test]
    fn pen_and_line_color_each_segment() {
        let rgba = render([
            Stroke::Pen(vec![(13, 14), (23, 14), (23, 22)]),
            Stroke::Line((14, 27), (28, 27)),
        ]);
        assert_eq!(pixel(&rgba, (18, 14)), RED);
        assert_eq!(pixel(&rgba, (23, 18)), RED);
        assert_eq!(pixel(&rgba, (21, 27)), RED);
    }

    #[test]
    fn taps_and_short_drags_leave_pixels_unchanged() {
        let rgba = render([
            Stroke::Pen(vec![(13, 14)]),
            Stroke::Line((16, 14), (18, 14)),
            Stroke::Arrow((18, 20), (19, 21)),
            Stroke::Box((24, 24), (26, 26)),
            Stroke::Redact((24, 24), (24, 24)),
            Stroke::Redact((24, 24), (26, 26)),
        ]);
        let (pixels, _) = rgba.as_chunks::<4>();
        assert!(pixels.iter().all(|pixel| *pixel == BACKGROUND));
    }

    #[test]
    fn blocks_sample_the_fixed_grid_and_fill_only_the_dragged_area() {
        let base: Vec<_> = (0..8)
            .flat_map(|y| (0..8).flat_map(move |x| [x * 2, y * 2, x + y, 255]))
            .collect();
        let blocks = pixelate_blocks(&base, (8, 8), Rect::between((2, 3), (7, 5)), 4);
        assert_eq!(
            blocks,
            [
                (Rect::between((2, 3), (4, 4)), [3, 3, 3]),
                (Rect::between((4, 3), (7, 4)), [11, 3, 7]),
                (Rect::between((2, 4), (4, 5)), [3, 11, 7]),
                (Rect::between((4, 4), (7, 5)), [11, 11, 11]),
            ]
        );
        assert_eq!(redaction_block_px(1.25), 13);
        assert_eq!(redaction_block_px(0.25), 4);
    }

    #[test]
    fn redaction_export_replaces_every_covered_checkerboard_pixel() {
        let base: Vec<_> = (0..40)
            .flat_map(|y| {
                (0..40).flat_map(move |x| {
                    let v = if (x + y) % 2 == 0 { 10 } else { 210 };
                    [v, v, v, 255]
                })
            })
            .collect();
        let unmarked = render_on(&base, []);
        let rgba = render_on(&base, [Stroke::Redact((31, 23), (8, 13))]);
        for y in CROP.min.1..CROP.max.1 {
            for x in CROP.min.0..CROP.max.0 {
                if (8..31).contains(&x) && (13..23).contains(&y) {
                    assert_eq!(pixel(&rgba, (x, y)), [110, 110, 110, 255]);
                    assert_ne!(pixel(&rgba, (x, y)), pixel(&unmarked, (x, y)));
                } else {
                    assert_eq!(pixel(&rgba, (x, y)), pixel(&unmarked, (x, y)));
                }
            }
        }
    }

    #[test]
    fn redaction_covers_earlier_arrows_and_keeps_later_arrows() {
        let arrow = || Stroke::Arrow((12, 20), (30, 20));
        let redact = || Stroke::Redact((14, 15), (27, 25));
        let covered = render([arrow(), redact()]);
        let on_top = render([redact(), arrow()]);
        let arrow_only = render([arrow()]);
        for y in 15..25 {
            for x in 14..27 {
                assert_eq!(pixel(&covered, (x, y)), BACKGROUND);
                assert_eq!(pixel(&on_top, (x, y)), pixel(&arrow_only, (x, y)));
            }
        }
        assert_ne!(pixel(&on_top, (18, 20)), BACKGROUND);
        assert_ne!(pixel(&covered, (13, 20)), BACKGROUND);
    }
}
