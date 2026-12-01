//! A paint-only change of an element's text decoration
//! (`PaintValue::TEXT_DECORATION`): its lines lie on the element's text, in
//! the paragraph that holds it, not in the element's own commands. The kept
//! paragraph of that text takes the new decorated runs between frames, and
//! its decoration runs in the layer are recorded again before the next
//! frame replays (`layout::reuse::paragraph::decor`), as Gecko repaints a
//! frame whose `text-decoration-*` changed without a reflow
//! (`nsStyleStruct.cpp:3031`, `nsChangeHint_RepaintFrame`).

use crate::dom::{Element, Node};
use crate::layout::reuse::paragraph::{DecorRepaint, DecorRestyle};
use crate::style::computed::ResetTextBox;

/// The decoration change of box `b` (its new style; `restyle` gives it to
/// the kept paragraphs, `Store::restyle_decorations`): the decoration runs
/// that paint again, or `None` when the frame is built: the change reaches
/// other text than the element's own (an element or pseudo-element child, a
/// `::first-line` or `::first-letter` style), or no kept paragraph took it.
pub(super) fn decoration(
    b: &Element,
    restyle: impl FnOnce(u64, &ResetTextBox) -> DecorRestyle,
) -> Option<DecorRepaint> {
    let own_text = b
        .children
        .as_slice()
        .iter()
        .all(|n| !matches!(n, Node::Element(_)));
    let why = if !own_text {
        "its decoration reaches the text of a child element"
    } else if b.first_letter.is_some() || b.first_line.is_some() {
        "its decoration reaches a first-line or first-letter style"
    } else {
        let style = b.style.cascaded();
        match restyle(b.node_id, &*style.reset_text_box) {
            DecorRestyle::Taken(repaint) => {
                crate::paint_path::add(&crate::paint_path::DECORATIONS, 1);
                return Some(repaint);
            }
            DecorRestyle::Unkept => "no kept paragraph holds its text",
            DecorRestyle::Refused(why) => why,
        }
    };
    crate::paint_path::refuse_with(&crate::paint_path::REFUSED_BY_LAYER, || {
        format!("decoration of <{}> {}: {why}", b.tag, b.node_id)
    });
    None
}
