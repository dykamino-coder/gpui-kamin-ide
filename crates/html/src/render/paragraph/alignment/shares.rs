//! What the used inline size of a line atom depends on (`AtomInline`).

use crate::dom::Element;
use crate::style::computed::{Computed, Display, Sides};
use crate::style::values::value::Len;
use crate::text::paragraph::AtomInline;

fn share(l: Option<Len>) -> bool {
    matches!(l, Some(Len::Pct(_)) | Some(Len::Calc(_)))
}

/// Whether a size, margin or padding is a share of the inline size of the
/// containing block (CSS 2 sections 8.3, 8.4, 10.2, 10.4).
pub(super) fn of(st: &Computed) -> bool {
    let b = &st.reset_box_layout;
    let sides = |s: &Sides| share(s.top) || share(s.right) || share(s.bottom) || share(s.left);
    share(b.width)
        || share(b.min_width)
        || share(b.max_width)
        || sides(&b.margin)
        || sides(&b.padding)
}

/// Whether a height is a share of the height of the containing block.
pub(super) fn of_height(st: &Computed) -> bool {
    let b = &st.reset_box_layout;
    share(b.height) || share(b.min_height) || share(b.max_height)
}

fn replaced(e: &Element) -> bool {
    matches!(
        e.tag.as_str(),
        "img" | "svg" | "canvas" | "video" | "embed" | "object" | "iframe"
    )
}

pub(crate) fn atom_inline(e: &Element) -> AtomInline {
    let st = &*e.style.used();
    if !of(st) {
        return if fixed(e, st) {
            AtomInline::Style
        } else {
            AtomInline::ByContent
        };
    }
    let b = &st.reset_box_layout;
    let replaced = replaced(e);
    // A replaced box whose width or largest width is a percentage gives way
    // down to its own smallest width (css-sizing-3 section 5.2.2).
    let min = (replaced && (share(b.width) || share(b.max_width))).then(|| {
        let px = |l: Option<Len>| match l {
            Some(Len::Px(v)) => v,
            _ => 0.0,
        };
        let border = st.borders();
        let edges = [
            b.margin.left,
            b.margin.right,
            b.padding.left,
            b.padding.right,
            border.left,
            border.right,
        ];
        px(b.min_width) + edges.into_iter().map(px).sum::<f32>()
    });
    AtomInline::Block {
        shrink: !replaced && matches!(b.width, None | Some(Len::Auto)),
        min,
    }
}

/// Whether the used inline size is fixed by the atom's own style, so the
/// shrink-to-fit width (CSS 2.1 §10.3.9, `min(max(min-content, available),
/// max-content)`) is never computed: a definite `width` is used as is,
/// clamped by definite `min-width`/`max-width` (§10.4), none of which depend
/// on the containing block or the content. Blink likewise asks an
/// atomic inline for min/max sizes only when its inline size is `auto`.
/// Tables (the width is only a minimum, §17.5.2), replaced and ruby boxes,
/// own vertical writing and baked animation frames keep the measured path.
fn fixed(e: &Element, st: &Computed) -> bool {
    let layout = &st.reset_box_layout;
    let definite = |l: Option<Len>| matches!(l, Some(Len::Px(_)));
    matches!(
        layout.display,
        Some(Display::InlineBlock) | Some(Display::InlineFlex) | Some(Display::InlineGrid)
    ) && st.reset_context.inline_display != Some(true)
        && st.reset_text_box.ruby_role.is_none()
        && e.anim.is_none()
        && !st.wm().vertical()
        && e.style.cascaded().inh.writing.writing_mode.is_none()
        && !replaced(e)
        && definite(layout.width)
        && (layout.min_width.is_none() || definite(layout.min_width))
        && (layout.max_width.is_none() || definite(layout.max_width))
}
