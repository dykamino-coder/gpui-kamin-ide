//! Specialize targets whose presentation or geometry depends on the use tree.
//! One queue and namespace cover the complete rasterizer input.

use super::super::shared::{SharedElements, Source};
use super::context::deferred;
use super::limits::InstanceBudget;
use super::viewport::{self, Size};
use super::{Element, Node, SerializeCx, ValueCx, write_with};
use crate::resources::svg_document::ClipIds;
use crate::style::values::svg_paint::SvgPaint;
use std::collections::{HashMap, HashSet};

#[derive(PartialEq, Eq, Hash)]
struct InstanceKey {
    target: *const Element,
    color: [u32; 4],
    viewport: [u32; 4],
    fill: Option<*const SvgPaint>,
    stroke: Option<*const SvgPaint>,
}

#[derive(Clone, Copy)]
struct Target<'a> {
    root: &'a Element,
    source: SerializeCx<'a>,
    viewport: bool,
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
    budget: InstanceBudget,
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
    pub(super) fn new(root: &'a Element, viewport: Size, vcx: ValueCx<'_>) -> Self {
        Self::with_imports(root, viewport, &[], None, vcx)
    }

    pub(super) fn with_imports(
        root: &'a Element,
        viewport: (f32, f32),
        imports: &[&'a Source],
        shared: Option<&'a SharedElements>,
        vcx: ValueCx<'_>,
    ) -> Self {
        let mut doc = Self {
            shared,
            root,
            targets: HashMap::new(),
            copies: HashMap::new(),
            pending: Vec::new(),
            budget: InstanceBudget::default(),
            dynamic: false,
        };
        if !imports.is_empty() || super::subtree_has(root, "use") {
            let mut cx = SerializeCx::root(root);
            cx.view_box = viewport;
            doc.dynamic = doc.index(root, cx, vcx).dynamic;
            let mut roots = vec![root];
            for s in imports {
                roots.push(&s.root);
                let target = doc.index(&s.root, SerializeCx::parent(s).descend(&s.root), vcx);
                doc.dynamic |= target.dynamic;
            }
            doc.budget = InstanceBudget::for_source(&roots, |e| doc.target(e));
        }
        doc
    }

    pub(super) fn canonical(&self, e: &Element) -> bool {
        self.shared.is_none_or(|s| s.canonical(e))
    }

    fn index(&mut self, e: &'a Element, source: SerializeCx<'a>, vcx: ValueCx<'_>) -> Target<'a> {
        let own = e.style.cascaded();
        let group = &own.reset_svg_math;
        let mut t = Target {
            root: e,
            source,
            viewport: viewport::depends_on_viewport(e),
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
                if !std::ptr::eq(e, self.root) {
                    next.view_box = viewport::content(e, source.view_box, None, vcx);
                }
                let part = self.index(child, next, vcx);
                t.viewport |= part.viewport;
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

    fn target(&self, e: &Element) -> Option<&'a Element> {
        let t = self.targets.get(&link(e)?[1..])?;
        if t.links && self.reaches(t.root, e) {
            None
        } else {
            Some(t.root)
        }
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

    pub(super) fn use_size(&self, e: &Element, parent: Size, vcx: ValueCx<'_>) -> Option<Size> {
        let target = self.targets.get(&link(e)?[1..])?;
        viewport::size(target.root, parent, Some(e), vcx)
    }

    pub(super) fn reference(
        &mut self,
        e: &Element,
        cx: SerializeCx<'a>,
        ids: &ClipIds,
        vcx: ValueCx<'_>,
    ) -> Option<String> {
        let target = *self.targets.get(&link(e)?[1..])?;
        // Percentage transforms are lowered to pixels in this viewport.
        // A nested SVG in the target establishes a new viewport as usual.
        let view = viewport::content(target.root, cx.view_box, Some(e), vcx);
        let source_view = viewport::content(target.root, target.source.view_box, None, vcx);
        let new_viewport = (target.viewport || target.links)
            && (view != source_view || cx.view_box != target.source.view_box);
        if !self.dynamic && !new_viewport {
            return None;
        }
        if target.links && self.reaches(target.root, e) {
            return Some(String::new());
        }
        // Declarations on the target mask parent inputs.
        let used = cx.descend(target.root);
        let original = target.source;
        let paint_changed = used.fill != original.fill || used.stroke != original.stroke;
        let color_changed = used.color != original.color;
        if !(new_viewport
            || paint_changed && (target.changes_color || target.links)
            || color_changed && (target.dynamic || target.links))
        {
            return None;
        }
        let c = if target.dynamic || target.links {
            used.color
        } else {
            crate::style::values::value::Color::BLACK
        };
        let key = InstanceKey {
            target: std::ptr::from_ref(target.root),
            viewport: [cx.view_box.0, cx.view_box.1, view.0, view.1].map(f32::to_bits),
            color: [c.r, c.g, c.b, c.a].map(f32::to_bits),
            fill: used.fill.map(std::ptr::from_ref),
            stroke: used.stroke.map(std::ptr::from_ref),
        };
        let serial = if let Some(serial) = self.copies.get(&key) {
            *serial
        } else {
            // The copy budget cannot invalidate an authored link. If a
            // complete specialization does not fit, retain native geometry.
            self.budget.reserve(target.root, vcx)?;
            let serial = self.copies.len() + 1;
            self.copies.insert(key, serial);
            self.pending.push((
                target.root,
                SerializeCx {
                    copy: true,
                    new_id: Some(serial),
                    instance_view: Some(view),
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
