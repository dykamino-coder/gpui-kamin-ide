//! KaminIDE patch: the rounded clip of the place paint lands in.
//!
//! Paint drawn once and landed elsewhere (a paint record placed by a plan, a
//! retained subtree copied moved or under a changed clip) is drawn through
//! the curve of the rounded boxes around where it lands, as a fresh paint
//! there is, not through the curve of where it was drawn. A record holds the
//! curves of its own boxes only (`Window::record_scene`); a retained subtree
//! paints into the frame with the place's curve fused into each primitive's,
//! so it keeps the place it painted in (`RetainedPaint::place`) and the copy
//! tells the two apart (`CurvePlace::landed`). A subtree whose own curve the
//! place shaped cannot be told apart and is not moved (`RetainedPaint::bound`).

use super::CornerClip;
use crate::scene::{PaintOperation, Primitive, Scene};
use std::ops::Range;

/// Where paint lands: the curve of the place it was drawn in, moved as the
/// copy (`old`; none for a record, whose curves are its own), and of the
/// place it lands in (`new`).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) struct CurvePlace {
    pub(crate) old: CornerClip,
    pub(crate) new: CornerClip,
}

impl CurvePlace {
    /// Whether no curve is involved: a copy keeps its curves as they are.
    pub(crate) fn is_still(&self) -> bool {
        self.old.is_none() && self.new.is_none()
    }

    /// The curve a primitive drawn through `curve` is drawn through where it
    /// lands, and whether the new place shaped a curve of its own (fused it,
    /// so a later landing cannot tell them apart). The old place's curve
    /// alone is the primitive's place, not its own: the new place's replaces
    /// it. Any other curve is the primitive's own (the place did not shape
    /// it, `RetainedPaint::bound`), drawn within the new place's.
    pub(crate) fn landed(&self, curve: CornerClip) -> (CornerClip, bool) {
        if curve == self.old {
            return (self.new, false);
        }
        let (landed, shaped) = curve.within(self.new);
        (landed, shaped && !curve.is_none())
    }
}

impl CornerClip {
    /// Whether this clip, as the curve of the place a primitive was drawn
    /// in, may have shaped the primitive's curve `inner` (`CornerClip::within`):
    /// `inner` is another curve not strictly inside this one's rectangle, or
    /// with a corner in one of its corner boxes. Exact the other way: a curve
    /// strictly inside, clear of the corner boxes, is not shaped by it.
    pub(crate) fn may_shape(&self, inner: &CornerClip) -> bool {
        if self.is_none() || inner.is_none() || inner == self {
            return false;
        }
        let (o, i) = (self.bounds, inner.bounds);
        let (ol, ot, or, ob) = (o.origin.x.0, o.origin.y.0, o.origin.x.0 + o.size.width.0, o.origin.y.0 + o.size.height.0);
        let (il, it, ir, ib) = (i.origin.x.0, i.origin.y.0, i.origin.x.0 + i.size.width.0, i.origin.y.0 + i.size.height.0);
        if !(il > ol && it > ot && ir < or && ib < ob) {
            return true;
        }
        // A rectangle inside meets a corner box only with its own nearest corner.
        let (rx, ry) = (self.radii_x, self.radii_y);
        (il < ol + rx[0] && it < ot + ry[0])
            || (ir > or - rx[1] && it < ot + ry[1])
            || (ir > or - rx[2] && ib > ob - ry[2])
            || (il < ol + rx[3] && ib > ob - ry[3])
    }
}

impl Scene {
    /// KaminIDE patch: `operation` copied from another scene as it lands
    /// here: its group labels renumbered (`relabel`), a primitive drawn
    /// through the curve of the place it lands in (`ScrollBook::place`).
    /// Every landing path copies its commands through here.
    pub(crate) fn landing(&mut self, operation: PaintOperation) -> PaintOperation {
        let mut operation = self.relabel_owned(operation);
        if let PaintOperation::Primitive(primitive) = &mut operation {
            self.land_curve(primitive);
        }
        operation
    }

    /// The curve of `primitive` where it lands (`CurvePlace::landed`).
    pub(crate) fn land_curve(&mut self, primitive: &mut Primitive) {
        if self.scroll.place.is_still() {
            return;
        }
        if let Some(slot) = primitive.corner_clip_mut() {
            let (curve, fused) = self.scroll.place.landed(*slot);
            *slot = curve;
            self.scroll.fused = self.scroll.fused.wrapping_add(fused as u32);
        }
    }

    /// The commands of the groups of `copy` (a paint record's copy, its
    /// groups adopted after it) land as the copy's own (`land_curve`).
    pub(crate) fn land_group_curves(&mut self, copy: &mut Scene) {
        if self.scroll.place.is_still() {
            return;
        }
        for group in &mut copy.groups {
            // The copy made the group's scene: no one else holds it.
            if let Some(scene) = std::rc::Rc::get_mut(&mut group.scene) {
                for operation in &mut scene.paint_operations {
                    if let PaintOperation::Primitive(primitive) = operation {
                        self.land_curve(primitive);
                    }
                }
            }
        }
    }

    /// Whether `place`, the curve of the place commands `range` of this
    /// scene were painted in, may have shaped a primitive's own curve
    /// (`CornerClip::may_shape`); a primitive under a scroll node has its
    /// own curve in its mark. A reservoir's commands are not looked at.
    pub(crate) fn place_shapes(&self, range: Range<usize>, place: &CornerClip) -> bool {
        let Some(operations) = self.paint_operations.get(range.clone()) else {
            return true;
        };
        let mut marks = self.scroll.within(&range).iter().peekable();
        operations.iter().zip(range).any(|(operation, at)| {
            let mark = marks.next_if(|mark| mark.op as usize == at);
            let primitive = match operation {
                PaintOperation::Primitive(primitive) => primitive,
                PaintOperation::Dormant(primitive) => &**primitive,
                PaintOperation::Reservoir(_) => return true,
                _ => return false,
            };
            let own = mark.and_then(|mark| mark.curve.as_deref()).or_else(|| primitive.corner_clip());
            own.is_some_and(|own| place.may_shape(own))
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Bounds, ScaledPixels, point, size};

    fn rounded(x: f32, y: f32, w: f32, h: f32, r: f32) -> CornerClip {
        CornerClip { bounds: Bounds { origin: point(ScaledPixels(x), ScaledPixels(y)), size: size(ScaledPixels(w), ScaledPixels(h)) }, radii_x: [r; 4], radii_y: [r; 4] }
    }

    /// The old place's curve is replaced by the new one; a curve of its own
    /// the old place did not shape moves into the new place unchanged unless
    /// the new place shapes it (then fused).
    #[test]
    fn a_landing_replaces_the_place_and_keeps_the_own_curve() {
        let (old, new) = (rounded(0., 60., 200., 100., 16.), rounded(0., 0., 200., 100., 16.));
        let place = CurvePlace { old, new };
        assert_eq!(place.landed(old), (new, false));
        let card = rounded(40., 30., 40., 40., 8.);
        assert_eq!(place.landed(card), (card, false));
        let corner = rounded(2., 2., 40., 40., 8.);
        let (fused, shaped) = place.landed(corner);
        assert!(shaped && fused != corner);
        // A record: no old place, its own curves within the new one.
        let record = CurvePlace { old: CornerClip::default(), new };
        assert_eq!(record.landed(CornerClip::default()), (new, false));
        assert!(CurvePlace::default().is_still());
    }

    /// Strictly inside and clear of the corner boxes: not shaped; touching an
    /// edge or with a corner in a corner box: maybe.
    #[test]
    fn a_place_shapes_only_curves_at_its_edges_or_corners() {
        let place = rounded(0., 0., 200., 100., 16.);
        assert!(!place.may_shape(&rounded(40., 30., 40., 40., 8.)));
        assert!(!place.may_shape(&place));
        assert!(place.may_shape(&rounded(0., 30., 40., 40., 8.)), "on its edge");
        assert!(place.may_shape(&rounded(4., 4., 40., 40., 8.)), "in its corner box");
        assert!(place.may_shape(&rounded(150., 80., 40., 15., 8.)), "near its bottom right corner");
        assert!(!CornerClip::default().may_shape(&place));
    }
}
