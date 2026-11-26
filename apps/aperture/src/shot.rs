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
}
