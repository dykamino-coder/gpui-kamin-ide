//! Rename only target slices proven by the rasterizer's property parsers.

use std::collections::HashMap;

pub(super) fn independent(value: &str) -> bool {
    let lower = value.to_ascii_lowercase();
    !value.contains('\\')
        && !value.contains("/*")
        && !["context-fill", "context-stroke", "var(", "env(", "attr("]
            .iter()
            .any(|s| lower.contains(s))
}

fn targets<'a>(name: &str, value: &'a str) -> Option<Vec<&'a str>> {
    let mut targets = Vec::new();
    match name {
        // Match usvg's no-link value before parsing reference properties.
        _ if super::iri_attribute(name) && value == "none" => {}
        "href" => targets.push(svgtypes::IRI::from_str(value).ok()?.0),
        "fill" | "stroke" => {
            if let svgtypes::Paint::FuncIRI(target, _) = svgtypes::Paint::from_str(value).ok()? {
                targets.push(target);
            }
        }
        "filter" => {
            // usvg's filter consumer does not use FuncIRI's grammar.
            for function in svgtypes::FilterValueListParser::from(value) {
                if let svgtypes::FilterValue::Url(target) = function.ok()? {
                    targets.push(target);
                }
            }
        }
        _ if super::iri_attribute(name) => {
            targets.push(svgtypes::FuncIRI::from_str(value).ok()?.0);
        }
        _ => {}
    }
    Some(targets)
}

pub(super) fn property(name: &str, value: &str, ids: &HashMap<&str, usize>) -> Option<String> {
    replace(value, targets(name, value)?, ids)
}

pub(super) fn style(value: &str, ids: &HashMap<&str, usize>) -> Option<String> {
    let mut links = Vec::new();
    // Match usvg's declaration splitting, including importance and malformed CSS.
    // Keep all original bytes outside the target slices returned by svgtypes.
    for declaration in simplecss::DeclarationTokenizer::from(value) {
        links.extend(targets(declaration.name, declaration.value)?);
    }
    replace(value, links, ids)
}

fn replace(value: &str, targets: Vec<&str>, ids: &HashMap<&str, usize>) -> Option<String> {
    let mut out = String::new();
    let mut at = 0;
    for target in targets {
        // These parsers return borrowed slices, not decoded or trimmed copies.
        // Bounds checks also require each target to belong to this input.
        let start = (target.as_ptr() as usize).checked_sub(value.as_ptr() as usize)?;
        let end = start.checked_add(target.len())?;
        out.push_str(value.get(at..start)?);
        if value.get(start..end)? != target {
            return None;
        }
        out.push_str(&format!("_svg_{}", ids.get(target)?));
        at = end;
    }
    out.push_str(value.get(at..)?);
    Some(out)
}
