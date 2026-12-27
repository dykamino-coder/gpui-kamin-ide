//! A paint group and the box in it, each with the used values it keeps: the
//! offset and the effects of a box move to the group around the box.

use super::{Computed, LenCx, Position};
use crate::style::values::value::Len;
use crate::values::ValueCx;

impl Computed {
    /// The box in its paint group: what moves it and what groups it is on the
    /// group.
    pub fn project_group_shell(&mut self) {
        self.reset_effects.opacity = None;
        self.reset_transforms.translate = None;
        self.reset_transforms.transform = None;
        self.reset_transforms.rotate_prop = None;
        self.reset_transforms.scale_prop = None;
        if self.reset_positioned.position == Some(Position::Relative) {
            self.reset_positioned.inset = Default::default();
        }
    }

    /// The offset of the group in pixels of the containing block, `cb` wide
    /// and high (CSS 2.1 §9.4.3, §9.3.2): its own parent is no such block. A
    /// percentage without a base is `auto`.
    pub fn project_group_insets(&mut self, cb: [Option<f32>; 2], vcx: ValueCx<'_>) {
        let lengths = LenCx::box_viewport(Some(vcx.viewport), self);
        let pixels = |l: Option<Len>, basis: Option<f32>| match l {
            Some(l) if l.may_use_basis() => LenCx { basis, ..lengths }
                .px_strict(Some(l), vcx)
                .map(Len::Px),
            l => l,
        };
        let inset = &mut self.reset_positioned.inset;
        inset.left = pixels(inset.left, cb[0]);
        inset.right = pixels(inset.right, cb[0]);
        inset.top = pixels(inset.top, cb[1]);
        inset.bottom = pixels(inset.bottom, cb[1]);
    }
}

impl Len {
    /// The pixels depend on the containing block, or may.
    pub fn may_use_basis(&self) -> bool {
        matches!(self, Len::Pct(_) | Len::Calc(_) | Len::Math(_))
    }
}
