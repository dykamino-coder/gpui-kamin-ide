//! SVG identity ignores local names only within a closed static scene.
//! The canonical document is both the cache key and the rasterizer input.

use std::{collections::HashMap, sync::Arc};
mod canonical;
mod links;
#[cfg(test)]
#[path = "identity_tests.rs"]
mod tests;

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub(super) struct Identity {
    local: bool,
    pub(super) markup: Arc<str>,
}

impl Identity {
    pub(super) fn new(markup: &str) -> Self {
        let normalized = closed_local_ids(markup);
        Self {
            local: normalized.is_some(),
            markup: normalized.as_deref().unwrap_or(markup).into(),
        }
    }
}

fn token(value: &str) -> bool {
    !value.is_empty()
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
}

fn closed_local_ids(markup: &str) -> Option<String> {
    // Large or complex documents keep their exact key without another parse.
    if markup.len() > 256 * 1024 || !markup.contains("id") {
        return None;
    }
    let xml = roxmltree::Document::parse_with_options(
        markup,
        roxmltree::ParsingOptions {
            nodes_limit: 10_000,
            ..Default::default()
        },
    )
    .ok()?;
    let mut ids = HashMap::new();
    for node in xml.descendants() {
        if node.is_pi() {
            return None;
        }
        if !node.is_element() {
            continue;
        }
        if node.tag_name().namespace() != Some("http://www.w3.org/2000/svg")
            || !static_element(node.tag_name().name())
        {
            return None;
        }
        if let Some(id) = node.attribute("id") {
            let index = ids.len();
            if !token(id) || ids.insert(id, index).is_some() {
                return None;
            }
        }
    }
    if ids.is_empty() {
        return None;
    }
    canonical::document(&xml, &ids)
}

fn iri_attribute(name: &str) -> bool {
    matches!(
        name,
        "fill"
            | "stroke"
            | "filter"
            | "clip-path"
            | "mask"
            | "marker"
            | "marker-start"
            | "marker-mid"
            | "marker-end"
            | "cursor"
            | "color-profile"
    )
}

fn static_element(name: &str) -> bool {
    matches!(
        name,
        "svg"
            | "g"
            | "defs"
            | "symbol"
            | "use"
            | "switch"
            | "title"
            | "desc"
            | "path"
            | "rect"
            | "circle"
            | "ellipse"
            | "line"
            | "polyline"
            | "polygon"
            | "text"
            | "tspan"
            | "textPath"
            | "clipPath"
            | "mask"
            | "pattern"
            | "marker"
            | "linearGradient"
            | "radialGradient"
            | "stop"
            | "filter"
            | "feBlend"
            | "feColorMatrix"
            | "feComponentTransfer"
            | "feComposite"
            | "feConvolveMatrix"
            | "feDiffuseLighting"
            | "feDisplacementMap"
            | "feDistantLight"
            | "feDropShadow"
            | "feFlood"
            | "feFuncA"
            | "feFuncB"
            | "feFuncG"
            | "feFuncR"
            | "feGaussianBlur"
            | "feImage"
            | "feMerge"
            | "feMergeNode"
            | "feMorphology"
            | "feOffset"
            | "fePointLight"
            | "feSpecularLighting"
            | "feSpotLight"
            | "feTile"
            | "feTurbulence"
    )
}
