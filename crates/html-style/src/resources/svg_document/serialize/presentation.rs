//! Export of the cascaded SVG presentation properties into the serialized
//! markup (`dom::SVG_PRESENTED`).

use super::escape_attr;
use crate::dom::Element;

/// The rasterizer runs a cascade of its own over the markup, so the export
/// contract of every property in `dom::SVG_PRESENTED` (`color`, `fill`,
/// `stroke`, ...) is: the markup carries no source of it of its own
/// (`is_presented`), and the computed value goes out as a `style`
/// declaration on every element the cascade gave a value of its own. Our
/// cascade has already put each source at its precedence: author rules,
/// `style` attributes and the presentation attributes
/// (`dom::presentational_hints::svg::presentation`); the root's `color`
/// inherited from its HTML ancestors is put on the replaced element by
/// layout (`with_inherited_font` of the html crate). A value equal to the
/// parent's is exported too: an element referenced by `<use>` inherits in the
/// `<use>` shadow tree (SVG 2 §5.6.3), not from its parent in the source, and
/// only a declaration of its own keeps its value there. Elements without one
/// inherit in the rasterizer's tree as in ours. A `style` declaration wins
/// over the rules of an SVG `<style>` the rasterizer reads again.
pub(in crate::resources::svg_document) fn export_presented(
    e: &Element,
    cx: super::SerializeCx,
) -> Option<String> {
    let decls: Vec<String> = crate::dom::SVG_PRESENTED
        .iter()
        .filter_map(|p| {
            let value = (p.computed)(e, cx.color).or_else(|| {
                if p.name == "color" && cx.boundary {
                    return Some(crate::style::values::svg_paint::rgba(cx.color));
                }
                // Native inheritance already carries the resolved paint until
                // a color declaration changes its used value.
                let own = e.style.cascaded();
                if !own.declares_color() {
                    return None;
                }
                let paint = match p.name {
                    "fill" => cx.fill?,
                    "stroke" => cx.stroke?,
                    _ => return None,
                };
                Some(paint.to_svg(cx.color))
            })?;
            let value = if p.name == "stroke-width" {
                non_scaling_width(e, value)
            } else {
                value
            };
            Some(format!("{}:{value}", p.name))
        })
        .collect();
    (!decls.is_empty()).then(|| decls.join(";"))
}

/// `vector-effect: non-scaling-stroke` from the cascade (SVG 2
/// §vector-effect): the width is in screen units. The property itself does
/// not reach the markup, so the shape's own scale is taken off the width
/// here: the uniform factor sqrt(|det|) of the style matrix (the ancestors'
/// scale is not counted).
fn non_scaling_width(e: &Element, width: String) -> String {
    let style = e.style.used();
    let k = match (
        style.reset_svg_math.svg_non_scaling,
        style.reset_transforms.transform,
    ) {
        (Some(true), Some(t)) if !e.attrs.iter().any(|(k, _)| k == "vector-effect") => {
            (t.lin[0][0] * t.lin[1][1] - t.lin[0][1] * t.lin[1][0])
                .abs()
                .sqrt()
        }
        _ => 1.0,
    };
    match width.trim().trim_end_matches("px").parse::<f32>() {
        Ok(v) if k > 1e-6 && (k - 1.0).abs() > 1e-6 => format!("{}", v / k),
        _ => width,
    }
}

/// A markup source of a presented property the cascade has already
/// resolved: its presentation attribute or a declaration of the `style`
/// attribute.
pub(in crate::resources::svg_document) fn is_presented(name: &str) -> bool {
    let name = name.trim();
    crate::dom::SVG_PRESENTED
        .iter()
        .any(|p| name.eq_ignore_ascii_case(p.name))
}

/// The declarations of a `style` attribute that stay in the markup, without
/// those `drop` names and with the exported declarations appended.
/// The attribute text is not copied: it goes through the syntax stage of the
/// cascade's declaration parser (`style::css::lexical_decls`), which resolves
/// escapes and comments to property names, and those declarations are
/// written again. So no spelling of a presented property (`c\6f lor`,
/// `/**/fill`) reaches the rasterizer, and neither do the `drop` names.
/// Shorthands stay as written: their expansion needs the document
/// (`font: var(--f)`), and a failed expansion must not drop the declaration.
pub(in crate::resources::svg_document) fn style_value(
    style: &str,
    drop: impl Fn(&str) -> bool,
    exported: Option<&str>,
) -> String {
    let mut kept: Vec<String> = crate::style::css::lexical_decls(style)
        .iter()
        .filter(|d| !is_presented(&d.name) && !drop(&d.name))
        .map(|d| {
            let important = if d.important { "!important" } else { "" };
            let value = super::super::shared::references::exported(&d.name, &d.value);
            format!("{}:{value}{important}", d.name)
        })
        .collect();
    kept.extend(exported.map(str::to_owned));
    kept.join(";")
}

/// The exported declarations of an element without a `style` attribute.
pub(in crate::resources::svg_document) fn write_presented_style(
    e: &Element,
    exported: Option<&str>,
    out: &mut String,
) {
    if let Some(exported) = exported
        && !e.attrs.iter().any(|(k, _)| k == "style")
    {
        out.push_str(" style=\"");
        escape_attr(exported, out);
        out.push('"');
    }
}
