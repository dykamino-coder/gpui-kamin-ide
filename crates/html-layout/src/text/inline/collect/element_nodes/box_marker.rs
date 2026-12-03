//! Inline boundary markers carry their own border edges independently of paint bands.

use crate::style::computed::BoxStyle;
use crate::style::values::value::px_lossy_zero as px;
use crate::text::inline::{Piece, physical_sides};

pub(super) fn marker(
    merged: &BoxStyle,
    inherited: &BoxStyle,
    box_id: u32,
    start: bool,
    own_rtl: bool,
) -> Piece {
    let mut style = merged.clone();
    style.reset_context.spacer_edge = Some((box_id, start, own_rtl));
    let padding = merged.reset_box_layout.padding;
    let border = merged.borders();
    style.inline_decoration.physical_padding = Some(physical_sides::project(
        inherited,
        [
            px(padding.top) + px(border.top),
            px(padding.right) + px(border.right),
            px(padding.bottom) + px(border.bottom),
            px(padding.left) + px(border.left),
        ],
    ));
    Piece::Text {
        text: String::new(),
        style,
    }
}

/// The same input address is used by paragraph and word-row formatters.
pub(super) fn named_id(e: &crate::dom::Element, cx: &crate::text::inline::CollectCx) -> u32 {
    if !gpui::document_layout_naming() {
        return 0;
    }
    cx.layout
        .doc()
        .boxes
        .borrow()
        .element_box(e)
        .and_then(|id| id.slot.checked_add(1))
        .unwrap_or(0)
}

/// Break controls own an empty inline box before the control's text offset.
pub(super) fn break_box(
    e: &crate::dom::Element,
    inherited: &BoxStyle,
    cx: &crate::text::inline::CollectCx,
    out: &mut Vec<Piece>,
) {
    let id = named_id(e, cx);
    if id == 0 {
        return;
    }
    let style = crate::style::cascade::materialize::box_style(
        inherited,
        &e.style,
        cx.layout.doc().frame_values(),
    );
    for start in [true, false] {
        out.push(marker(&style, inherited, id, start, style.wm().rtl()));
    }
}
