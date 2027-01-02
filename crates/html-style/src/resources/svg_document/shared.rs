//! What a drawing of the document takes from another one.
//!
//! A reference `#id` names an element of the whole document (SVG 2 section
//! 16.1), and pages keep their icons in one hidden `<svg>` of symbols. The
//! rasterizer gets every outermost `<svg>` as a document of its own, so the
//! elements a drawing refers to and does not hold are found here once per
//! document and written at the end of its markup.

pub(super) mod references;
mod source;
use crate::dom::{Element, Node};
use crate::values::ValueCx;
use references::references;
pub(crate) use source::{Inherited, Source};
use std::collections::{HashMap, HashSet};

#[derive(Default)]
pub struct SharedElements {
    by_id: HashMap<String, SharedElement>,
    nodes: HashSet<u64>,
    first: HashMap<String, u64>,
}

struct SharedElement {
    source: Source,
    markup: String,
    needs: Vec<String>,
}

#[derive(Default)]
struct Names<'a> {
    held: HashMap<&'a str, (&'a Element, Inherited)>,
    named: Vec<String>,
}

impl<'a> Names<'a> {
    fn read(&mut self, e: &'a Element, parent: &Inherited) {
        if let Some(id) = e.attr("id") {
            self.held.entry(id).or_insert_with(|| (e, parent.clone()));
        }
        references(e, &mut self.named);
        if e.children.is_empty() {
            return;
        }
        let next = parent.descend(e.style.cascaded());
        for child in &e.children {
            if let Node::Element(c) = child
                && !c.tag.eq_ignore_ascii_case("foreignObject")
            {
                self.read(c, &next);
            }
        }
    }

    fn id(&self, id: &str) -> Option<u64> {
        self.held.get(id).map(|(e, _)| e.node_id)
    }
}

fn drawings<'a>(
    nodes: &'a [Node],
    inside: bool,
    path: &mut Vec<&'a Element>,
    out: &mut Vec<Names<'a>>,
) {
    for node in nodes {
        let Node::Element(e) = node else { continue };
        let svg = e.tag == "svg";
        if svg && !inside {
            let mut names = Names::default();
            let parent = path
                .iter()
                .fold(Inherited::default(), |p, e| p.descend(e.style.cascaded()));
            names.read(e, &parent);
            out.push(names);
        }
        let inside = (inside || svg) && !e.tag.eq_ignore_ascii_case("foreignObject");
        if !e.children.is_empty() {
            path.push(e);
            drawings(&e.children, inside, path, out);
            path.pop();
        }
    }
}

fn inventory<'a>(nodes: &'a [Node], apart: &'a [Source]) -> Vec<Names<'a>> {
    // Only hidden nodes that won document-order lookup enter apart.
    let mut result = Vec::new();
    for source in apart {
        let mut names = Names::default();
        names.read(&source.root, &source.parent);
        source.parent.references(&mut names.named);
        result.push(names);
    }
    drawings(nodes, false, &mut Vec::new(), &mut result);
    result
}

/// Compare even a locally satisfied name with the first source node.
/// A hidden definition can precede a visible homonym.
pub(crate) fn candidates(nodes: &[Node], apart: &[Source]) -> HashMap<String, Option<u64>> {
    let drawings = inventory(nodes, apart);
    let mut known = HashMap::new();
    for drawing in &drawings {
        for (id, (e, _)) in &drawing.held {
            known.entry(*id).or_insert(e.node_id);
        }
    }
    drawings
        .iter()
        .flat_map(|d| &d.named)
        .map(|id| (id.clone(), known.get(id.as_str()).copied()))
        .collect()
}

impl SharedElements {
    pub(super) fn of(nodes: &[Node], apart: &[Source], vcx: ValueCx<'_>) -> Self {
        let drawings = inventory(nodes, apart);
        let mut shared = Self::default();
        if drawings.len() < 2 {
            return shared;
        }
        let mut held = HashMap::new();
        for drawing in &drawings {
            for (&id, entry) in &drawing.held {
                held.entry(id).or_insert(entry);
            }
        }
        let mut wanted = Vec::new();
        for drawing in &drawings {
            for id in &drawing.named {
                if let Some((e, _)) = held.get(id.as_str())
                    && drawing.id(id) != Some(e.node_id)
                {
                    wanted.push(id.clone());
                }
            }
        }
        while let Some(id) = wanted.pop() {
            if shared.by_id.contains_key(&id) {
                continue;
            }
            let Some(&(e, parent)) = held.get(id.as_str()) else {
                continue;
            };
            let source = Source {
                root: (*e).clone(),
                ancestors: Vec::new(),
                parent: parent.clone(),
            };
            let mut names = Names::default();
            names.read(e, parent);
            parent.references(&mut names.named);
            let needs = names.named;
            wanted.extend(needs.iter().cloned());
            hold(e, &mut shared.nodes);
            let markup = super::serialize::source_markup(&source, vcx);
            shared.by_id.insert(
                id,
                SharedElement {
                    source,
                    markup,
                    needs,
                },
            );
        }
        if !shared.by_id.is_empty() {
            source::dependencies(nodes, apart, &mut shared.nodes);
            shared.first = held
                .into_iter()
                .map(|(id, (e, _))| (id.to_owned(), e.node_id))
                .collect();
        }
        shared
    }

    pub(super) fn canonical(&self, e: &Element) -> bool {
        e.attr("id")
            .and_then(|id| self.first.get(id))
            .is_none_or(|&first| first == e.node_id)
    }

    /// Compute the closure first. A requested child already travels with
    /// its parent, regardless of which reference appeared first.
    pub(super) fn imports(&self, e: &Element) -> Vec<&Source> {
        if self.by_id.is_empty() {
            return Vec::new();
        }
        let mut local = Names::default();
        local.read(e, &Inherited::default());
        let mut wanted = std::mem::take(&mut local.named);
        let mut seen = HashSet::new();
        let mut roots = Vec::new();
        let mut nested = HashSet::new();
        while let Some(id) = wanted.pop() {
            let Some(target) = self.by_id.get(&id) else {
                continue;
            };
            let root = &target.source.root;
            if local.id(&id) == Some(root.node_id) || !seen.insert(root.node_id) {
                continue;
            }
            roots.push(&target.source);
            wanted.extend(target.needs.iter().cloned());
            for child in &root.children {
                if let Node::Element(c) = child {
                    hold(c, &mut nested)
                }
            }
        }
        roots.retain(|s| !nested.contains(&s.root.node_id));
        roots
    }

    /// The element `node` is a part of what other drawings show.
    pub(super) fn holds(&self, node: u64) -> bool {
        self.nodes.contains(&node)
    }

    /// Every shared element and its markup, in no order.
    pub(super) fn markups(&self) -> impl Iterator<Item = (&str, &str)> {
        let all = self.by_id.iter();
        all.map(|(id, e)| (id.as_str(), e.markup.as_str()))
    }
}

/// `e` refers to an element by id.
pub fn refers(e: &Element) -> bool {
    let mut ids = Vec::new();
    references(e, &mut ids);
    !ids.is_empty()
}

fn hold(e: &Element, nodes: &mut HashSet<u64>) {
    nodes.insert(e.node_id);
    for child in &e.children {
        if let Node::Element(c) = child {
            hold(c, nodes);
        }
    }
}

#[cfg(test)]
mod tests;
