//! Render slices keep their own structural address below their permanent owner.

use crate::{
    dom::{BoxId, Node},
    layout::options::RenderOpts,
};
use gpui::LayoutIdentity;

/// Inner scopes leave before the fragment owner (struct fields drop in order).
pub struct FlowIdentity {
    _run: Option<RunIdentity>,
    _fragment: LayoutIdentity,
}

struct RunIdentity {
    _last: LayoutIdentity,
    _last_kind: LayoutIdentity,
    _first: LayoutIdentity,
    _first_kind: LayoutIdentity,
}

/// A whole published flow already has a unique permanent box. A render-only
/// slice instead needs its source extent: several sibling runs may share that
/// box. Construction/visit order must not merge their completed outputs.
pub fn flow_identity(
    opts: &RenderOpts,
    owner: Option<BoxId>,
    nodes: &[Node],
) -> Option<FlowIdentity> {
    if !gpui::document_layout_naming() {
        return None;
    }
    let fragment = super::identity_with_owner(opts, 0, owner).0;
    let doc = opts.cx.doc();
    let boxes = doc.boxes.borrow();
    let run = (boxes.flow_of(nodes) != owner).then(|| {
        let mut sources = nodes.iter().filter_map(|node| match node {
            Node::Element(element) => boxes
                .element_box(element)
                .map(|id| (1, (u64::from(id.generation) << 32) | u64::from(id.slot))),
            Node::Text(text) => text.first_source().map(|id| (2, u64::from(id.get()))),
        });
        let first = sources.next().unwrap_or((0, 0));
        let last = sources.next_back().unwrap_or(first);
        let first_kind = gpui::enter_layout_identity(first.0);
        let first = gpui::enter_layout_identity(first.1);
        let last_kind = gpui::enter_layout_identity(last.0);
        let last = gpui::enter_layout_identity(last.1);
        RunIdentity {
            _last: last,
            _last_kind: last_kind,
            _first: first,
            _first_kind: first_kind,
        }
    });
    Some(FlowIdentity {
        _run: run,
        _fragment: fragment,
    })
}
