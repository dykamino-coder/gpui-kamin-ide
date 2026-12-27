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
        // Width and both limits can each be stretch or an authored 100%.
        let resolve_size = [(own.width, 0), (own.min_width, 2), (own.max_width, 3)]
            .map(|(l, i)| waits(&l) && !(keep_stretch && own.stretch_size[i]));
        let p = &own.padding;
        if !resolve_size.contains(&true)
            && ![&p.top, &p.right, &p.bottom, &p.left]
                .into_iter()
                .any(waits)
        {
            return;
        }
        let own = &mut *self.reset_box_layout;
        let resolve = |l: &mut Option<Len>| {
            if let Some(v) = l.filter(|l| l.needs_basis()).and_then(|l| cx.px(l, vcx)) {
                *l = Some(Len::Px(v));
            }
        };
        for (l, needed) in [&mut own.width, &mut own.min_width, &mut own.max_width]
            .into_iter()
            .zip(resolve_size)
        {
            if needed {
                resolve(l);
            }
        }
        let p = &mut own.padding;
        for side in [&mut p.top, &mut p.right, &mut p.bottom, &mut p.left] {
            resolve(side);
        }
    }
}
