//! KaminIDE patch: the rounded clip a primitive is drawn through, besides its
//! rectangular content mask (css-overflow-3 §corner-clipping: an `overflow`
//! clip on both axes is the padding edge rounded by the inner border radii,
//! css-backgrounds-3 §corner-shaping).
//!
//! A primitive names the clip by the id of its node in the curve table
//! (`table`): the curve of one box under the curves of the boxes around it.
//! Copies, replays, the scene's sort and the upload carry the id; a move goes
//! through `record::geometry` with the mask; paint landing in another place
//! is drawn under that place's node (`rerooted`, `stepped`). The shader
//! multiplies the coverage by the clip's antialiased coverage at the pixel
//! (Blink rasterizes an antialiased `ClipRRectOp`,
//! paint_chunks_to_cc_layer.cc:589-599; WebRender's fast path evaluates the
//! rounded rect in the shader, clip.rs:1082-1092). It is kept in device
//! pixels, so a transformed child of a rounded box is clipped where the box
//! is; a clip that is not axis-aligned in the device is not one of these.

use crate::{Bounds, Point, ScaledPixels};

mod book;
pub(crate) use book::{CurveLanding, carried_curve, land};
mod table;
pub use table::{Curve, CurveId, with_corner_clips};
pub(crate) use table::{mapped, moved, rerooted, stepped, unpin};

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

    /// A corner radius `radius` of an edge moved out by `outset` (in by a
    /// negative one), on one axis: inward the radius less the inset, floored
    /// at zero (css-backgrounds-3 §corner-shaping); outward the outset-adjusted
    /// border radius (Overview.bs:2509-2518), so a small corner with a big
    /// outset stays sharp. `coverage`: 2 × the smaller of the corner's radii
    /// over the box's size on the same axis.
    pub fn outset_radius(radius: f32, outset: f32, coverage: f32) -> f32 {
        if outset <= 0. {
            return (radius + outset).max(0.);
        }
        if radius > outset || !(coverage <= 1.) {
            return radius + outset;
        }
        let ratio = radius / outset;
        radius + outset * (1. - (1. - ratio).powi(3) * (1. - coverage.powi(3)))
    }

    /// This clip inside an `outer` one as one rounded rectangle, and whether
    /// `outer` shapes it. Both apply to the children of nested rounded boxes
    /// (css-overflow-3 §overflow-control: each clipping ancestor clips; Blink
    /// nests a `ClipRRectOp` per ancestor clip node, Gecko intersects the
    /// rounded rects of its clip chain). Per corner of the common rectangle
    /// the curve that cuts deeper along the corner's diagonal wins: exact
    /// when one curve lies inside the other there (a card inside a rounded
    /// container, or both corners on the same point with circular radii);
    /// when the deeper curve's corner is off the common corner, its radii
    /// are scaled to the same depth on the diagonal.
    pub fn within(self, outer: Self) -> (Self, bool) {
        if outer.is_none() || self.is_none() {
            return if self.is_none() { (outer, !outer.is_none()) } else { (self, false) };
        }
        let (a, o) = (self.bounds, outer.bounds);
        let left = a.origin.x.0.max(o.origin.x.0);
        let top = a.origin.y.0.max(o.origin.y.0);
        let right = (a.origin.x.0 + a.size.width.0).min(o.origin.x.0 + o.size.width.0);
        let bottom = (a.origin.y.0 + a.size.height.0).min(o.origin.y.0 + o.size.height.0);
        let bounds = Bounds {
            origin: Point::new(ScaledPixels(left), ScaledPixels(top)),
            size: crate::size(ScaledPixels((right - left).max(0.0)), ScaledPixels((bottom - top).max(0.0))),
        };
        // The corners of `bounds`, then of each clip, in radius order.
        let corners = |b: Bounds<ScaledPixels>| {
            let (l, t) = (b.origin.x.0, b.origin.y.0);
            let (r, d) = (l + b.size.width.0, t + b.size.height.0);
            [(l, t), (r, t), (r, d), (l, d)]
        };
        let (at, own, out) = (corners(bounds), corners(a), corners(o));
        let mut clip = Self { bounds, ..self };
        for i in 0..4 {
            // The clip's corner as an offset into the common rectangle from
            // its corner (both components <= 0 for a clip containing it).
            let offset = |c: (f32, f32)| ((c.0 - at[i].0) * [1., -1., -1., 1.][i], (c.1 - at[i].1) * [1., 1., -1., -1.][i]);
            let (mine, theirs) = (offset(own[i]), offset(out[i]));
            let cut_mine = diagonal_cut(mine, self.radii_x[i], self.radii_y[i]);
            let cut_theirs = diagonal_cut(theirs, outer.radii_x[i], outer.radii_y[i]);
            let (cut, corner, rx, ry) = if cut_mine >= cut_theirs {
                (cut_mine, mine, self.radii_x[i], self.radii_y[i])
            } else {
                (cut_theirs, theirs, outer.radii_x[i], outer.radii_y[i])
            };
            let scale = if cut <= 0.0 {
                0.0
            } else if corner.0.abs() < 1e-3 && corner.1.abs() < 1e-3 {
                1.0
            } else {
                cut / diagonal_cut((0.0, 0.0), rx, ry)
            };
            (clip.radii_x[i], clip.radii_y[i]) = (rx * scale, ry * scale);
        }
        let shaped = clip.bounds != self.bounds || clip.radii_x != self.radii_x || clip.radii_y != self.radii_y;
        (clip, shaped)
    }
}

/// How far along the diagonal `t * (1, 1)` from a corner a curve with radii
/// `rx`, `ry` whose own corner sits at `corner` (relative, inward positive)
/// cuts it away: where the diagonal enters the ellipse, 0 when it does not
/// cut there.
fn diagonal_cut(corner: (f32, f32), rx: f32, ry: f32) -> f32 {
    if rx <= 0.0 || ry <= 0.0 {
        return 0.0;
    }
    let (cx, cy) = (corner.0 + rx, corner.1 + ry);
    // The curve clips only inside its corner box (up to the centre on both
    // axes); a diagonal starting past it is not cut.
    if cx <= 0.0 || cy <= 0.0 {
        return 0.0;
    }
    let (ix, iy) = (1.0 / (rx * rx), 1.0 / (ry * ry));
    let (a, b, c) = (ix + iy, -2.0 * (cx * ix + cy * iy), cx * cx * ix + cy * cy * iy - 1.0);
    let disc = b * b - 4.0 * a * c;
    // A diagonal missing the ellipse is cut while it is in the corner box.
    let enter = if disc < 0.0 { cx.min(cy) } else { (-b - disc.sqrt()) / (2.0 * a) };
    enter.min(cx.min(cy)).max(0.0)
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

    /// css-backgrounds-3 Overview.bs:2509-2518: a square corner stays square
    /// at any outset, a radius past the outset grows by it, a small one grows
    /// less; an inset takes the radius less the inset, floored at zero.
    #[test]
    fn an_outset_edge_takes_the_outset_adjusted_radius() {
        assert_eq!(CornerClip::outset_radius(0., 10., 0.), 0.);
        assert_eq!(CornerClip::outset_radius(20., 10., 0.2), 30.);
        let small = CornerClip::outset_radius(5., 10., 0.1);
        assert!((small - (5. + 10. * (1. - 0.125 * (1. - 0.001)))).abs() < 1e-4, "{small}");
        assert_eq!(CornerClip::outset_radius(5., 10., 1.5), 15., "an elliptical corner grows by the outset");
        assert_eq!(CornerClip::outset_radius(10., -4., 0.), 6.);
        assert_eq!(CornerClip::outset_radius(3., -4., 0.), 0.);
    }

    fn rounded(x: f32, y: f32, w: f32, h: f32, r: f32) -> CornerClip {
        CornerClip { bounds: Bounds { origin: point(ScaledPixels(x), ScaledPixels(y)), size: size(ScaledPixels(w), ScaledPixels(h)) }, radii_x: [r; 4], radii_y: [r; 4] }
    }

    #[test]
    fn a_nested_clip_keeps_the_deeper_curve_at_each_corner() {
        let outer = rounded(0., 0., 200., 100., 16.);
        // A card well inside the container: its own clip, the outer adds nothing.
        let card = rounded(20., 20., 100., 50., 8.);
        assert_eq!(card.within(outer), (card, false));
        // The same box with a smaller curve: the container's curve at every corner.
        let flush = rounded(0., 0., 200., 100., 8.);
        let (both, shaped) = flush.within(outer);
        assert!(shaped);
        assert_eq!((both.bounds, both.radii_x, both.radii_y), (outer.bounds, [16.; 4], [16.; 4]));
        // A card 2 px in from the corner: the container's curve cuts deeper
        // on the diagonal, and the result cuts exactly as deep there.
        let near = rounded(2., 2., 100., 50., 8.);
        let (cut, shaped) = near.within(outer);
        assert!(shaped);
        let depth = diagonal_cut((0., 0.), cut.radii_x[0], cut.radii_y[0]);
        let container = diagonal_cut((-2., -2.), 16., 16.);
        assert!((depth - container).abs() < 1e-3 && container > diagonal_cut((0., 0.), 8., 8.), "{depth} vs {container}");
        // Corners away from the container's curve keep the card's.
        assert_eq!(cut.radii_x[2], 8.);
        // No curve on either side.
        assert_eq!(card.within(CornerClip::default()), (card, false));
        assert_eq!(CornerClip::default().within(outer), (outer, true));
    }
}
