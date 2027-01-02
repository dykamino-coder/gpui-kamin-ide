//! Presentation inheritance for a source tree, an instance or a detached resource.

use super::Element;
use crate::defaults::DEFAULT_REPLACED_SIZE_PX;
use crate::style::values::value::Color;
use crate::style::values::{color_space::StyleColor, svg_paint::SvgPaint};

/// Viewport, clip content model and color of this serialization traversal.
#[derive(Clone, Copy)]
pub(in crate::resources::svg_document) struct SerializeCx<'a> {
    pub(super) fill: Option<&'a SvgPaint>,
    pub(super) stroke: Option<&'a SvgPaint>,
    pub(super) new_id: Option<usize>,
    pub(super) instance_view: Option<super::viewport::Size>,
    pub(super) copy: bool,
    pub(super) boundary: bool,
    pub(in crate::resources::svg_document) view_box: (f32, f32),
    pub(in crate::resources::svg_document) in_clip: bool,
    /// `currentcolor` of the element written.
    pub(super) color: Color,
}

impl Default for SerializeCx<'_> {
    fn default() -> Self {
        Self {
            fill: None,
            stroke: None,
            new_id: None,
            instance_view: None,
            copy: false,
            boundary: false,
            view_box: DEFAULT_REPLACED_SIZE_PX,
            in_clip: false,
            color: Color::BLACK,
        }
    }
}
pub(super) fn deferred(paint: &SvgPaint) -> bool {
    match paint {
        SvgPaint::Server(server) => server.1.as_ref().is_some_and(deferred),
        SvgPaint::Color(StyleColor::Mix(_) | StyleColor::Relative(_)) => paint.depends_on_current(),
        _ => false,
    }
}

impl<'a> SerializeCx<'a> {
    pub(super) fn parent(source: &'a super::super::shared::Source) -> Self {
        let parent = &source.parent;
        Self {
            color: parent.color.unwrap_or(Color::BLACK),
            fill: parent.fill.as_ref().filter(|p| deferred(p)),
            stroke: parent.stroke.as_ref().filter(|p| deferred(p)),
            ..Self::default()
        }
    }

    pub(super) fn root(e: &'a Element) -> Self {
        let cx = Self::default().descend(e);
        // The enclosing HTML parent is absent from the rasterizer document.
        // A published color has already evaluated any function on this root.
        if let Some(color) = e.style.used().inh.ui.color {
            Self {
                color,
                boundary: true,
                ..cx
            }
        } else {
            cx
        }
    }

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
            instance_view: None,
            boundary: false,
            ..self
        }
    }
}
