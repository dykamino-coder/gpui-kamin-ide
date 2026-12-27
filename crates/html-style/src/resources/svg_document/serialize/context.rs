//! Presentation inheritance for a source tree, an instance or a detached resource.

use super::{Element, ValueCx};
use crate::defaults::DEFAULT_REPLACED_SIZE_PX;
use crate::style::computed::{FontCx, LenCx};
use crate::style::values::value::Color;
use crate::style::values::value::Len;
use crate::style::values::{color_space::StyleColor, svg_paint::SvgPaint};

/// Viewport, clip content model and color of this serialization traversal.
#[derive(Clone, Copy)]
pub(in crate::resources::svg_document) struct SerializeCx<'a> {
    pub(super) font: FontCx<'a>,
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
            font: FontCx::FALLBACK,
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
    pub(super) fn root(e: &'a Element, vcx: ValueCx<'_>) -> Self {
        let mut cx = Self::default().descend(e, vcx);
        if let Some(Len::Px(px)) = e.style.used().inh.font.font_size {
            cx.font.font_px = px;
            cx.font.metric_px = e.style.used().used_font(px, vcx).size_px;
        }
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

    fn child_font(self, e: &'a Element, vcx: ValueCx<'_>) -> FontCx<'a> {
        let own = e.style.cascaded();
        let f = &own.inh.font;
        let size = f
            .font_size
            .or_else(|| Len::parse_mixed(e.attr("font-size")?, vcx));
        if size.is_none() && f.font_family.is_none() && f.line_height.is_none() {
            return self.font;
        }
        let mut font = self.font;
        if let Some(size) = size {
            let lengths = LenCx {
                basis: Some(font.font_px),
                font: Some(font),
                viewport: Some(own.viewport_cx(vcx.viewport, vcx)),
            };
            if let Some(px) = lengths.px(size.fold_font_len(font, vcx), vcx) {
                font.font_px = px;
            }
        }
        font.family = f.font_family.as_deref().unwrap_or(font.family);
        font.metric_px = own.used_font(font.font_px, vcx).size_px;
        font.units = None;
        if let Some(line) = f.line_height {
            font.line_px = line.to_px(Some(font.font_px), font, vcx);
        }
        font
    }

    // Resolve all inherited presentation inputs against this traversal's
    // parent, even when the source tree already has materialized styles.
    pub(super) fn descend(self, e: &'a Element, vcx: ValueCx<'_>) -> Self {
        let own = e.style.cascaded();
        let group = &own.reset_svg_math;
        Self {
            font: self.child_font(e, vcx),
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
