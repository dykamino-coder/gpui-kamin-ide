//! Which band hosts keep a plan and the key of each across builds.

use crate::dom::Element;
use crate::layout::options::RenderOpts;

/// A build whose context the scalars describe: no fragmentation, line
/// clamping, ruby, trimmed inline ends or deferred out-of-flow identities.
pub(super) fn plain(opts: &RenderOpts) -> bool {
    let cx = &opts.cx;
    opts.frag.watch.is_none()
        && cx.fragmentation.lines.is_none()
        && cx.clamp.input.is_none()
        && cx.ruby.base.is_none()
        && cx.inline.trim_requests.is_empty()
        && cx.position.oof_identities.is_none()
}

/// The key of host `e` across builds: its node, or for an anonymous host
/// (the tail a float lifts into a host of its own) the node of its first
/// element child, which no other host holds; the entry's subtree compare
/// still decides.
pub(super) fn identity(e: &Element) -> Option<u64> {
    if e.node_id != 0 {
        return Some(e.node_id);
    }
    // The depth tells an anonymous host from an anonymous one inside it.
    fn first(e: &Element, depth: u64) -> Option<u64> {
        e.children.iter().find_map(|n| match n {
            crate::dom::Node::Element(c) if c.node_id != 0 => {
                Some(1 << 62 | depth << 54 | c.node_id)
            }
            crate::dom::Node::Element(c) if depth < 32 => gpui::descend(|| first(c, depth + 1)),
            // A source text node is in one place of the box tree too.
            crate::dom::Node::Text(t) => t
                .first_source()
                .map(|id| 1 << 61 | depth << 54 | u64::from(id.get())),
            _ => None,
        })
    }
    first(e, 0)
}

/// The subtree lays out from its values alone: no animation, no media whose
/// size follows its loading, no query container.
pub(super) fn settled(e: &Element) -> bool {
    super::super::plain::all_elements(e, |e| {
        let context = &e.style.used().reset_context;
        e.anim.is_none()
            && !matches!(e.tag.as_str(), "video" | "object" | "embed" | "iframe")
            && context.cq_size == (None, None)
            && context.cq_box == (None, None)
    })
}
