//! Export of the cascaded `color` into the serialized markup.

use super::escape_attr;
use crate::dom::Element;
/// CSS Color 4 §4.4: `currentColor` in the drawing is the computed `color` of
/// the element using it. Our cascade gives every SVG element its own value
/// from author rules, `style` attributes and the `color` presentation
/// attribute (`dom::presentational_hints::svg::presentation`) at their own
/// precedence; an element without one inherits it. The root's value inherited
/// from its HTML ancestors is put on the replaced element by layout
/// (`with_inherited_font` of the html crate). The rasterizer runs a cascade of
/// its own over the markup, so
/// the export contract is: the markup carries no `color` source of its own
/// (`is_color_source`), and the computed value goes out as a `style`
/// declaration on the root and on every element whose value differs from
/// what it inherits from its exported parent (`inherited`). Returns the
/// value the element passes on to its children and its declaration, if any.
pub(in crate::resources::svg_document) fn export_color(
    e: &Element,
    inherited: Option<crate::style::values::value::Color>,
) -> (Option<crate::style::values::value::Color>, Option<String>) {
    let color = e.style.used().inh.ui.color;
    let decl = match color {
        Some(c) if color != inherited => {
            let byte = |v: f32| (v.clamp(0.0, 1.0) * 255.0).round() as u8;
            Some(format!(
                "color:rgba({},{},{},{})",
                byte(c.r),
                byte(c.g),
                byte(c.b),
                c.a.clamp(0.0, 1.0)
            ))
        }
        _ => None,
    };
    (color.or(inherited), decl)
}

/// A markup source of `color` the cascade has already resolved: the
/// presentation attribute or a declaration of the `style` attribute.
pub(in crate::resources::svg_document) fn is_color_source(name: &str) -> bool {
    name.trim().eq_ignore_ascii_case("color")
}

/// The declarations of a `style` attribute that stay in the markup, without
/// those `drop` names and with the exported `color` declaration appended.
/// The attribute text is not copied: it is parsed by the declaration parser
/// of the cascade, which resolves escapes, comments and shorthands to
/// property names (`style::css::parse_decls`), and those declarations are
/// written again. So no spelling of `color` (`c\6f lor`, `/**/color`)
/// reaches the rasterizer, and neither do the `drop` names.
pub(in crate::resources::svg_document) fn style_value(
    style: &str,
    drop: impl Fn(&str) -> bool,
    color: Option<&str>,
) -> String {
    let mut kept: Vec<String> = crate::style::css::parse_decls(style)
        .iter()
        .filter(|d| !is_color_source(&d.name) && !drop(&d.name))
        .map(|d| {
            let important = if d.important { "!important" } else { "" };
            format!("{}:{}{important}", d.name, d.value)
        })
        .collect();
    kept.extend(color.map(str::to_owned));
    kept.join(";")
}

/// The exported `color` of an element without a `style` attribute.
pub(in crate::resources::svg_document) fn write_color_style(
    e: &Element,
    color: Option<&str>,
    out: &mut String,
) {
    if let Some(color) = color
        && !e.attrs.iter().any(|(k, _)| k == "style")
    {
        out.push_str(" style=\"");
        escape_attr(color, out);
        out.push('"');
    }
}
