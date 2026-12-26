//! Specialize only targets whose color functions depend on the use tree.
//! One queue and namespace cover the complete rasterizer input.

use super::super::shared::{SharedElements, Source};
use super::context::deferred;
use super::{Element, Node, SerializeCx, ValueCx, write_with};
use crate::resources::svg_document::ClipIds;
use crate::style::values::svg_paint::SvgPaint;
use std::collections::{HashMap, HashSet};

#[derive(PartialEq, Eq, Hash)]
struct InstanceKey {
    target: *const Element,
    color: [u32; 4],
    fill: Option<*const SvgPaint>,
    stroke: Option<*const SvgPaint>,
}

#[derive(Clone, Copy)]
struct Target<'a> {
    root: &'a Element,
    source: SerializeCx<'a>,
    size: usize,
    dynamic: bool,
    changes_color: bool,
    links: bool,
}

pub(super) struct Instances<'a> {
    shared: Option<&'a SharedElements>,
    pub(super) root: &'a Element,
    targets: HashMap<&'a str, Target<'a>>,
    copies: HashMap<InstanceKey, usize>,
    pending: Vec<(&'a Element, SerializeCx<'a>)>,
    remaining: usize,
    dynamic: bool,
}

fn link(e: &Element) -> Option<std::borrow::Cow<'_, str>> {
    if e.tag != "use" {
        return None;
    }
    let url = e.attr("href").or_else(|| e.attr("xlink:href"))?;
    let link = crate::style::values::svg_paint::local_url(url);
    link.starts_with('#').then_some(link)
}

impl<'a> Instances<'a> {
    pub(super) fn new(root: &'a Element, viewport: (f32, f32)) -> Self {
        Self::with_imports(root, viewport, &[], None)
    }

    pub(super) fn with_imports(
        root: &'a Element,
        viewport: (f32, f32),
        imports: &[&'a Source],
        shared: Option<&'a SharedElements>,
    ) -> Self {
        let mut doc = Self {
            shared,
            root,
            targets: HashMap::new(),
            copies: HashMap::new(),
            pending: Vec::new(),
            remaining: 100_000,
            dynamic: false,
        };
        if !imports.is_empty() || super::subtree_has(root, "use") {
            let mut cx = SerializeCx::root(root);
            cx.view_box = viewport;
            doc.dynamic = doc.index(root, cx).dynamic;
            for s in imports {
                let target = doc.index(&s.root, SerializeCx::parent(s).descend(&s.root));
                doc.dynamic |= target.dynamic;
            }
        }
        doc
    }

    pub(super) fn canonical(&self, e: &Element) -> bool {
        self.shared.is_none_or(|s| s.canonical(e))
    }

    fn index(&mut self, e: &'a Element, source: SerializeCx<'a>) -> Target<'a> {
        let own = e.style.cascaded();
        let group = &own.reset_svg_math;
        let mut t = Target {
            root: e,
            source,
            size: 1,
            links: link(e).is_some(),
            changes_color: own.declares_color(),
            dynamic: own.reset_cascade.color_function.is_some()
                || [&group.svg_fill, &group.svg_stroke]
                    .into_iter()
                    .flatten()
                    .any(deferred),
        };
        let id = e
            .attr("id")
            .filter(|id| self.canonical(e) && !self.targets.contains_key(*id));
        if let Some(id) = id {
            self.targets.insert(id, t);
        }
        for node in &e.children {
            if let Node::Element(child) = node {
                let mut next = source.descend(child);
                if e.tag == "svg" && !std::ptr::eq(e, self.root) {
                    next.view_box = super::view_box_ratio(e).unwrap_or_else(|| super::size_of(e));
                }
                let part = self.index(child, next);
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
            if let Some(next) = link(node).and_then(|id| self.targets.get(&id[1..])) {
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
        let target = *self.targets.get(&link(e)?[1..])?;
        if target.links && self.reaches(target.root, e) {
            return Some(String::new());
        }
        // Only a change of the effective inputs of a color function
        // justifies a copy. Declarations on the target mask parent inputs.
        let used = cx.descend(target.root);
        let original = target.source;
        let paint_changed = used.fill != original.fill || used.stroke != original.stroke;
        let color_changed = used.color != original.color;
        if !(paint_changed && (target.changes_color || target.links)
            || color_changed && (target.dynamic || target.links))
        {
            return None;
        }
        let c = used.color;
        let key = InstanceKey {
            target: std::ptr::from_ref(target.root),
            color: [c.r, c.g, c.b, c.a].map(f32::to_bits),
            fill: used.fill.map(std::ptr::from_ref),
            stroke: used.stroke.map(std::ptr::from_ref),
        };
        let serial = if let Some(serial) = self.copies.get(&key) {
            *serial
        } else {
            // The copy budget cannot invalidate an authored link. If a
            // complete specialization does not fit, retain native geometry.
            self.remaining = self.remaining.checked_sub(target.size)?;
            let serial = self.copies.len() + 1;
            self.copies.insert(key, serial);
            self.pending.push((
                target.root,
                SerializeCx {
                    // Geometry remains in the source viewport. Only
                    // presentation inputs come from the use parent.
                    view_box: original.view_box,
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
