//! What a drawing of the document takes from another one.
//!
//! A reference `#id` names an element of the whole document (SVG 2 section
//! 16.1), and pages keep their icons in one hidden `<svg>` of symbols. The
//! rasterizer gets every outermost `<svg>` as a document of its own, so the
//! elements a drawing refers to and does not hold are found here once per
//! document and written at the end of its markup.

use super::ClipIds;
use super::serialize::write_in;
use crate::dom::{Element, Node};
use crate::values::ValueCx;
use std::collections::{HashMap, HashSet};

/// The elements more than their own drawing refers to, by id.
#[derive(Default)]
pub struct SharedElements {
    by_id: HashMap<String, SharedElement>,
    nodes: HashSet<u64>,
}

struct SharedElement {
    markup: String,
    /// The ids it refers to and does not hold.
    needs: Vec<String>,
}

/// The ids of a subtree of SVG content and those it refers to.
#[derive(Default)]
struct Names<'a> {
    held: HashMap<&'a str, &'a Element>,
    named: Vec<String>,
}

impl<'a> Names<'a> {
    fn of(e: &'a Element) -> Self {
        let mut names = Self::default();
        names.read(e);
        names
    }

    fn read(&mut self, e: &'a Element) {
        if let Some(id) = e.attr("id") {
            self.held.entry(id).or_insert(e);
        }
        references(e, &mut self.named);
        for child in &e.children {
            match child {
                // The HTML inside is laid out apart; its drawings are their own.
                Node::Element(c) if !c.tag.eq_ignore_ascii_case("foreignObject") => self.read(c),
                _ => {}
            }
        }
    }

    fn missing(self) -> Vec<String> {
        let held = self.held;
        let missing = self.named.into_iter();
        missing.filter(|id| !held.contains_key(&**id)).collect()
    }
}

/// The ids `e` itself refers to: `href` of the elements that draw or extend
/// another one, and `url(#id)` of an attribute or a cascaded paint.
fn references(e: &Element, out: &mut Vec<String>) {
    let link = !matches!(e.tag.as_str(), "a" | "image");
    for (name, value) in &e.attrs {
        if let Some(id) = value.strip_prefix('#')
            && link
            && matches!(name.as_str(), "href" | "xlink:href")
        {
            out.push(id.to_string());
        } else {
            url_ids(value, out);
        }
    }
    let style = e.style.used();
    let paints = &style.reset_svg_math;
    for paint in [&paints.svg_fill, &paints.svg_stroke].into_iter().flatten() {
        if let crate::style::values::svg_paint::SvgPaint::Server(server) = paint
            && let Some(id) = server.0.strip_prefix('#')
        {
            out.push(id.to_owned());
        }
    }
}

fn url_ids(value: &str, out: &mut Vec<String>) {
    for rest in value.split("url(").skip(1) {
        let inner = rest.split(')').next().unwrap_or_default();
        let inner = inner.trim_matches(|c: char| c.is_whitespace() || c == '"' || c == '\'');
        if let Some(id) = inner.strip_prefix('#') {
            out.push(id.to_string());
        }
    }
}

/// The outermost drawings of `nodes`, in document order.
fn drawings<'a>(nodes: &'a [Node], inside: bool, out: &mut Vec<&'a Element>) {
    for node in nodes {
        let Node::Element(e) = node else { continue };
        let svg = e.tag == "svg";
        if svg && !inside {
            out.push(e);
        }
        let inside = (inside || svg) && !e.tag.eq_ignore_ascii_case("foreignObject");
        drawings(&e.children, inside, out);
    }
}

/// The ids the drawings in `nodes` and the elements `apart` name and none of
/// them holds.
pub(crate) fn missing(nodes: &[Node], apart: &[Element]) -> Vec<String> {
    let mut found = Vec::new();
    drawings(nodes, false, &mut found);
    found.extend(apart);
    let mut all = Names::default();
    for e in found {
        all.read(e);
    }
    all.missing()
}

impl SharedElements {
    /// `apart`: the elements drawings name that have no box in `nodes`.
    pub(super) fn of(nodes: &[Node], apart: &[Element], vcx: ValueCx<'_>) -> Self {
        let mut found = Vec::new();
        drawings(nodes, false, &mut found);
        found.extend(apart);
        let mut shared = Self::default();
        if found.len() < 2 {
            return shared;
        }
        let names: Vec<Names> = found.into_iter().map(Names::of).collect();
        // The first element with an id is the one it names.
        let mut held: HashMap<&str, &Element> = HashMap::new();
        for (id, e) in names.iter().flat_map(|n| &n.held) {
            held.entry(id).or_insert(e);
        }
        let mut wanted: Vec<String> = names.into_iter().flat_map(Names::missing).collect();
        while let Some(id) = wanted.pop() {
            if shared.by_id.contains_key(&id) {
                continue;
            }
            let Some(e) = held.get(id.as_str()) else {
                continue;
            };
            let mut markup = String::new();
            write_in(e, &mut markup, &ClipIds::for_document(e), vcx);
            let needs = Names::of(e).missing();
            wanted.extend(needs.iter().cloned());
            hold(e, &mut shared.nodes);
            shared.by_id.insert(id, SharedElement { markup, needs });
        }
        shared
    }

    /// Writes what the drawing `e` refers to and does not hold.
    pub(super) fn write_missing(&self, e: &Element, out: &mut String) {
        if self.by_id.is_empty() {
            return;
        }
        let mut wanted = Names::of(e).missing();
        let mut written = HashSet::new();
        while let Some(id) = wanted.pop() {
            let Some(shared) = self.by_id.get(&id) else {
                continue;
            };
            if !written.insert(id) {
                continue;
            }
            if written.len() == 1 {
                out.push_str("<defs>");
            }
            out.push_str(&shared.markup);
            wanted.extend(shared.needs.iter().cloned());
        }
        if !written.is_empty() {
            out.push_str("</defs>");
        }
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
