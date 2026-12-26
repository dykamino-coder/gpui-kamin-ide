//! Презентационные атрибуты SVG, чьи CSS-соответствия участвуют в нашем каскаде.

use super::hint;
use crate::dom::Element;
use crate::style::css::{Rule, Selector, parse_decls};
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

/// An SVG presentation attribute whose property the cascade computes, and
/// that computed value of an element in the attribute's syntax.
pub(crate) struct Presented {
    pub(crate) name: &'static str,
    pub(crate) computed: fn(&Element) -> Option<String>,
}

/// The SVG 2 §6.6 presentation attributes mapped into the cascade, one row
/// per attribute and its property of the same name (Blink
/// `CssPropertyIdForSVGAttributeName`). Both ends of the inline SVG path read
/// this one table: the cascade maps each attribute here as a hint
/// ([`presentation`]), and the serializer drops the attribute and its
/// `style` declarations from the markup and exports the computed value
/// instead (`resources::svg_document::serialize::presentation`). An
/// attribute of a property the cascade does not compute yet reaches the
/// rasterizer as written and joins this table with its computed value.
pub(crate) const PRESENTED: [Presented; 4] = [
    Presented {
        name: "color",
        computed: |e| {
            let c = e.style.used().inh.ui.color?;
            let byte = |v: f32| (v.clamp(0.0, 1.0) * 255.0).round() as u8;
            Some(format!(
                "rgba({},{},{},{})",
                byte(c.r),
                byte(c.g),
                byte(c.b),
                c.a.clamp(0.0, 1.0)
            ))
        },
    },
    Presented {
        name: "fill",
        computed: |e| e.style.used().reset_svg_math.svg_fill.clone(),
    },
    Presented {
        name: "stroke",
        computed: |e| e.style.used().reset_svg_math.svg_stroke.clone(),
    },
    Presented {
        name: "stroke-width",
        computed: |e| e.style.used().reset_svg_math.svg_stroke_width.clone(),
    },
];

/// SVG 2 §6.6: presentation attributes of SVG elements are specificity-0
/// author declarations (css-cascade-5 §6.4), so author style sheets and
/// `style` attributes win over them. Each attribute of [`PRESENTED`] on an
/// SVG element is mapped (`currentColor` in the drawing is the computed
/// `color`, CSS Color 4 §4.4). The value goes through the declaration parser
/// of every declaration of its property, so CSS-wide keywords, `var()` and
/// values that depend on `currentColor` are accepted as they are in a style
/// sheet. An attribute holds a value, not a block: a result other than one
/// normal declaration of its property is not that property's value and maps
/// to nothing.
pub(in crate::dom) fn presentation(handle: &Handle, attrs: &[(String, String)]) -> Option<Rule> {
    if !matches!(&handle.data, NodeData::Element { name, .. }
        if &*name.ns == "http://www.w3.org/2000/svg")
    {
        return None;
    }
    let mut valid: Vec<String> = Vec::new();
    for p in &PRESENTED {
        let Some((_, value)) = attrs.iter().find(|(k, _)| k == p.name) else {
            continue;
        };
        let decls = parse_decls(&format!("{}:{value}", p.name));
        if let [decl] = decls.0.as_slice()
            && decl.name == p.name
            && !decl.important
        {
            valid.push(format!("{}:{}", decl.name, decl.value));
        }
    }
    if valid.is_empty() {
        return None;
    }
    Some(Rule {
        sel: Selector::parse("*")?,
        decls: parse_decls(&valid.join(";")),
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

/// SVG 2 §8.12. Outer viewport geometry participates in the cascade.
/// A nested viewport is resolved by the serializer in SVG user units.
pub(super) fn viewport(
    tag: &str,
    attrs: &[(String, String)],
    path: &[crate::style::select::Ancestor],
) -> Option<Rule> {
    if tag != "svg"
        || path
            .iter()
            .rev()
            .take_while(|a| !a.tag.eq_ignore_ascii_case("foreignObject"))
            .any(|a| a.tag == "svg")
    {
        return None;
    }
    let mut css = String::new();
    for (name, raw) in attrs {
        if !matches!(name.as_str(), "width" | "height") {
            continue;
        }
        let value = raw.trim();
        let unit = if value.parse::<f32>().is_ok() {
            "px"
        } else {
            ""
        };
        let decls = parse_decls(&format!("{name}:{value}{unit}"));
        if let [decl] = decls.0.as_slice()
            && decl.name == *name
            && !decl.important
        {
            css.push_str(&format!("{name}:{};", decl.value));
        }
    }
    (!css.is_empty()).then(|| hint(&css)).flatten()
}
