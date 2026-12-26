//! Percentages of a box's inline size and paddings against a known containing block.

use super::len_cx::LenCx;
use crate::style::computed::Computed;
use crate::style::values::value::Len;
use crate::values::ValueCx;

impl Computed {
    /// Resolves the percentages of the width, its limits and the paddings
    /// against `cb`, the width of the containing block (CSS 2.1 §10.2, §10.4,
    /// §8.4), for a box laid out in a frame of another width.
    ///
    /// Only the stretch keyword fills the available frame. Its percentage
    /// representation alone cannot distinguish it from an authored 100% width.
    pub fn resolve_inline_percentages(&mut self, cb: f32, keep_stretch: bool, vcx: ValueCx<'_>) {
        let cx = LenCx {
            basis: Some(cb),
            ..LenCx::box_viewport(Some(vcx.viewport), self)
        };
        let own = &self.reset_box_layout;
        let waits = |l: &Option<Len>| l.is_some_and(Len::needs_basis);
        let width = waits(&own.width) && !(keep_stretch && own.stretch_size[0]);
        let p = &own.padding;
        let sides = [&p.top, &p.right, &p.bottom, &p.left];
        if !width
            && !waits(&own.min_width)
            && !waits(&own.max_width)
            && !sides.into_iter().any(waits)
        {
            return;
        }
        let own = &mut self.reset_box_layout;
        let resolve = |l: &mut Option<Len>| {
            if let Some(v) = l.filter(|l| l.needs_basis()).and_then(|l| cx.px(l, vcx)) {
                *l = Some(Len::Px(v));
            }
        };
        if width {
            resolve(&mut own.width);
        }
        resolve(&mut own.min_width);
        resolve(&mut own.max_width);
        let p = &mut own.padding;
        for side in [&mut p.top, &mut p.right, &mut p.bottom, &mut p.left] {
            resolve(side);
        }
    }
}
