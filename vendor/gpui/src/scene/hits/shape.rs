//! KaminIDE patch: the geometry a hit entry is tested with beyond its
//! rectangle: an inverse matrix, rounded corners, clip chains (rounded
//! overflow clips, `clip-path` polygons), 3D plane maps, and the cursor
//! an entry carries in its bits.

use super::super::{Bounds, Point, ScaledPixels, TransformationMatrix};
use crate::{Corners, CursorStyle};
use std::rc::Rc;

const CURSOR_SHIFT: u32 = 16;
const CURSOR_MASK: u32 = 0x1F;

const CURSORS: [CursorStyle; 21] = [
    CursorStyle::Arrow,
    CursorStyle::IBeam,
    CursorStyle::Crosshair,
    CursorStyle::ClosedHand,
    CursorStyle::OpenHand,
    CursorStyle::PointingHand,
    CursorStyle::ResizeLeft,
    CursorStyle::ResizeRight,
    CursorStyle::ResizeLeftRight,
    CursorStyle::ResizeUp,
    CursorStyle::ResizeDown,
    CursorStyle::ResizeUpDown,
    CursorStyle::ResizeUpLeftDownRight,
    CursorStyle::ResizeUpRightDownLeft,
    CursorStyle::ResizeColumn,
    CursorStyle::ResizeRow,
    CursorStyle::IBeamCursorForVerticalLayout,
    CursorStyle::OperationNotAllowed,
    CursorStyle::DragLink,
    CursorStyle::DragCopy,
    CursorStyle::ContextualMenu,
];

/// The bits of `HitEntry::aux` that keep `cursor`.
pub(crate) fn cursor_bits(cursor: Option<CursorStyle>) -> u32 {
    cursor.and_then(|c| CURSORS.iter().position(|k| *k == c)).map_or(0, |i| (i as u32 + 1) << CURSOR_SHIFT)
}

/// The cursor `aux` keeps.
pub(crate) fn cursor_of(aux: u32) -> Option<CursorStyle> {
    let i = (aux >> CURSOR_SHIFT) & CURSOR_MASK;
    (i != 0).then(|| CURSORS[i as usize - 1])
}

/// An inverse 2×3 matrix: screen point → the box's own coordinates.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Affine([f32; 6]);

impl Affine {
    /// The inverse of `m`; `None` when it is singular (an edge-on box).
    pub(crate) fn inverse_of(m: &TransformationMatrix) -> Option<Self> {
        let [[a, b], [c, d]] = m.rotation_scale;
        let det = a * d - b * c;
        if det.abs() < 1e-12 {
            return None;
        }
        let [tx, ty] = m.translation;
        let (ia, ib, ic, id) = (d / det, -b / det, -c / det, a / det);
        Some(Self([ia, ib, ic, id, -(ia * tx + ib * ty), -(ic * tx + id * ty)]))
    }

    pub(crate) fn apply(&self, p: Point<ScaledPixels>) -> Point<ScaledPixels> {
        let [a, b, c, d, tx, ty] = self.0;
        let (x, y) = (p.x.0, p.y.0);
        Point::new(ScaledPixels(a * x + b * y + tx), ScaledPixels(c * x + d * y + ty))
    }
}

/// Whether `p` lies in `rect` with `radii` cut off its corners.
pub(crate) fn in_rounded(rect: &Bounds<ScaledPixels>, radii: &Corners<ScaledPixels>, p: Point<ScaledPixels>) -> bool {
    let (x0, y0) = (rect.origin.x.0, rect.origin.y.0);
    let (x1, y1) = (x0 + rect.size.width.0, y0 + rect.size.height.0);
    let (x, y) = (p.x.0, p.y.0);
    if x < x0 || y < y0 || x >= x1 || y >= y1 {
        return false;
    }
    // Outside a corner's square the corner cuts nothing.
    let corner = |r: f32, cx: f32, cy: f32, outside: bool| {
        if r <= 0. || outside {
            return true;
        }
        let (dx, dy) = (x - cx, y - cy);
        dx * dx + dy * dy <= r * r
    };
    let (tl, tr, br, bl) = (radii.top_left.0, radii.top_right.0, radii.bottom_right.0, radii.bottom_left.0);
    corner(tl, x0 + tl, y0 + tl, x >= x0 + tl || y >= y0 + tl)
        && corner(tr, x1 - tr, y0 + tr, x <= x1 - tr || y >= y0 + tr)
        && corner(br, x1 - br, y1 - br, x <= x1 - br || y <= y1 - br)
        && corner(bl, x0 + bl, y1 - bl, x >= x0 + bl || y <= y1 - bl)
}

/// A clip of the content of an ancestor (a rounded overflow clip, a
/// `clip-path` polygon), with the clips around it.
pub struct HitClip {
    pub(crate) shape: ClipShape,
    pub(crate) parent: Option<Rc<HitClip>>,
}

pub(crate) enum ClipShape {
    /// A rounded rectangle in device pixels of the clip's own coordinates.
    Rounded { rect: Bounds<ScaledPixels>, radii: Corners<ScaledPixels>, inverse: Option<Affine> },
    /// A polygon in device pixels of its own coordinates (even-odd).
    Polygon { points: Vec<Point<ScaledPixels>>, inverse: Option<Affine> },
}

impl HitClip {
    /// Whether every clip of the chain lets `p` (screen, device pixels) through.
    pub(crate) fn contains(&self, p: Point<ScaledPixels>) -> bool {
        let own = match &self.shape {
            ClipShape::Rounded { rect, radii, inverse } => in_rounded(rect, radii, inverse.map_or(p, |m| m.apply(p))),
            ClipShape::Polygon { points, inverse } => in_polygon(points, inverse.map_or(p, |m| m.apply(p))),
        };
        own && self.parent.as_ref().is_none_or(|parent| parent.contains(p))
    }
}

fn in_polygon(points: &[Point<ScaledPixels>], p: Point<ScaledPixels>) -> bool {
    let mut inside = false;
    let n = points.len();
    for i in 0..n {
        let (a, b) = (points[i], points[(i + n - 1) % n]);
        if (a.y.0 > p.y.0) != (b.y.0 > p.y.0) {
            let x = (b.x.0 - a.x.0) * (p.y.0 - a.y.0) / (b.y.0 - a.y.0) + a.x.0;
            if p.x.0 < x {
                inside = !inside;
            }
        }
    }
    inside
}

/// A 3D plane a chunk was composited through: frame point → the plane's
/// raster point (row-major 3×3, homogeneous), `PlaneSpec::projection`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct PlaneMap(pub(crate) [f32; 9]);

impl PlaneMap {
    pub(crate) fn apply(&self, p: Point<ScaledPixels>) -> Option<Point<ScaledPixels>> {
        let m = self.0;
        let (x, y) = (p.x.0, p.y.0);
        let w = m[6] * x + m[7] * y + m[8];
        if w.abs() < 1e-6 {
            return None;
        }
        Some(Point::new(ScaledPixels((m[0] * x + m[1] * y + m[2]) / w), ScaledPixels((m[3] * x + m[4] * y + m[5]) / w)))
    }
}
