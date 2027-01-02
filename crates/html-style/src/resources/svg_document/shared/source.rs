//! Presentation inputs at the original parent of a shared SVG subtree.

use super::references::paint;
use crate::dom::Element;
use crate::style::computed::Computed;
use crate::style::values::svg_paint::{SvgPaint, rgba};
use crate::style::values::value::Color;

pub(crate) struct Source {
    pub root: Element,
    pub ancestors: Vec<u64>,
    pub parent: Inherited,
}

#[derive(Clone, Default)]
pub(crate) struct Inherited {
    pub color: Option<Color>,
    pub fill: Option<SvgPaint>,
    pub stroke: Option<SvgPaint>,
    width: Option<String>,
}

impl Inherited {
    pub(crate) fn descend(&self, own: &Computed) -> Self {
        let group = &own.reset_svg_math;
        Self {
            color: crate::style::cascade::compute::inherited_color(own, self.color),
            fill: group.svg_fill.as_ref().or(self.fill.as_ref()).cloned(),
            stroke: group.svg_stroke.as_ref().or(self.stroke.as_ref()).cloned(),
            width: group
                .svg_stroke_width
                .as_ref()
                .or(self.width.as_ref())
                .cloned(),
        }
    }

    pub(super) fn references(&self, out: &mut Vec<String>) {
        for p in [&self.fill, &self.stroke].into_iter().flatten() {
            paint(p, out);
        }
    }

    /// Reset even the initial values, since the receiving drawing may
    /// supply different ones. A use instance bypasses this parent.
    pub(in crate::resources::svg_document) fn style(&self) -> String {
        let color = self.color.unwrap_or(Color::BLACK);
        let format = |p: &Option<SvgPaint>, initial: &str| {
            p.as_ref()
                .map_or_else(|| initial.to_owned(), |p| p.to_svg(color))
        };
        format!(
            "color:{};fill:{};stroke:{};stroke-width:{}",
            rgba(color),
            format(&self.fill, "black"),
            format(&self.stroke, "none"),
            self.width.as_deref().unwrap_or("1")
        )
    }
}

/// A change above the definition can change its inherited values even
/// when no attribute inside the imported subtree is touched.
pub(super) fn dependencies(
    nodes: &[crate::dom::Node],
    apart: &[Source],
    held: &mut std::collections::HashSet<u64>,
) {
    fn mark(e: &Element, held: &mut std::collections::HashSet<u64>) -> bool {
        let mut used = held.contains(&e.node_id);
        for node in &e.children {
            if let crate::dom::Node::Element(child) = node {
                used |= mark(child, held);
            }
        }
        if used {
            held.insert(e.node_id);
        }
        used
    }
    for node in nodes {
        if let crate::dom::Node::Element(e) = node {
            mark(e, held);
        }
    }
    for source in apart {
        if mark(&source.root, held) {
            held.extend(&source.ancestors);
        }
    }
}
