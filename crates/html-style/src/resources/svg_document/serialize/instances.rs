//! Specialize use targets when SVG 1.1 cannot express an inherited color function.

use super::{Element, Node, SerializeCx, ValueCx, write_with};
use crate::resources::svg_document::ClipIds;
use crate::style::values::{color_space::StyleColor, svg_paint::SvgPaint};
use std::{
    cell::{Cell, RefCell},
    collections::HashMap,
};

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

#[derive(Default)]
pub(super) struct Instances<'a> {
    targets: HashMap<&'a str, &'a Element>,
    dynamic: bool,
    copies: RefCell<HashMap<InstanceKey, String>>,
    remaining: Cell<usize>,
}

impl<'a> Instances<'a> {
    pub(super) fn new(root: &'a Element) -> Self {
        let mut this = Self::default();
        this.index(root);
        this.remaining.set(100_000);
        this
    }

    fn index(&mut self, e: &'a Element) {
        if let Some(id) = e.attr("id") {
            self.targets.entry(id).or_insert(e);
        }
        let group = &e.style.cascaded().reset_svg_math;
        self.dynamic |= [&group.svg_fill, &group.svg_stroke]
            .into_iter()
            .flatten()
            .any(deferred);
        for node in &e.children {
            if let Node::Element(child) = node {
                self.index(child);
            }
        }
    }
}

impl<'a> SerializeCx<'a> {
    pub(super) fn descend(self, style: &'a crate::style::computed::Computed) -> Self {
        let group = &style.reset_svg_math;
        Self {
            color: style.inh.ui.color.unwrap_or(self.color),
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

    /// Keep the native use viewport and transform. Only the referenced definition
    /// changes, with its paint evaluated in the shadow tree of this instance.
    pub(super) fn instance(
        self,
        e: &Element,
        out: &mut String,
        ids: &ClipIds,
        vcx: ValueCx<'_>,
    ) -> Option<String> {
        let doc = self.instances?;
        if !doc.dynamic || e.tag != "use" || self.depth >= 32 || doc.remaining.get() == 0 {
            return None;
        }
        let link = e.attr("href").or_else(|| e.attr("xlink:href"))?;
        let target = doc.targets.get(link.trim().strip_prefix('#')?)?;
        let c = self.color;
        let key = InstanceKey {
            target: std::ptr::from_ref(*target),
            color: [c.r, c.g, c.b, c.a].map(f32::to_bits),
            fill: self.fill.map(std::ptr::from_ref),
            stroke: self.stroke.map(std::ptr::from_ref),
        };
        if let Some(id) = doc.copies.borrow().get(&key) {
            return Some(format!("#{id}"));
        }
        let serial = doc.copies.borrow().len() + 1;
        let id = format!("{}-use-{serial}", ids.id(0));
        // Publish the id before walking references so cycles remain cycles.
        doc.copies.borrow_mut().insert(key, id.clone());
        let cx = SerializeCx {
            depth: self.depth + 1,
            new_id: Some(&id),
            ..self
        };
        out.push_str("<defs>");
        write_with(target, out, ids, cx, vcx);
        out.push_str("</defs>");
        Some(format!("#{id}"))
    }

    pub(super) fn admit(self) -> bool {
        if self.depth > 0
            && let Some(doc) = self.instances
        {
            let Some(left) = doc.remaining.get().checked_sub(1) else {
                return false;
            };
            doc.remaining.set(left);
        }
        true
    }
}
