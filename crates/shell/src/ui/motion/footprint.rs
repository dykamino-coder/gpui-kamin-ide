//! A cached group needs space for the full trip. Its label only covers
//! this frame's ink. GPUI damages the union of the previous and current
//! labels, including the shadow recorded with the group.

use gpui::{Bounds, ScaledPixels, TransformationMatrix, point};
use std::cell::Cell;

#[derive(Default)]
pub(super) struct Footprint(Cell<Option<Bounds<ScaledPixels>>>);

impl Footprint {
    pub(super) fn record(&self, ink: Bounds<ScaledPixels>) {
        self.0.set(Some(ink));
    }

    pub(super) fn clip(
        &self,
        map: TransformationMatrix,
    ) -> Option<(Bounds<ScaledPixels>, ScaledPixels)> {
        let ink = self.0.get()?;
        let [[x, xy], [yx, y]] = map.rotation_scale;
        if xy != 0.0 || yx != 0.0 || x <= 0.0 || y <= 0.0 {
            return None;
        }
        let [dx, dy] = map.translation;
        let bounds = Bounds::from_corners(
            point(
                ScaledPixels((ink.left().0 * x + dx).floor()),
                ScaledPixels((ink.top().0 * y + dy).floor()),
            ),
            point(
                ScaledPixels((ink.right().0 * x + dx).ceil()),
                ScaledPixels((ink.bottom().0 * y + dy).ceil()),
            ),
        );
        Some((bounds, ScaledPixels(0.0)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::size;

    #[test]
    fn flipped_panel_grows_to_the_left_without_cutting_a_fractional_edge() {
        let region = Footprint::default();
        let mut transform = TransformationMatrix::unit().scale(size(1.25, 1.0));
        transform.translation = [-50.25, 24.5];
        assert!(region.clip(transform).is_none());
        let corner = |x, y| point(ScaledPixels(x), ScaledPixels(y));
        region.record(Bounds::from_corners(corner(100., 100.), corner(200., 160.)));
        let (at, _) = region.clip(transform).unwrap();
        assert_eq!(at.origin, corner(74., 124.));
        assert_eq!(at.bottom_right(), corner(200., 185.));
    }
}
