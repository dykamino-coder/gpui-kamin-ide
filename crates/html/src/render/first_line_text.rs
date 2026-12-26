//! Measure the byte sequence consumed by style_first_line. Inline controls
//! and out-of-flow overlays have no source width in that sequence.

use crate::dom::Node;
use crate::layout::box_kind::{out_of_flow, real_inline};
use crate::layout::cx::LayoutCx;
use crate::style::computed::BoxStyle;
use crate::text::inline::{self, Piece};
use gpui::IntoElement;

pub(super) fn finish(pieces: &mut [Piece]) {
    inline::collapse_across_pieces(pieces);
    inline::hyphenate_pieces(pieces);
    inline::space_transform_pieces(pieces);
}

pub(super) fn measure(nodes: &[Node], style: &BoxStyle, cx: &LayoutCx) -> String {
    // Atom construction belongs to layout. Only its opaque boundary matters
    // to whitespace processing and the atom consumes no first-line text bytes.
    let mut pieces = inline::collect(
        nodes,
        style,
        &mut |e, _| {
            if out_of_flow(&e.style.used()) {
                Some(Piece::Overlay(
                    gpui::Empty.into_any_element(),
                    Default::default(),
                ))
            } else if !real_inline(e) {
                Some(Piece::Atom(gpui::Empty.into_any_element()))
            } else {
                None
            }
        },
        cx,
    );
    finish(&mut pieces);
    inline::trim_edge_spaces_solid_atoms(&mut pieces);
    let mut text = String::new();
    for piece in pieces {
        if let Piece::Text { text: part, style } = piece
            && !style.reset_context.inline_control
        {
            text.push_str(&part);
        }
    }
    text
}
