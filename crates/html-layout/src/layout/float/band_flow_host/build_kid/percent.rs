//! Percentage widths of a band child against its containing block.

use crate::style::computed::{Computed, LenCx};
use crate::style::values::value::Len;
use crate::values::ValueCx;

/// Resolves the percentages of the width, its limits and the paddings against
/// the containing block (CSS 2.1 §10.2, §10.4, §8.4): the frame the child is laid
/// out in is the window beside the floats less the margins the host keeps.
///
/// A width of `100%` is also how `stretch` is written, and `stretch` fills the
/// window: outside a float it stays for the frame.
pub(super) fn resolve(c: &mut Computed, float: bool, cb: f32, vcx: ValueCx<'_>) {
    let used = |l: Option<Len>, c: &Computed| {
        let l = l.filter(|l| l.needs_basis())?;
        LenCx {
            basis: Some(cb),
            ..LenCx::box_viewport(Some(vcx.viewport), c)
        }
        .px(l, vcx)
    };
    let own = &c.reset_box_layout;
    let stretch = !float && own.width == Some(Len::Pct(1.0));
    let width = used(own.width.filter(|_| !stretch), c);
    let limits = [own.min_width, own.max_width].map(|l| used(l, c));
    let p = own.padding;
    let padding = [p.top, p.right, p.bottom, p.left].map(|l| used(l, c));
    if width.is_none() && limits.iter().chain(&padding).all(Option::is_none) {
        return;
    }
    let own = &mut c.reset_box_layout;
    let set = |l: &mut Option<Len>, v: Option<f32>| {
        if let Some(v) = v {
            *l = Some(Len::Px(v));
        }
    };
    set(&mut own.width, width);
    set(&mut own.min_width, limits[0]);
    set(&mut own.max_width, limits[1]);
    let [top, right, bottom, left] = padding;
    set(&mut own.padding.top, top);
    set(&mut own.padding.right, right);
    set(&mut own.padding.bottom, bottom);
    set(&mut own.padding.left, left);
}
