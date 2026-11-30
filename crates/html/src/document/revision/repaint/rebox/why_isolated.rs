//! Why the walk of a rebuilt subtree differs from the build's
//! (`unit`, "isolated"), for the DevTools `why` journal: the first box of the
//! two trees that differs, and the part of it that differs.

use crate::dom::{Element, Node};

/// Journal the first difference of `walked` (the subtree's walk before the
/// batch) and `built` (the document build's boxes), if the journal is on.
pub(super) fn note(walked: &Element, built: &Element) {
    if !crate::why::enabled() {
        return;
    }
    crate::why::note("paint_path.rebox_isolated", || {
        first(walked, built).unwrap_or_else(|| "no difference found".into())
    });
}

/// The first differing box, depth first, and what differs.
fn first(a: &Element, b: &Element) -> Option<String> {
    let mut stack = vec![(a, b)];
    while let Some((a, b)) = stack.pop() {
        let at = format!("<{} {}>", a.tag, a.node_id);
        let part = if a.node_id != b.node_id || a.tag != b.tag {
            Some(format!(
                "box {} {} -> {} {}",
                a.tag, a.node_id, b.tag, b.node_id
            ))
        } else if a.anim.is_some() != b.anim.is_some() {
            Some(format!("anim {} -> {}", a.anim.is_some(), b.anim.is_some()))
        } else if let (Some(x), Some(y)) = (&a.anim, &b.anim)
            && !std::rc::Rc::ptr_eq(x, y)
            && x != y
        {
            Some("anim: other frames".into())
        } else if a.list_item != b.list_item || a.inline != b.inline {
            Some("list_item or inline".into())
        } else if a.attrs != b.attrs {
            Some(format!("attrs {:?} -> {:?}", a.attrs, b.attrs))
        } else if a.marks != b.marks {
            Some(difference(
                &format!("{:?}", a.marks),
                &format!("{:?}", b.marks),
            ))
        } else if a.style.cascaded() != b.style.cascaded() {
            let (x, y) = (a.style.cascaded(), b.style.cascaded());
            Some(format!(
                "style {}",
                difference(&format!("{x:?}"), &format!("{y:?}"))
            ))
        } else if a.children.len() != b.children.len() {
            Some(format!(
                "children {} -> {}",
                a.children.len(),
                b.children.len()
            ))
        } else {
            for pair in a.children.iter().zip(b.children.iter()).rev() {
                match pair {
                    (Node::Element(x), Node::Element(y)) => stack.push((x, y)),
                    (Node::Text(x), Node::Text(y)) if x == y => {}
                    _ => return Some(format!("{at}: a child text or kind")),
                }
            }
            None
        };
        if let Some(part) = part {
            return Some(format!("{at}: {part}"));
        }
    }
    None
}

/// About 60 characters of each side from just before their first difference.
fn difference(a: &str, b: &str) -> String {
    let at = a
        .char_indices()
        .zip(b.chars())
        .find(|((_, x), y)| x != y)
        .map_or(a.len().min(b.len()), |((i, _), _)| i);
    let from = |s: &str| {
        let mut start = at.saturating_sub(24).min(s.len());
        while !s.is_char_boundary(start) {
            start -= 1;
        }
        s[start..].chars().take(60).collect::<String>()
    };
    format!("{} -> {}", from(a), from(b))
}
