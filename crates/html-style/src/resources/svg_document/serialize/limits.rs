//! One capacity for XML storage, typed definitions and all use expansions.

use super::{Element, Node};
use crate::diagnostics::{Code, Diagnostic, Phase, Severity};
use crate::values::ValueCx;
use std::collections::HashMap;

// vendor/usvg/src/parser/svgtree/parse.rs subtracts the XML arena from
// the session capacity before it builds a typed node for each occurrence.
pub(super) const NODE_LIMIT: usize = 1_000_000;
const DEPTH_LIMIT: usize = 1024;
pub(super) const SOURCE_BYTE_LIMIT: usize = 64 * 1024 * 1024;

pub(super) fn warn(vcx: ValueCx<'_>) {
    vcx.doc.record_diagnostic(Diagnostic::observed(
        Code::ResourceLimit,
        Severity::Warning,
        Phase::Resource,
        None,
    ));
}

/// A generated target is at depth two, below the root and defs.
pub(super) fn fits(nodes: usize, subtree_depth: usize) -> bool {
    nodes <= NODE_LIMIT && subtree_depth <= DEPTH_LIMIT - 2
}

#[derive(Default, Clone, Copy)]
struct Cost {
    xml: usize,
    typed: usize,
    depth: usize,
}

impl Cost {
    fn total(self) -> usize {
        self.xml.saturating_add(self.typed)
    }
}

#[derive(Default)]
pub(super) struct InstanceBudget {
    remaining: usize,
    costs: HashMap<*const Element, Cost>,
}

impl InstanceBudget {
    pub(super) fn for_source<'a>(
        roots: &[&'a Element],
        resolve: impl Fn(&Element) -> Option<&'a Element>,
    ) -> Self {
        // Reserve the document root and the generated defs wrapper in both arenas.
        let mut budget = Self {
            remaining: NODE_LIMIT - 4,
            ..Self::default()
        };
        for &root in roots {
            let used = budget.measure(root, &resolve);
            budget.remaining = budget.remaining.saturating_sub(used.total());
        }
        budget
    }

    /// Postorder on the acyclic graph. An authored child occupies both
    /// arenas. A use edge expands only the typed subtree, every time.
    fn measure<'a>(
        &mut self,
        root: &'a Element,
        resolve: &impl Fn(&Element) -> Option<&'a Element>,
    ) -> Cost {
        let mut stack = vec![(root, false)];
        while let Some((e, exit)) = stack.pop() {
            let key = std::ptr::from_ref(e);
            if self.costs.contains_key(&key) {
                continue;
            }
            let linked = resolve(e);
            if !exit {
                stack.push((e, true));
                if let Some(target) = linked {
                    stack.push((target, false));
                }
                for child in &e.children {
                    if let Node::Element(el) = child {
                        stack.push((el, false));
                    }
                }
                continue;
            }
            // A synthesized clip is a sibling with one geometry child.
            let clip = usize::from(super::super::clip::may_synthesize(e));
            let own = 1 + 2 * clip;
            let mut cost = Cost {
                xml: own,
                typed: own,
                depth: clip,
            };
            for child in &e.children {
                let part = match child {
                    Node::Element(el) => self.costs[&std::ptr::from_ref(el)],
                    Node::Text(_) => Cost {
                        xml: 1,
                        typed: 1,
                        depth: 0,
                    },
                };
                cost.depth = cost.depth.max(part.depth + 1);
                cost.xml = cost.xml.saturating_add(part.xml);
                cost.typed = cost.typed.saturating_add(part.typed);
            }
            if let Some(target) = linked {
                let part = self.costs[&std::ptr::from_ref(target)];
                cost.typed = cost.typed.saturating_add(part.typed);
                cost.depth = cost.depth.max(part.depth + 2);
            }
            self.costs.insert(key, cost);
        }
        self.costs[&std::ptr::from_ref(root)]
    }

    pub(super) fn reserve(&mut self, root: &Element, vcx: ValueCx<'_>) -> Option<()> {
        // Redirecting an authored use replaces an expansion already counted
        // above. The new definition itself still expands its nested links.
        let cost = self.costs[&std::ptr::from_ref(root)];
        let used = NODE_LIMIT - self.remaining;
        if !fits(used.saturating_add(cost.total()), cost.depth) {
            warn(vcx);
            return None;
        };
        self.remaining -= cost.total();
        Some(())
    }
}

#[test]
fn transitive_expansions_are_charged_before_redirecting_a_link() {
    let doc = crate::values::DocumentValues::detached(Default::default());
    let nodes = crate::dom::parse_current(
        "<svg><g id='a'><rect/></g><g id='b'><use href='#a'/></g><use href='#b'/><use href='#b'/></svg>",
        "",
        Default::default(),
        &doc,
    );
    let root = super::instance_tests::svg(&nodes).unwrap();
    let mut elements = root.children.iter().filter_map(|n| match n {
        Node::Element(e) => Some(e),
        _ => None,
    });
    let a = elements.next().unwrap();
    let b = elements.next().unwrap();
    let mut budget = InstanceBudget::for_source(&[root], |e| match e.attr("href")? {
        "#a" => Some(a),
        "#b" => Some(b),
        _ => None,
    });
    // Seven XML elements, seven typed elements and 2 + 4 + 4 expansions.
    assert_eq!(budget.remaining, NODE_LIMIT - 4 - 7 - 7 - 10);
    budget.remaining = 5;
    assert!(budget.reserve(b, doc.values()).is_none());
    assert!(budget.reserve(a, doc.values()).is_some());
    assert_eq!(budget.remaining, 1);
    let (records, _) = doc.take_diagnostics();
    assert_eq!(records.len(), 1);
    assert_eq!(records[0].code, Code::ResourceLimit);
}
