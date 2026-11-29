//! Презентационные атрибуты SVG, чьи CSS-соответствия участвуют в нашем каскаде.

use super::hint;
use crate::style::css::{DeclBlock, Rule, Selector};
use crate::values::ValueCx;
use markup5ever_rcdom::{Handle, NodeData};

/// The experimental mapping uses an SVG number as a CSS pixel length.
pub(super) fn path_length(tag: &str, attrs: &[(String, String)]) -> Option<Rule> {
    if !matches!(
        tag,
        "path" | "rect" | "circle" | "ellipse" | "line" | "polyline" | "polygon"
    ) {
        return None;
    }
    let raw = &attrs.iter().find(|(name, _)| name == "pathLength")?.1;
    let number = raw.trim().parse::<f32>().ok()?;
    if !number.is_finite() || number < 0.0 {
        return None;
    }
    hint(&format!("path-length: {number}px"))
}

/// SVG 2 §6.6: presentation attributes of SVG elements are specificity-0
/// author declarations (css-cascade-5 §6.4), so author style sheets and
/// `style` attributes win over them. `color` is mapped on every SVG element:
/// its computed value is what `currentColor` in the drawing resolves to (CSS
/// Color 4 §4.4), and the serializer exports that value
/// (`resources::svg_document::serialize::export_color`). Built directly as a
/// declaration: an attribute value cannot inject other properties.
pub(in crate::dom) fn presentation(
    handle: &Handle,
    attrs: &[(String, String)],
    vcx: ValueCx<'_>,
) -> Option<Rule> {
    if !matches!(&handle.data, NodeData::Element { name, .. }
        if &*name.ns == "http://www.w3.org/2000/svg")
    {
        return None;
    }
    let (_, value) = attrs.iter().find(|(k, _)| k == "color")?;
    let value = value.trim();
    let valid = ["currentcolor", "inherit"]
        .iter()
        .any(|k| value.eq_ignore_ascii_case(k))
        || crate::style::values::value::Color::parse(value, vcx).is_some();
    if !valid {
        return None;
    }
    let mut decls = DeclBlock::new();
    decls.set("color", value);
    Some(Rule {
        sel: Selector::parse("*")?,
        decls,
        order: 0,
        origin: crate::style::css::Origin::PresHint,
        layer: Vec::new(),
        link: crate::style::css::LinkMatch::Any,
    })
}

/// SVG 2 §6.6 presentation attributes of `<foreignObject>` that style its
/// HTML formatting context (the box and the inherited text properties of its
/// content). Like HTML hints they form specificity-0 author rules ahead of
/// every author sheet. Other SVG elements are painted by the SVG rasterizer,
/// which reads its own attributes.
pub(super) fn foreign_object(tag: &str, attrs: &[(String, String)]) -> Option<Rule> {
    const MAPPED: [&str; 17] = [
        "direction",
        "display",
        "font-family",
        "font-size",
        "font-size-adjust",
        "font-stretch",
        "font-style",
        "font-variant",
        "font-weight",
        "letter-spacing",
        "overflow",
        "text-decoration",
        "text-overflow",
        "unicode-bidi",
        "visibility",
        "white-space",
        "word-spacing",
    ];
    if !tag.eq_ignore_ascii_case("foreignObject") {
        return None;
    }
    let css: Vec<String> = attrs
        .iter()
        .filter(|(k, v)| MAPPED.contains(&k.as_str()) && !v.contains([';', '{', '}']))
        .map(|(k, v)| format!("{k}: {v}"))
        .collect();
    if css.is_empty() {
        return None;
    }
    hint(&css.join("; "))
}
