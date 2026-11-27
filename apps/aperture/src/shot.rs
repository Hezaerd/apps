pub type Display = u32;
pub type Point = (u32, u32);
/// A captured display and its RGBA bytes, row-major at `Shot::size_px`.
pub type Frame = (Shot, Vec<u8>);

pub struct Shot {
    pub display: Display,
    pub origin_px: (i32, i32),
    pub size_px: Point,
    pub scale: f64,
}

impl Shot {
    pub fn to_pixels(&self, (x, y): (f32, f32)) -> Point {
        let convert = |point: f32, limit: u32| {
            (f64::from(point) * self.scale)
                .round()
                .clamp(0.0, f64::from(limit)) as u32
        };
        (convert(x, self.size_px.0), convert(y, self.size_px.1))
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Rect {
    pub min: Point,
    pub max: Point,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Edges {
    TopLeft,
    Top,
    TopRight,
    Left,
    Right,
    BottomLeft,
    Bottom,
    BottomRight,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Grab {
    Move,
    Resize(Edges),
}

impl Grab {
    pub const GRID: [[Self; 3]; 3] = [
        [
            Self::Resize(Edges::TopLeft),
            Self::Resize(Edges::Top),
            Self::Resize(Edges::TopRight),
        ],
        [
            Self::Resize(Edges::Left),
            Self::Move,
            Self::Resize(Edges::Right),
        ],
        [
            Self::Resize(Edges::BottomLeft),
            Self::Resize(Edges::Bottom),
            Self::Resize(Edges::BottomRight),
        ],
    ];
}

impl Rect {
    pub fn between(a: Point, b: Point) -> Self {
        Self {
            min: (a.0.min(b.0), a.1.min(b.1)),
            max: (a.0.max(b.0), a.1.max(b.1)),
        }
    }

    pub fn size(self) -> Point {
        (self.max.0 - self.min.0, self.max.1 - self.min.1)
    }

    pub fn intersect(self, other: Self) -> Option<Self> {
        let min = (self.min.0.max(other.min.0), self.min.1.max(other.min.1));
        let max = (self.max.0.min(other.max.0), self.max.1.min(other.max.1));
        (min.0 < max.0 && min.1 < max.1).then_some(Self { min, max })
    }

    pub fn grab_at(self, (x, y): Point, slop: u32) -> Option<Grab> {
        let band = |cuts: [i64; 4], point: u32| {
            let point = i64::from(point);
            cuts.windows(2)
                .position(|bounds| (bounds[0]..bounds[1]).contains(&point))
        };
        let (columns, rows) = self.grab_bands(slop);
        Some(Grab::GRID[band(rows, y)?][band(columns, x)?])
    }

    pub fn grab_bands(self, slop: u32) -> ([i64; 4], [i64; 4]) {
        let cuts = |min: u32, max: u32| {
            let (min, max, slop) = (i64::from(min), i64::from(max), i64::from(slop));
            let split = (min + max) / 2 + 1;
            [
                min - slop,
                (min + slop + 1).min(split),
                (max - slop).max(split),
                max + slop + 1,
            ]
        };
        (cuts(self.min.0, self.max.0), cuts(self.min.1, self.max.1))
    }

    pub fn adjusted(self, grab: Grab, delta: (i32, i32), frame: Point) -> Self {
        self.try_adjusted(grab, delta, frame).unwrap_or(self)
    }

    pub fn try_adjusted(self, grab: Grab, (dx, dy): (i32, i32), (w, h): Point) -> Option<Self> {
        let shift = |value: u32, delta: i32, limit: u32| {
            (i64::from(value) + i64::from(delta)).clamp(0, i64::from(limit)) as u32
        };
        let rect = match grab {
            Grab::Move => {
                let (width, height) = self.size();
                let x = shift(self.min.0, dx, w.checked_sub(width)?);
                let y = shift(self.min.1, dy, h.checked_sub(height)?);
                Self::between((x, y), (x + width, y + height))
            }
            Grab::Resize(edges) => {
                use Edges::*;
                let (mut left, mut top) = self.min;
                let (mut right, mut bottom) = self.max;
                match edges {
                    TopLeft | Left | BottomLeft => left = shift(left, dx, w),
                    TopRight | Right | BottomRight => right = shift(right, dx, w),
                    _ => {}
                }
                match edges {
                    TopLeft | Top | TopRight => top = shift(top, dy, h),
                    BottomLeft | Bottom | BottomRight => bottom = shift(bottom, dy, h),
                    _ => {}
                }
                Self::between((left, top), (right, bottom))
            }
        };
        let (width, height) = rect.size();
        (width > 0 && height > 0).then_some(rect)
    }
}

pub fn crop(shot: &Shot, rgba: &[u8], rect: Rect) -> (u32, u32, Vec<u8>) {
    let (frame_w, frame_h) = shot.size_px;
    let rect = Rect {
        min: (rect.min.0.min(frame_w), rect.min.1.min(frame_h)),
        max: (rect.max.0.min(frame_w), rect.max.1.min(frame_h)),
    };
    let (w, h) = rect.size();
    if w == 0 || h == 0 {
        return (w, h, Vec::new());
    }
    let row_bytes = w as usize * 4;
    let stride = frame_w as usize * 4;
    let mut rgba_out = Vec::with_capacity(row_bytes * h as usize);
    for y in rect.min.1..rect.max.1 {
        let start = y as usize * stride + rect.min.0 as usize * 4;
        rgba_out.extend_from_slice(&rgba[start..start + row_bytes]);
    }
    (w, h, rgba_out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame(scale: f64) -> (Shot, Vec<u8>) {
        let shot = Shot {
            display: 0,
            origin_px: (-5, 0),
            size_px: (5, 4),
            scale,
        };
        (shot, (0..80).collect())
    }

    #[test]
    fn full_frame_and_bottom_right_pixel() {
        let (shot, rgba) = frame(1.0);
        assert_eq!(
            crop(&shot, &rgba, Rect::between((5, 4), (0, 0))),
            (5, 4, rgba.to_vec())
        );
        assert_eq!(
            crop(&shot, &rgba, Rect::between((4, 3), (5, 4))),
            (1, 1, vec![76, 77, 78, 79])
        );
    }

    #[test]
    fn clamps_each_edge_and_empty_crops() {
        let (shot, rgba) = frame(1.0);
        let expected = [&rgba[32..40], &rgba[52..60], &rgba[72..80]].concat();
        assert_eq!(
            crop(&shot, &rgba, Rect::between((3, 1), (100, 100))),
            (2, 3, expected)
        );
        assert_eq!(
            crop(&shot, &rgba, Rect::between((9, 3), (100, 100))),
            (0, 1, Vec::new())
        );
    }

    #[test]
    fn logical_drag_at_fractional_scale_crops_physical_pixels() {
        let (shot, rgba) = frame(1.75);
        let rect = Rect::between(shot.to_pixels((0.57, 0.57)), shot.to_pixels((2.28, 1.71)));
        assert_eq!(rect, Rect::between((1, 1), (4, 3)));
        assert_eq!(
            crop(&shot, &rgba, rect),
            (3, 2, [&rgba[24..36], &rgba[44..56]].concat())
        );
        assert_eq!(shot.to_pixels((-0.8, 100.0)), (0, 4));
    }

    #[test]
    fn grabs_resolve_to_corners_edges_and_interior() {
        let rect = Rect::between((15, 20), (45, 50));
        let adjust_at = |point| {
            rect.grab_at(point, 6)
                .map(|grab| rect.adjusted(grab, (2, 3), (60, 70)))
        };
        assert_eq!(adjust_at((10, 25)), Some(Rect::between((17, 23), (45, 50))));
        assert_eq!(adjust_at((10, 35)), Some(Rect::between((17, 20), (45, 50))));
        assert_eq!(adjust_at((30, 35)), Some(Rect::between((17, 23), (47, 53))));
        assert_eq!(adjust_at((8, 35)), None);
    }

    #[test]
    fn move_clamps_at_all_frame_edges() {
        let rect = Rect::between((10, 15), (30, 35));
        for (delta, min, max) in [
            ((-30, 0), (0, 15), (20, 35)),
            ((30, 0), (30, 15), (50, 35)),
            ((0, -30), (10, 0), (30, 20)),
            ((0, 50), (10, 40), (30, 60)),
        ] {
            assert_eq!(
                rect.adjusted(Grab::Move, delta, (50, 60)),
                Rect::between(min, max)
            );
        }
    }

    #[test]
    fn resize_flips_clamps_and_keeps_nonempty_rectangles() {
        let rect = Rect::between((10, 15), (30, 35));
        let corner = Grab::Resize(Edges::TopLeft);
        assert_eq!(
            rect.adjusted(corner, (25, 30), (50, 60)),
            Rect::between((30, 35), (35, 45))
        );
        assert_eq!(
            rect.adjusted(corner, (-30, -30), (50, 60)),
            Rect::between((0, 0), (30, 35))
        );
        assert_eq!(
            rect.adjusted(Grab::Resize(Edges::BottomRight), (30, 30), (50, 60)),
            Rect::between((10, 15), (50, 60))
        );
        assert_eq!(rect.adjusted(corner, (20, 30), (50, 60)), rect);
        assert_eq!(rect.adjusted(corner, (25, 20), (50, 60)), rect);
    }
}
