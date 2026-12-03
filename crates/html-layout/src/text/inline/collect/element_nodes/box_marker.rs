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
