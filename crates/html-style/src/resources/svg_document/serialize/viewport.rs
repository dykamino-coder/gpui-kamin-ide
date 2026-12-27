//! SVG 2 section 5.5.2. A use can size a viewport without changing
//! the coordinates established by its viewBox.

use super::{Element, ValueCx, view_box_ratio};
use crate::style::computed::LenCx;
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
    let length = value.or_else(|| Len::parse_mixed(e.attr(name)?, vcx))?;
    let font = style.font_cx(vcx);
    let lengths = LenCx {
        basis: Some(base),
        font: Some(font),
        viewport: Some(style.viewport_cx(vcx.viewport, vcx)),
    };
    lengths.px(length.fold_font_len(font, vcx), vcx)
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
    if e.attr("clip-path").is_some_and(|v| v.contains("view-box")) {
        return true;
    }
    if matches!(t.transform_box, Some(1 | 2)) {
        return false;
    }
    t.translate
        .is_some_and(|(x, y)| matches!(x, Len::Pct(_)) || matches!(y, Len::Pct(_)))
        || t.transform
            .as_ref()
            .is_some_and(|m| m.tr.iter().any(|row| row[1] != 0. || row[2] != 0.))
        || t.transform_origin.is_some_and(|(x, y)| {
            let (px, py) = t.transform_origin_px;
            (px.is_none() && x != 0.) || (py.is_none() && y != 0.)
        })
        || e.attr("transform-origin").is_some()
}

#[cfg(test)]
#[path = "grammar_tests.rs"]
mod tests;
