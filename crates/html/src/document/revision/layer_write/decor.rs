//! A paint-only change of an element's text decoration
//! (`PaintValue::TEXT_DECORATION`): its lines lie on the text of the element
//! and of its inline descendants (css-text-decor-3 §2.1), in the paragraph
//! that holds it, not in the element's own commands. The kept paragraph of
//! that text takes the new decorated runs between frames, and its
//! decoration runs in the layer are recorded again before the next frame
//! replays (`layout::reuse::paragraph::decor`), as Gecko repaints a frame
//! whose `text-decoration-*` changed without a reflow (`nsStyleStruct.cpp:3031`,
//! `nsChangeHint_RepaintFrame`).

use super::super::paint_damage::{PaintDamage, PaintValue};
use super::super::patch::Path;
use super::taken::Taken;
use crate::dom::{Element, Node};
use crate::layout::reuse::paragraph::{DecorRepaint, DecorRestyle};
use crate::style::computed::ResetTextBox;

/// What gives a new text decoration to the kept paragraphs
/// (`layout::reuse::Store::restyle_decorations`).
pub(in crate::document::revision) trait Restyle:
    Fn(u64, &[u64], &ResetTextBox) -> DecorRestyle
{
}
impl<F: Fn(u64, &[u64], &ResetTextBox) -> DecorRestyle> Restyle for F {}

/// `damage` of box `b` without its text decoration, which `restyle` gave to
/// the kept paragraph of the text: its runs are queued in `out` unless the
/// box is `unseen` (under a block the frame skipped). `None`: the frame is built.
pub(super) fn take(
    damage: PaintDamage,
    b: &Element,
    unseen: impl FnOnce() -> bool,
    restyle: &impl Restyle,
    out: &mut Vec<DecorRepaint>,
) -> Option<PaintDamage> {
    if !damage.changes(PaintValue::TEXT_DECORATION) {
        return Some(damage);
    }
    let repaint = decoration(b, restyle)?;
    if !unseen() {
        out.push(repaint);
    }
    Some(damage.without(PaintValue::TEXT_DECORATION))
}

/// What the layer took: the boxes recorded again, those waiting off the
/// screen and the decoration runs recorded again.
pub(super) fn taken(
    records: Vec<(Path, u64)>,
    deferred: Vec<(Path, u64)>,
    decor: Vec<DecorRepaint>,
) -> Taken {
    Taken {
        records,
        deferred,
        decor,
    }
}

/// The decoration change of box `b` (its new style; `restyle` gives it, with
/// the element's inline descendants, to the kept paragraphs,
/// `Store::restyle_decorations`): the decoration runs that paint again, or
/// `None` when the frame is built: the change reaches text out of one
/// paragraph (a descendant that is not a plain inline box, a `::first-line`
/// or `::first-letter` style), or no kept paragraph took it.
fn decoration(
    b: &Element,
    restyle: impl FnOnce(u64, &[u64], &ResetTextBox) -> DecorRestyle,
) -> Option<DecorRepaint> {
    let mut inner = Vec::new();
    let why = if !inline_descendants(b.children.as_slice(), &mut inner) {
        "its decoration reaches a descendant that is not a plain inline box"
    } else if b.first_letter.is_some() || b.first_line.is_some() {
        "its decoration reaches a first-line or first-letter style"
    } else {
        inner.sort_unstable();
        let style = b.style.cascaded();
        match restyle(b.node_id, &inner, &*style.reset_text_box) {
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

/// Collect the element descendants of `nodes` into `out`; `false` when one
/// is not an in-flow non-atomic inline box (nor `display: none`): its text,
/// if any, lies in another formatting context or paragraph.
fn inline_descendants(nodes: &[Node], out: &mut Vec<u64>) -> bool {
    use crate::style::computed::{Display, Position};
    nodes.iter().all(|n| {
        let Node::Element(e) = n else {
            return true;
        };
        let style = e.style.cascaded();
        let boxes = &style.reset_box_layout;
        let placed = matches!(
            style.reset_positioned.position,
            Some(Position::Absolute | Position::Fixed)
        );
        match boxes.display {
            Some(Display::None) => true,
            None if !placed && boxes.float.is_none_or(|f| f == 0) => {
                out.push(e.node_id);
                inline_descendants(e.children.as_slice(), out)
            }
            _ => false,
        }
    })
}
