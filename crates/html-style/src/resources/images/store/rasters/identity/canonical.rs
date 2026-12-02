//! Serialize a closed resource graph without changing its paint inputs.

use std::collections::HashMap;

pub(super) fn document(
    xml: &roxmltree::Document<'_>,
    ids: &HashMap<&str, usize>,
) -> Option<String> {
    let mut out = String::new();
    let mut open = Vec::new();
    for node in xml.root_element().descendants() {
        while open.last().is_some_and(|n| Some(*n) != node.parent()) {
            close(open.pop()?, &mut out);
        }
        if node.is_element() {
            out.push('<');
            out.push_str(node.tag_name().name());
            if open.is_empty() {
                out.push_str(" xmlns=\"http://www.w3.org/2000/svg\" xmlns:xlink=\"http://www.w3.org/1999/xlink\"");
            }
            for attr in node.attributes() {
                let name = attr.name();
                let namespace = attr.namespace();
                if (namespace.is_some()
                    && !(namespace == Some("http://www.w3.org/1999/xlink") && name == "href"))
                    || name.starts_with("on")
                    || !super::links::independent(attr.value())
                {
                    return None;
                }
                let value = match name {
                    "id" => format!("_svg_{}", ids.get(attr.value())?),
                    "href" => format!("#_svg_{}", ids.get(attr.value().strip_prefix('#')?)?),
                    "style" => super::links::rewrite(attr.value(), ids)?,
                    _ if super::iri_attribute(name) => super::links::rewrite(attr.value(), ids)?,
                    _ => attr.value().to_owned(),
                };
                out.push(' ');
                if namespace.is_some() {
                    out.push_str("xlink:");
                }
                out.push_str(name);
                out.push_str("=\"");
                escape(&value, &mut out, true);
                out.push('"');
            }
            out.push('>');
            open.push(node);
        } else if node.is_text() {
            escape(node.text()?, &mut out, false);
        }
    }
    while let Some(node) = open.pop() {
        close(node, &mut out);
    }
    Some(out)
}

fn close(node: roxmltree::Node<'_, '_>, out: &mut String) {
    out.push_str("</");
    out.push_str(node.tag_name().name());
    out.push('>');
}

fn escape(value: &str, out: &mut String, attribute: bool) {
    for c in value.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' if attribute => out.push_str("&quot;"),
            '\t' if attribute => out.push_str("&#9;"),
            '\n' if attribute => out.push_str("&#10;"),
            '\r' => out.push_str("&#13;"),
            _ => out.push(c),
        }
    }
}
