//! Resolve the CSS viewport before creating the SVG raster.

use crate::dom::Element;
use crate::hooks::{Hooks, IntoHooked};
use crate::layout::cx::FrameDoc;
use crate::layout::options::RenderOpts;
use gpui::{
    AnyElement, App, AvailableSpace, Bounds, LayoutId, Pixels, Style, Window, point, px, relative,
    size,
};

pub(super) fn element(input: super::SvgContent<'_>, opts: &RenderOpts) -> AnyElement {
    UsedSvg {
        element: input.element.clone(),
        root_paint: input.root_paint,
        frame: opts.cx.frame().keep(),
        foreign: super::foreign::contains(input.element).then(|| Box::new(opts.clone())),
    }
    .hooked()
}

struct UsedSvg {
    element: Element,
    root_paint: super::RootPaint,
    frame: FrameDoc,
    foreign: Option<Box<RenderOpts>>,
}

impl Hooks for UsedSvg {
    type Layout = LayoutId;
    type Prepaint = Option<AnyElement>;

    fn request_layout(&mut self, window: &mut Window, cx: &mut App) -> (LayoutId, LayoutId) {
        // The outer measured box owns all sizing. This viewport fills its content.
        let style = Style {
            size: size(relative(1.).into(), relative(1.).into()),
            flex_shrink: 0.,
            ..Style::default()
        };
        let id = window.request_layout(style, [], cx);
        (id, id)
    }

    fn prepaint(
        &mut self,
        _: Bounds<Pixels>,
        id: &mut LayoutId,
        window: &mut Window,
        cx: &mut App,
    ) -> Self::Prepaint {
        // Pass the unrounded used size to viewBox serialization and rasterization.
        let dimensions = window.layout_size_unrounded(*id);
        let origin = window.layout_origin_unrounded(*id);
        let viewport = (dimensions.width.into(), dimensions.height.into());
        let input = super::SvgContent {
            element: &self.element,
            root_paint: self.root_paint,
        };
        let mut image = match &self.foreign {
            Some(opts) => super::foreign::element(input, opts, viewport),
            None => super::element_sized(input, self.frame.frame(), viewport),
        }?;
        let root = image.request_layout(window, cx);
        window.compute_layout(
            root,
            size(
                AvailableSpace::Definite(dimensions.width),
                AvailableSpace::Definite(dimensions.height),
            ),
            cx,
        );
        window.set_layout_root_origin(root, origin);
        image.prepaint_at(point(px(0.0), px(0.0)), window, cx);
        Some(image)
    }

    fn paint(
        &mut self,
        _: Bounds<Pixels>,
        _: &mut LayoutId,
        image: &mut Self::Prepaint,
        window: &mut Window,
        cx: &mut App,
    ) {
        if let Some(image) = image {
            image.paint(window, cx);
        }
    }
}

#[cfg(test)]
mod tests;
