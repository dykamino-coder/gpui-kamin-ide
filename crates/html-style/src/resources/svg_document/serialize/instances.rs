//! Specialize only targets whose color functions depend on the use tree.
//! One queue and namespace cover the complete rasterizer input.

use super::{Element, Node, SerializeCx, ValueCx, write_with};
use crate::resources::svg_document::ClipIds;
use crate::style::values::{color_space::StyleColor, svg_paint::SvgPaint};
use std::collections::{HashMap, HashSet};

#[derive(PartialEq, Eq, Hash)]
struct InstanceKey {
    target: *const Element,
    color: [u32; 4],
    fill: Option<*const SvgPaint>,
    stroke: Option<*const SvgPaint>,
}

fn deferred(paint: &SvgPaint) -> bool {
    match paint {
        SvgPaint::Server(server) => server.1.as_ref().is_some_and(deferred),
        SvgPaint::Color(StyleColor::Mix(_) | StyleColor::Relative(_)) => paint.depends_on_current(),
        _ => false,
    }
}

#[derive(Clone, Copy)]
struct Target<'a> {
    root: &'a Element,
    size: usize,
    dynamic: bool,
    changes_color: bool,
    links: bool,
}

pub(super) struct Instances<'a> {
    pub(super) root: &'a Element,
    targets: HashMap<&'a str, Target<'a>>,
    copies: HashMap<InstanceKey, usize>,
    pending: Vec<(&'a Element, SerializeCx<'a>)>,
    remaining: usize,
    dynamic: bool,
}

fn link(e: &Element) -> Option<&str> {
    if e.tag != "use" {
        return None;
    }
    e.attr("href")
        .or_else(|| e.attr("xlink:href"))?
        .trim()
        .strip_prefix('#')
}

impl<'a> Instances<'a> {
    pub(super) fn new(root: &'a Element) -> Self {
        let mut doc = Self {
            root,
            targets: HashMap::new(),
            copies: HashMap::new(),
            pending: Vec::new(),
            remaining: 100_000,
            dynamic: false,
        };
        doc.dynamic = doc.index(root).dynamic;
        doc
    }

    fn index(&mut self, e: &'a Element) -> Target<'a> {
        let own = e.style.cascaded();
        let group = &own.reset_svg_math;
        let mut t = Target {
            root: e,
            size: 1,
            links: link(e).is_some(),
            changes_color: own.inh.ui.color.is_some(),
            dynamic: own.reset_cascade.color_function.is_some()
                || [&group.svg_fill, &group.svg_stroke]
                    .into_iter()
                    .flatten()
                    .any(deferred),
        };
        let id = e.attr("id").filter(|id| !self.targets.contains_key(*id));
        if let Some(id) = id {
            self.targets.insert(id, t);
        }
        for node in &e.children {
            if let Node::Element(child) = node {
                let part = self.index(child);
                t.size += part.size;
                t.links |= part.links;
                t.changes_color |= part.changes_color;
                t.dynamic |= part.dynamic;
            }
        }
        if let Some(id) = id {
            self.targets.insert(id, t);
        }
        t
    }

    // Test the authored graph before renaming any edge. A back edge must
    // remain invalid even when its source is itself an instance.
    fn reaches(&self, root: &Element, source: &Element) -> bool {
        let mut seen = HashSet::new();
        let mut stack = vec![root];
        while let Some(node) = stack.pop() {
            if std::ptr::eq(node, source) {
                return true;
            }
            if !seen.insert(std::ptr::from_ref(node)) {
                continue;
            }
            if let Some(next) = link(node).and_then(|id| self.targets.get(id)) {
                stack.push(next.root);
            }
            for child in &node.children {
                if let Node::Element(e) = child {
                    stack.push(e);
                }
            }
        }
        false
    }

    pub(super) fn reference(
        &mut self,
        e: &Element,
        cx: SerializeCx<'a>,
        ids: &ClipIds,
    ) -> Option<String> {
        if !self.dynamic {
            return None;
        }
        let target = *self.targets.get(link(e)?)?;
        if !(target.links || target.dynamic || target.changes_color) {
            return None;
        }
        if target.links && self.reaches(target.root, e) {
            return Some(String::new());
        }
        let c = cx.color;
        let key = InstanceKey {
            target: std::ptr::from_ref(target.root),
            color: [c.r, c.g, c.b, c.a].map(f32::to_bits),
            fill: cx.fill.map(std::ptr::from_ref),
            stroke: cx.stroke.map(std::ptr::from_ref),
        };
        let serial = if let Some(serial) = self.copies.get(&key) {
            *serial
        } else {
            // Reserve a complete subtree before publishing a reference. As
            // with a cyclic use, an inadmissible use has no instance.
            let Some(left) = self.remaining.checked_sub(target.size) else {
                return Some(String::new());
            };
            self.remaining = left;
            let serial = self.copies.len() + 1;
            self.copies.insert(key, serial);
            self.pending.push((
                target.root,
                SerializeCx {
                    copy: true,
                    new_id: Some(serial),
                    ..cx
                },
            ));
            serial
        };
        Some(format!("#{}", ids.instance(serial)))
    }

    // A work list keeps use depth off the call stack. Generated definitions
    // never become siblings inside authored content such as a switch.
    pub(super) fn finish(&mut self, out: &mut String, ids: &ClipIds, vcx: ValueCx<'_>) {
        if self.pending.is_empty() {
            return;
        }
        out.push_str("<defs>");
        while let Some((target, cx)) = self.pending.pop() {
            write_with(target, out, ids, cx, self, vcx);
        }
        out.push_str("</defs>");
    }
}

impl<'a> SerializeCx<'a> {
    // Resolve all inherited presentation inputs against this traversal's
    // parent, even when the source tree already has materialized styles.
    pub(super) fn descend(self, e: &'a Element) -> Self {
        let own = e.style.cascaded();
        let group = &own.reset_svg_math;
        Self {
            color: crate::style::cascade::compute::inherited_color(own, Some(self.color))
                .unwrap_or(self.color),
            fill: group
                .svg_fill
                .as_ref()
                .or(self.fill)
                .filter(|p| deferred(p)),
            stroke: group
                .svg_stroke
                .as_ref()
                .or(self.stroke)
                .filter(|p| deferred(p)),
            new_id: None,
            ..self
        }
    }
}
