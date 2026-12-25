//! The compound matcher: one test of every simple selector of a compound
//! against one element, the same for the subject and for each compound a
//! combinator reaches (selectors-4 §4 «a compound selector matches an
//! element if every simple selector in it matches»).

use super::*;

/// Every simple selector of the compound `sel` holds on `node`, whose
/// ancestors are `path` and siblings `sibs`; `origin`: the subject's last
/// pseudo names a layer the caller builds and is not tested here.
pub(super) fn compound(
    sel: &Selector,
    node: &Ancestor,
    path: &[Ancestor],
    sibs: Sibs,
    cx: MatchCx<'_>,
    origin: bool,
) -> bool {
    if !names_hold(sel, node) {
        return false;
    }
    let own = sel.pseudo.iter().filter(|_| !origin);
    own.chain(&sel.also)
        .all(|p| pseudo_holds(sel, p, node, path, sibs, cx))
}

/// The type, id, attribute and class selectors of the compound.
fn names_hold(sel: &Selector, node: &Ancestor) -> bool {
    if let Some(t) = &sel.tag
        && !crate::style::css::default_ns::tag_matches(
            t,
            sel.tag_namespace,
            &node.tag,
            node.foreign,
        )
    {
        return false;
    }
    if let Some(id) = &sel.id
        && node.id.as_deref() != Some(id.as_str())
    {
        return false;
    }
    if !sel.attrs.iter().all(|a| {
        if a.name == super::super::has::HAS_SENTINEL {
            return node.matching.is_anchor(&node.key);
        }
        let name_matches = |name: &str| {
            if node.html_attrs {
                name.eq_ignore_ascii_case(&a.name)
            } else {
                name == a.name
            }
        };
        if let Some(attrs) = &node.qualified_attrs {
            attrs.iter().any(|(uri, name, value)| {
                a.namespace_matches(uri) && name_matches(name) && a.matches(Some(value))
            })
        } else {
            a.namespace_matches("")
                && node
                    .attrs
                    .iter()
                    .any(|(name, value)| name_matches(name) && a.matches(Some(value)))
        }
    }) {
        return false;
    }
    sel.classes.iter().all(|c| node.classes.contains(c))
}
