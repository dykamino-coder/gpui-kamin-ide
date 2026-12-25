//! One ownership boundary for every atomic piece, including early overlay routes.

use crate::{dom::Element, layout::options::RenderOpts, text::inline::Piece};

pub(super) fn build(
    e: &Element,
    opts: &RenderOpts,
    f: impl FnOnce() -> Option<Piece>,
) -> Option<Piece> {
    if !gpui::document_layout_naming() {
        return f();
    }
    let (_identity, owner, number) = crate::layout::retained::capture::element_identity(opts, e);
    let wrap = |element| {
        crate::layout::retained::capture::wrap(
            element,
            owner,
            number,
            opts.frag.layout_capture.clone(),
        )
    };
    Some(match f()? {
        Piece::Atom(element) => Piece::Atom(wrap(element)),
        Piece::Overlay(element, at) => Piece::Overlay(wrap(element), at),
        text => text,
    })
}
