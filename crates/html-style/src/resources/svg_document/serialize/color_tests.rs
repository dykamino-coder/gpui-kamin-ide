//! Tests: `currentColor` of an inline SVG is the cascaded `color` of each
//! element, exported once where it changes (parse -> cascade -> serialize).

use crate::dom::{Element, Node, parse};
use crate::values::DocumentValues;

const GREEN: &str = "color:rgba(0,128,0,1)";
const RED: &str = "color:rgba(255,0,0,1)";
const BLUE: &str = "color:rgba(0,0,255,1)";

fn find(nodes: &[Node], tag: &str) -> Option<Element> {
    nodes.iter().find_map(|node| match node {
        Node::Element(e) if e.tag == tag => Some(e.clone()),
        Node::Element(e) => find(&e.children, tag),
        Node::Text(_) => None,
    })
}

/// The markup the rasterizer gets for the first `<svg>` of `html` under `css`.
fn exported(html: &str, css: &str) -> String {
    let doc = DocumentValues::detached(Default::default());
    let page = format!("<style>{css}</style>{html}");
    let root = find(&parse(&page, ""), "svg").expect("svg");
    super::serialize_viewport(&root, (20.0, 20.0), 20.0, 20.0, 0.0, 0.0, doc.values())
}

/// The tag of each element and its exported color declaration.
fn colors(out: &str) -> Vec<(String, Option<&'static str>)> {
    out.split('<')
        .filter(|t| !t.is_empty() && !t.starts_with('/'))
        .map(|t| {
            let tag: String = t
                .chars()
                .take_while(|c| c.is_ascii_alphanumeric())
                .collect();
            let decl = [GREEN, RED, BLUE].into_iter().find(|d| t.contains(d));
            (tag, decl)
        })
        .collect()
}

fn pairs(list: &[(&str, Option<&'static str>)]) -> Vec<(String, Option<&'static str>)> {
    list.iter().map(|(t, d)| (t.to_string(), *d)).collect()
}

#[test]
fn author_rule_wins_over_the_color_presentation_attribute() {
    let out = exported(
        r#"<svg color="red"><rect fill="currentColor"/></svg>"#,
        "svg { color: green }",
    );
    assert_eq!(
        colors(&out),
        pairs(&[("svg", Some(GREEN)), ("rect", None)]),
        "{out}"
    );
    assert!(!out.contains(r#"color="red""#), "{out}");
}

#[test]
fn presentation_attribute_wins_over_inheritance() {
    let out = exported(
        r#"<div style="color: green"><svg color="red"><rect fill="currentColor"/></svg></div>"#,
        "",
    );
    assert_eq!(
        colors(&out),
        pairs(&[("svg", Some(RED)), ("rect", None)]),
        "{out}"
    );
}

#[test]
fn nested_groups_export_only_where_the_color_changes() {
    let out = exported(
        r#"<svg color="red"><g color="blue"><rect fill="currentColor"/></g><circle/><g><path/></g></svg>"#,
        "g { color: green }",
    );
    assert_eq!(
        colors(&out),
        pairs(&[
            ("svg", Some(RED)),
            ("g", Some(GREEN)),
            ("rect", None),
            ("circle", None),
            ("g", Some(GREEN)),
            ("path", None),
        ]),
        "{out}"
    );
}

#[test]
fn child_presentation_attribute_overrides_the_inherited_color() {
    let out = exported(
        r#"<svg color="red"><rect color="blue" fill="currentColor"/><rect/></svg>"#,
        "",
    );
    assert_eq!(
        colors(&out),
        pairs(&[("svg", Some(RED)), ("rect", Some(BLUE)), ("rect", None)]),
        "{out}"
    );
}

#[test]
fn important_rule_wins_over_the_style_attribute_and_replaces_it() {
    let out = exported(
        r#"<svg style="color: red; opacity: 0.5"><rect fill="currentColor"/></svg>"#,
        "svg { color: green !important }",
    );
    assert_eq!(
        colors(&out),
        pairs(&[("svg", Some(GREEN)), ("rect", None)]),
        "{out}"
    );
    assert!(out.contains("opacity: 0.5"), "{out}");
    assert_eq!(out.matches("style=").count(), 1, "{out}");
}

#[test]
fn style_attribute_wins_over_an_ordinary_rule() {
    let out = exported(
        r#"<svg><g style="color: red"><rect fill="currentColor"/></g></svg>"#,
        "g { color: green }",
    );
    assert_eq!(
        colors(&out),
        pairs(&[("svg", None), ("g", Some(RED)), ("rect", None)]),
        "{out}"
    );
}
