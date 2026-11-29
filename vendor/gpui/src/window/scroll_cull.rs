//! KaminIDE patch: one policy for scroll interest and ink outside layout boxes.

use crate::{Bounds, Pixels, Size, point, px, size};

/// Shared by retained scroll records, subtree culling and paragraph culling.
/// The interest margin is content prepared ahead; ink reach conservatively
/// covers paint outside the border and overflow boxes supplied by layout.
pub struct ScrollCull;

impl ScrollCull {
    /// Default distance prepared around a scrollport, in logical pixels.
    pub fn interest_margin() -> Pixels {
        px(4000.)
    }

    /// Conservative ink reach used by every layout-based cull owner.
    pub fn ink_reach(viewport: Size<Pixels>) -> Pixels {
        viewport.width.max(viewport.height) + px(1.)
    }

    /// Cull rect in the same coordinate space as `mask`.
    pub fn bounds(mask: Bounds<Pixels>, viewport: Size<Pixels>) -> Bounds<Pixels> {
        let reach = Self::ink_reach(viewport);
        Bounds {
            origin: point(mask.origin.x - reach, mask.origin.y - reach),
            size: size(mask.size.width + reach * 2., mask.size.height + reach * 2.),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cull_bounds_include_the_same_ink_reach_on_every_edge() {
        let mask = Bounds::new(point(px(20.), px(-30.)), size(px(100.), px(200.)));
        let viewport = size(px(800.), px(600.));
        let keep = ScrollCull::bounds(mask, viewport);
        let reach = ScrollCull::ink_reach(viewport);
        assert_eq!(mask.left() - keep.left(), reach);
        assert_eq!(mask.top() - keep.top(), reach);
        assert_eq!(keep.right() - mask.right(), reach);
        assert_eq!(keep.bottom() - mask.bottom(), reach);
    }
}
