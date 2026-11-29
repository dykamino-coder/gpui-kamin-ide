//! CSS-выбор raster frame для заливки бокса и подложки его текста.

mod fill;
#[test_pub]
pub(crate) use fill::bounds as fill_bounds;

use crate::text::raster::{Background, ReplicatedBackground};
use gpui::{ChildPaintContext, Fill, TransformationMatrix, Window, px};
use std::rc::Rc;

#[cfg_attr(
    all(test, not(feature = "engine-test-support")),
    expect(dead_code, reason = "only the facade tests use it")
)]
#[cfg(any(test, feature = "engine-test-support"))]
#[test_pub]
pub(super) fn with_background<R>(
    context: &ChildPaintContext<'_>,
    window: &mut Window,
    paint: impl FnOnce(&mut Window) -> R,
) -> R {
    match background(context, window) {
        Some(background) => window.with_raster_context(Some(background), paint),
        None => paint(window),
    }
}

pub(super) fn background(
    context: &ChildPaintContext<'_>,
    window: &Window,
) -> Option<Rc<Background>> {
    let style = context.style;
    let bounds = context.bounds;
    let opaque = style
        .background
        .as_ref()
        .and_then(Fill::color)
        .is_some_and(|fill| fill.as_solid().is_some_and(|color| color.a == 1.0));
    let replicated = context
        .metadata
        .is_some_and(|tag| tag.is::<ReplicatedBackground>());
    let eligible = style.snap_to_device_pixels
        && !replicated
        && opaque
        && window.element_opacity() == 1.0
        && style.corner_radii == Default::default()
        && bounds.size.width > px(0.0)
        && bounds.size.height > px(0.0);
    if !eligible {
        return None;
    }
    let exact = context.exact_bounds.map_or(bounds, |(_, exact)| exact);
    let fill_bounds = if window.current_transformation() == TransformationMatrix::unit() {
        fill::bounds_with_exact(style, bounds, context.exact_bounds, window)
    } else {
        bounds
    };
    Some(Rc::new(Background {
        bounds: exact,
        offset: exact.origin - fill_bounds.origin,
        transform: window.current_transformation(),
        parent: window.raster_context(),
    }))
}
