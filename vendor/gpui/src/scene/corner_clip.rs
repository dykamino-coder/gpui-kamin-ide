//! KaminIDE patch: the rounded clip a primitive is drawn through, besides its
//! rectangular content mask (css-overflow-3 §corner-clipping: an `overflow`
//! clip on both axes is the padding edge rounded by the inner border radii,
//! css-backgrounds-3 §corner-shaping).
//!
//! It travels by value in each instance, as the content mask does: copies,
//! replays, the scene's sort and the upload carry it with no code of their
//! own, and a move goes through `record::geometry` with the mask. The shader
//! multiplies the coverage by the clip's antialiased coverage at the pixel
//! (Blink rasterizes an antialiased `ClipRRectOp`,
//! paint_chunks_to_cc_layer.cc:589-599; WebRender's fast path evaluates the
//! rounded rect in the shader, clip.rs:1082-1092). It is kept in device
//! pixels, so a transformed child of a rounded box is clipped where the box
//! is; a clip that is not axis-aligned in the device is not one of these.

use crate::{Bounds, Point, ScaledPixels};

/// A rounded clip rectangle in device pixels; an empty one clips nothing.
/// The field order is the one of `struct CornerClip` in the shaders.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
#[repr(C)]
pub struct CornerClip {
    /// The clip rectangle.
    pub bounds: Bounds<ScaledPixels>,
    /// Horizontal radius per corner: top left, top right, bottom right, bottom left.
    pub radii_x: [f32; 4],
    /// Vertical radius per corner, in the same order.
    pub radii_y: [f32; 4],
}

impl CornerClip {
    /// Whether it clips nothing.
    pub fn is_none(&self) -> bool {
        self.bounds.size.width.0 <= 0.0 || self.bounds.size.height.0 <= 0.0
    }

    /// The same clip moved by `offset`.
    pub fn moved(mut self, offset: Point<ScaledPixels>) -> Self {
        if !self.is_none() {
            self.bounds.origin += offset;
        }
        self
    }

    /// The clip through an axis-aligned map `p -> p * scale + translate`
    /// (a positive scale per axis); `None` when the map is not one.
    pub fn mapped(self, scale: [f32; 2], translate: [f32; 2]) -> Option<Self> {
        if self.is_none() {
            return Some(self);
        }
        if !(scale[0] > 0.0 && scale[1] > 0.0) {
            return None;
        }
        let b = self.bounds;
        let origin = Point::new(
            ScaledPixels(b.origin.x.0 * scale[0] + translate[0]),
            ScaledPixels(b.origin.y.0 * scale[1] + translate[1]),
        );
        let size = crate::size(ScaledPixels(b.size.width.0 * scale[0]), ScaledPixels(b.size.height.0 * scale[1]));
        Some(Self {
            bounds: Bounds { origin, size },
            radii_x: self.radii_x.map(|r| r * scale[0]),
            radii_y: self.radii_y.map(|r| r * scale[1]),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{point, size};

    fn clip() -> CornerClip {
        CornerClip {
            bounds: Bounds { origin: point(ScaledPixels(10.), ScaledPixels(20.)), size: size(ScaledPixels(100.), ScaledPixels(50.)) },
            radii_x: [8., 8., 4., 4.],
            radii_y: [8., 6., 4., 2.],
        }
    }

    #[test]
    fn a_move_and_an_axis_aligned_map_keep_the_curve_on_the_box() {
        let moved = clip().moved(point(ScaledPixels(5.), ScaledPixels(-20.)));
        assert_eq!(moved.bounds.origin, point(ScaledPixels(15.), ScaledPixels(0.)));
        assert_eq!(moved.radii_y, clip().radii_y);
        let mapped = clip().mapped([2., 0.5], [1., 0.]).unwrap();
        assert_eq!(mapped.bounds.origin, point(ScaledPixels(21.), ScaledPixels(10.)));
        assert_eq!(mapped.bounds.size, size(ScaledPixels(200.), ScaledPixels(25.)));
        assert_eq!(mapped.radii_x, [16., 16., 8., 8.]);
        assert_eq!(mapped.radii_y, [4., 3., 2., 1.]);
        // A mirror is not an axis-aligned map of the curve's corners.
        assert_eq!(clip().mapped([-1., 1.], [0., 0.]), None);
        assert!(CornerClip::default().moved(point(ScaledPixels(5.), ScaledPixels(5.))).is_none());
    }
}
