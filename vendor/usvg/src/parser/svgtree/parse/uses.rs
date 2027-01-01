//! Instance cycles through nested `use` elements, like Blink's SVGUseElement
//! cycle check. Upstream looks one step deep and otherwise runs into the depth limit.
use super::*;

/// Whether expanding `link` (the target of `use_node`) reaches `use_node`
/// again, directly or through other `use` targets. Each target is walked once.
pub(super) fn reaches_itself<'input>(
    use_node: roxmltree::Node<'_, 'input>,
    link: roxmltree::Node<'_, 'input>,
    id_map: &HashMap<&str, roxmltree::Node<'_, 'input>>,
) -> bool {
    let mut seen = HashSet::from([link.id()]);
    let mut stack = vec![link];
    while let Some(target) = stack.pop() {
        for inner in target
            .descendants()
            .filter(|n| n.has_tag_name((SVG_NS, "use")))
        {
            if inner == use_node {
                return true;
            }
            if let Some(next) = resolve_href(inner, id_map) {
                if seen.insert(next.id()) {
                    stack.push(next);
                }
            }
        }
    }
    false
}
