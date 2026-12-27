//! Measure the byte sequence consumed by style_first_line. Inline controls
//! and out-of-flow overlays have no source width in that sequence.

use crate::dom::{Element, Node};
use crate::layout::cx::LayoutCx;
use crate::layout::float::split_flow::LineInput;
use crate::style::computed::BoxStyle;
use crate::text::inline::{self, Piece};

pub(super) fn finish(pieces: &mut [Piece]) {
    inline::collapse_across_pieces(pieces);
    inline::hyphenate_pieces(pieces);
    inline::space_transform_pieces(pieces);
}

pub(super) fn measure(
    nodes: &[Node],
    style: &BoxStyle,
    cx: &LayoutCx,
    atom: &mut dyn FnMut(&Element, &inline::atom_parent::AtomCx) -> Option<Piece>,
) -> LineInput {
    let mut pieces = inline::collect(nodes, style, atom, cx);
    finish(&mut pieces);
    inline::trim_edge_spaces_solid_atoms(&mut pieces);
    LineInput::from_pieces(pieces)
}
