//! SVG 2 section 5.5.2. A use can size a viewport without changing
//! the coordinates established by its viewBox.

use super::{Element, ValueCx, view_box_ratio};
use crate::style::values::value::Len;

pub(super) type Size = (f32, f32);

fn axis(e: &Element, name: &str, base: f32, vcx: ValueCx<'_>) -> Option<f32> {
    let style = e.style.used();
    let sizes = &style.reset_box_layout;
    let value = if name == "width" {
        sizes.width
    } else {
        sizes.height
    };
    let length = value.or_else(|| Len::parse(e.attr(name)?, vcx))?;
    let font = match style.inh.font.font_size {
        Some(Len::Px(px)) => px,
        _ => crate::defaults::MEDIUM_FONT_SIZE_PX,
    };
    match length {
        Len::Px(v) => Some(v),
        Len::Pct(k) => Some(k * base),
        Len::Em(k) => Some(k * font),
        Len::Ex(k) => Some(k * font / 2.),
        _ => None,
    }
}

pub(super) fn size(
    e: &Element,
    parent: Size,
    caller: Option<&Element>,
    vcx: ValueCx<'_>,
) -> Option<Size> {
    if !matches!(e.tag.as_str(), "svg" | "symbol") {
        return None;
    }
    let side = |name, base| {
        caller
            .and_then(|u| axis(u, name, base, vcx))
            .or_else(|| axis(e, name, base, vcx))
            .unwrap_or(base)
    };
    Some((side("width", parent.0), side("height", parent.1)))
}

pub(super) fn content(
    e: &Element,
    parent: Size,
    caller: Option<&Element>,
    vcx: ValueCx<'_>,
) -> Size {
    size(e, parent, caller, vcx).map_or(parent, |s| view_box_ratio(e).unwrap_or(s))
}

/// Only inputs baked into markup require a distinct definition. Native
/// geometry lengths are still resolved by the rasterizer for each use.
pub(super) fn depends_on_viewport(e: &Element) -> bool {
    let style = e.style.used();
    let t = &style.reset_transforms;
    t.translate.is_some()
        || t.transform.is_some()
        || t.transform_origin.is_some()
        || e.attr("transform-origin").is_some()
        || e.attr("clip-path").is_some()
        || e.attr("style").is_some_and(|s| s.contains("clip-path"))
}
