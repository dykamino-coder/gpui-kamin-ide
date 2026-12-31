//! The order in which the host paints the layers of its children.

use super::{Kid, Kind, Slot};

/// Painting layer of a host child (CSS 2.1 Appendix E): in-flow block-level
/// boxes paint their backgrounds (step 4) below floats (step 5), and inline
/// content (step 7) above them. An anonymous inline run has no box of its
/// own, so it is painted entirely in the inline layer. A paint group
/// (`Kid::group`), a float included, is painted atomically with all its
/// descendants by the queue of its stacking context (steps 3, 8 and 9; CSS
/// Color 4 §opacity): step 5 is for floats that are not positioned.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Layer {
    Block,
    Float,
    Inline,
    Group,
}

fn layer(kid: &Kid) -> Layer {
    match kid.kind {
        _ if kid.group.is_some() => Layer::Group,
        Kind::Float { .. } => Layer::Float,
        _ if kid.anon => Layer::Inline,
        _ => Layer::Block,
    }
}

/// The children of `layer` and their places as a flat list in paint order, at
/// any depth (a `Kind::Nest` box before its own children). The descendants of a
/// paint group belong to the group's own holder, not to the host's layers
/// (Blink `BoxFragmentPainter::PaintFloatingChildren` skips self-painting
/// layers).
pub(super) fn flatten<'a>(
    kids: &'a [Kid],
    slots: &'a [Slot],
    which: Layer,
    out: &mut Vec<(&'a Kid, &'a Slot)>,
) {
    for (kid, s) in kids.iter().zip(slots.iter()) {
        let own = layer(kid);
        if own == which {
            out.push((kid, s));
        }
        if kid.group.is_some() {
            continue;
        }
        if let Some(nest) = kid.nest.as_ref() {
            flatten(&nest.kids, &s.kids, which, out);
        }
    }
}
