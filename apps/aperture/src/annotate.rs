use tiny_skia::{FillRule, LineCap, LineJoin, Paint, PathBuilder, PixmapMut, Transform};

use crate::shot::{Point, Rect};

pub const STROKE_PT: f32 = 3.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tool {
    Pen,
    Line,
    Arrow,
    Box,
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
}

impl Mark {
    pub fn start(tool: Tool, color: Swatch, at: Point) -> Self {
        let shape = match tool {
            Tool::Pen => Stroke::Pen(vec![at]),
            Tool::Line => Stroke::Line(at, at),
            Tool::Arrow => Stroke::Arrow(at, at),
            Tool::Box => Stroke::Box(at, at),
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
            Stroke::Line(_, end) | Stroke::Arrow(_, end) | Stroke::Box(_, end) => *end = at,
        }
    }

    pub fn is_visible(&self) -> bool {
        match &self.shape {
            Stroke::Pen(points) => points.len() >= 2,
            Stroke::Line(a, b) | Stroke::Arrow(a, b) | Stroke::Box(a, b) => distance(*a, *b) >= 3.0,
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
    }
}

pub fn burn(rgba: &mut [u8], crop: Rect, marks: &[Mark], width: f32) {
    let (w, h) = crop.size();
    let Some(mut pixmap) = PixmapMut::from_bytes(rgba, w, h) else {
        return;
    };
    let transform = Transform::from_translate(-(crop.min.0 as f32), -(crop.min.1 as f32));
    for mark in marks {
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

    fn render(shapes: impl IntoIterator<Item = Stroke>) -> Vec<u8> {
        let marks: Vec<_> = shapes
            .into_iter()
            .map(|shape| Mark {
                shape,
                color: Swatch::Red,
            })
            .collect();
        let (w, h) = CROP.size();
        let mut rgba = BACKGROUND.repeat((w * h) as usize);
        burn(&mut rgba, CROP, &marks, 3.0);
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
        ]);
        let (pixels, _) = rgba.as_chunks::<4>();
        assert!(pixels.iter().all(|pixel| *pixel == BACKGROUND));
    }
}
