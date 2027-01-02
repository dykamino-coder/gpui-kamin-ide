//! SVG 2 section 5.5.2. A use can size a viewport without changing
//! the coordinates established by its viewBox.

use super::{Element, SerializeCx, ValueCx, view_box_ratio};
use crate::style::computed::LenCx;
use crate::style::values::value::Len;

pub(super) type Size = (f32, f32);

fn axis(e: &Element, cx: SerializeCx<'_>, name: &str, base: f32, vcx: ValueCx<'_>) -> Option<f32> {
    let style = e.style.used();
    let sizes = &e.style.cascaded().reset_box_layout;
    let value = if name == "width" {
        sizes.width
    } else {
        sizes.height
    };
    let length = value.or_else(|| Len::parse_mixed(e.attr(name)?, vcx))?;
    let font = cx.font;
    let lengths = LenCx {
        basis: Some(base),
        font: Some(font),
        viewport: Some(style.viewport_cx(vcx.viewport, vcx)),
    };
    lengths.px(length.fold_font_len(font, vcx), vcx)
}

#[derive(Default, Clone, Copy)]
pub(super) struct Overrides {
    pub width: Option<f32>,
    pub height: Option<f32>,
}

impl Overrides {
    pub fn replaces(self, name: &str) -> bool {
        match name {
            "width" => self.width.is_some(),
            "height" => self.height.is_some(),
            _ => false,
        }
    }
}

// usvg resolves a symbol percentage a second time against its instance
// viewport. Keep lengths that the native parser will resolve identically.
fn native(
    use_el: &Element,
    target: &Element,
    name: &str,
    base: f32,
    value: f32,
    vcx: ValueCx<'_>,
) -> bool {
    let Some(raw) = use_el.attr(name).or_else(|| target.attr(name)) else {
        return value == base;
    };
    let Ok(length) = raw.trim().parse::<svgtypes::Length>() else {
        return false;
    };
    use svgtypes::LengthUnit as Unit;
    match length.unit {
        Unit::Percent => {
            let k = length.number as f32 / 100.;
            let basis = if target.tag == "symbol" { value } else { base };
            k * basis == value
        }
        Unit::Em | Unit::Ex => {
            let source = if use_el.attr(name).is_some() {
                use_el
            } else {
                target
            };
            let px = |node: &Element| {
                let css = node.attr("style").and_then(|s| {
                    crate::style::css::lexical_decls(s)
                        .into_iter()
                        .rev()
                        .find(|d| d.name == "font-size")
                        .map(|d| d.value)
                });
                match Len::parse(css.as_deref().or_else(|| node.attr("font-size"))?, vcx)? {
                    Len::Px(v) => Some(v),
                    _ => None,
                }
            };
            let k = length.number as f32 * if length.unit == Unit::Ex { 0.5 } else { 1. };
            px(source)
                .or_else(|| px(use_el))
                .is_some_and(|font| font * k == value)
        }
        _ => matches!(Len::parse(raw,vcx),Some(Len::Px(px)) if px==value),
    }
}

pub(super) fn resolve(
    target: &Element,
    cx: SerializeCx<'_>,
    caller: Option<(&Element, SerializeCx<'_>)>,
    vcx: ValueCx<'_>,
) -> (Size, Option<Overrides>) {
    if !matches!(target.tag.as_str(), "svg" | "symbol") {
        return (cx.view_box, None);
    }
    let side = |name, base| {
        let value = caller
            .and_then(|(e, parent)| axis(e, parent, name, base, vcx))
            .or_else(|| axis(target, cx, name, base, vcx))
            .unwrap_or(base);
        let patch =
            caller.and_then(|(e, _)| (!native(e, target, name, base, value, vcx)).then_some(value));
        (value, patch)
    };
    let (w, width) = side("width", cx.view_box.0);
    let (h, height) = side("height", cx.view_box.1);
    (
        view_box_ratio(target).unwrap_or((w, h)),
        Some(Overrides { width, height }),
    )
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
        .is_some_and(|(x, y)| !matches!(x, Len::Px(_)) || !matches!(y, Len::Px(_)))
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
