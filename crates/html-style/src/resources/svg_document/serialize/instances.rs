//! Specialize targets whose presentation or geometry depends on the use tree.
//! One queue and namespace cover the complete rasterizer input.

mod output;
use super::context::deferred;
use super::limits::InstanceBudget;
use super::viewport::{self, Size};
use super::{Element, Node, SerializeCx, ValueCx, write_with};
use crate::resources::svg_document::ClipIds;
use crate::style::values::svg_paint::SvgPaint;
use std::collections::{HashMap, HashSet};

#[derive(PartialEq, Eq, Hash)]
struct InstanceKey<'a> {
    font: (&'a str, [u32; 3]),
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
    pub(super) root: &'a Element,
    targets: HashMap<&'a str, Target<'a>>,
    copies: HashMap<InstanceKey<'a>, usize>,
    pending: Vec<(&'a Element, SerializeCx<'a>)>,
    budget: InstanceBudget,
    redirects: Vec<(std::ops::Range<usize>, &'a str)>,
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
    pub(super) fn new(root: &'a Element, viewport: (f32, f32), vcx: ValueCx<'_>) -> Self {
        let mut doc = Self {
            root,
            targets: HashMap::new(),
            copies: HashMap::new(),
            pending: Vec::new(),
            budget: InstanceBudget::default(),
            redirects: Vec::new(),
            dynamic: false,
        };
        if super::subtree_has(root, "use") {
            let mut cx = SerializeCx::root(root, vcx);
            cx.view_box = viewport;
            let indexed = doc.index(root, cx, vcx);
            doc.dynamic = indexed.dynamic;
            doc.budget = InstanceBudget::for_source(&[root], |e| doc.target(e));
        }
        doc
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
        let id = e.attr("id").filter(|id| !self.targets.contains_key(*id));
        if let Some(id) = id {
            self.targets.insert(id, t);
        }
        for node in &e.children {
            if let Node::Element(child) = node {
                let mut next = source.descend(child, vcx);
                if !std::ptr::eq(e, self.root) {
                    next.view_box = viewport::resolve(e, source, None, vcx).0;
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
        let t = self.targets.get(link(e)?)?;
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
        vcx: ValueCx<'_>,
    ) -> (Option<String>, Option<viewport::Overrides>) {
        let Some(&target) = link(e).and_then(|id| self.targets.get(id)) else {
            return (None, None);
        };
        let mut used = cx.descend(target.root, vcx);
        let (view, size) = viewport::resolve(target.root, used, Some((e, cx)), vcx);
        used.instance_view = Some(view);
        let href = self.specialize(e, target, used, view, ids, vcx);
        (href, size)
    }

    fn specialize(
        &mut self,
        e: &Element,
        target: Target<'a>,
        used: SerializeCx<'a>,
        view: Size,
        ids: &ClipIds,
        vcx: ValueCx<'_>,
    ) -> Option<String> {
        let source_view = viewport::resolve(target.root, target.source, None, vcx).0;
        let font = |f: crate::style::computed::FontCx<'_>| {
            [f.font_px, f.metric_px, f.line_px.unwrap_or(-1.)].map(f32::to_bits)
        };
        let font_changed = font(used.font) != font(target.source.font)
            || used.font.family != target.source.font.family;
        let new_viewport = (target.viewport || target.links)
            && (view != source_view || used.view_box != target.source.view_box || font_changed);
        if !self.dynamic && !new_viewport {
            return None;
        }
        if target.links && self.reaches(target.root, e) {
            return Some(String::new());
        }
        // Declarations on the target mask parent inputs.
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
            font: (used.font.family, font(used.font)),
            viewport: [used.view_box.0, used.view_box.1, view.0, view.1].map(f32::to_bits),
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
                    ..used
                },
            ));
            serial
        };
        Some(format!("#{}", ids.instance(serial)))
    }
}
