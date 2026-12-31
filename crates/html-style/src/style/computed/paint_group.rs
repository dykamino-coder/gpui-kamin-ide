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

impl Computed {
    /// The padding of a box, and with `widths` its width and the limits of it,
    /// in pixels of its containing block, `cb` wide (CSS 2.1 sections 8.4,
    /// 10.2 and 10.4): its own parent in the layout is no such block. A width
    /// of 100% stays, as `stretch` is the same value.
    pub fn project_inline_sizes(&mut self, cb: f32, widths: bool, vcx: ValueCx<'_>) {
        let mut lengths = LenCx::box_viewport(Some(vcx.viewport), self);
        lengths.basis = Some(cb);
        let pixels = |l: Option<Len>| match l {
            Some(l) if l.may_use_basis() => {
                lengths.px_strict(Some(l), vcx).map(Len::Px).or(Some(l))
            }
            l => l,
        };
        let own = &self.reset_box_layout;
        let sides = [
            own.padding.top,
            own.padding.right,
            own.padding.bottom,
            own.padding.left,
        ];
        let sizes = [own.width, own.min_width, own.max_width];
        if sides.map(pixels) != sides {
            let padding = &mut self.reset_box_layout.padding;
            [padding.top, padding.right, padding.bottom, padding.left] = sides.map(pixels);
        }
        if widths && sizes.map(pixels) != sizes {
            let [width, min, max] = sizes.map(pixels);
            let own = &mut self.reset_box_layout;
            if own.width != Some(Len::Pct(1.0)) {
                own.width = width;
            }
            (own.min_width, own.max_width) = (min, max);
        }
    }
}

impl Len {
    /// The pixels depend on the containing block, or may.
    pub fn may_use_basis(&self) -> bool {
        matches!(self, Len::Pct(_) | Len::Calc(_) | Len::Math(_))
    }
}
