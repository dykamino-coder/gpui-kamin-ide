//! Tests: `currentColor` of an inline SVG is the cascaded `color` of each
//! element, exported on every element the cascade gave a value of its own
//! (parse -> cascade -> serialize).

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
fn nested_groups_export_every_own_value() {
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
    assert!(out.contains("opacity:0.5"), "{out}");
    let root = &out[..out.find('>').expect("root")];
    assert_eq!(root.matches("style=").count(), 1, "{out}");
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

#[test]
fn presentation_attribute_takes_every_value_of_the_property() {
    // CSS-wide keyword: the initial color, not the inherited green.
    let out = exported(
        r#"<svg style="color: green"><g color="initial"><rect fill="currentColor"/></g></svg>"#,
        "",
    );
    let g = colors(&out).into_iter().nth(1).expect("g");
    assert_eq!(g.0, "g", "{out}");
    assert!(out.contains("<g style=\"color:"), "initial: {out}");
    assert_ne!(g.1, Some(GREEN), "initial: {out}");
    // A substituted value.
    let out = exported(
        r#"<svg style="color: green; --c: red"><g color="var(--c)"><rect/></g></svg>"#,
        "",
    );
    assert_eq!(
        colors(&out)[1],
        ("g".to_string(), Some(RED)),
        "var(): {out}"
    );
    // Any value: the attribute computes exactly as the same `style`
    // declaration does, through one value parser.
    for value in [
        "inherit",
        "unset",
        "revert",
        "currentcolor",
        "hsl(120 100% 25%)",
        "color-mix(in srgb, red 50%, blue)",
        "color-mix(in srgb, currentColor 50%, blue)",
        "light-dark(red, blue)",
    ] {
        let page = |g: String| {
            exported(
                &format!(r#"<svg style="color: red"><g style="color: green">{g}</g></svg>"#),
                "",
            )
        };
        let hint = page(format!(r#"<g color="{value}"><rect/></g>"#));
        let style = page(format!(r#"<g style="color: {value}"><rect/></g>"#));
        assert_eq!(hint, style, "{value}");
    }
}

#[test]
fn presentation_attribute_is_one_value_not_a_block() {
    let out = exported(
        r#"<svg style="color: green"><g color="red; opacity: 0"><rect/></g><g color="red !important"><rect/></g></svg>"#,
        "",
    );
    assert_eq!(
        colors(&out),
        pairs(&[
            ("svg", Some(GREEN)),
            ("g", None),
            ("rect", None),
            ("g", None),
            ("rect", None),
        ]),
        "{out}"
    );
    assert!(!out.contains("opacity"), "{out}");
}

#[test]
fn every_spelling_of_color_in_style_is_resolved_and_not_copied() {
    for style in [
        r"c\6f lor: red !important",
        "/* x */ color: red !important",
        "COLOR: red",
    ] {
        let out = exported(
            &format!(
                r#"<svg style="color: green"><g style="{style}; opacity: 0.5"><rect fill="currentColor"/></g></svg>"#
            ),
            "",
        );
        assert_eq!(
            colors(&out),
            pairs(&[("svg", Some(GREEN)), ("g", Some(RED)), ("rect", None)]),
            "{style}: {out}"
        );
        // The exported declarations of the root and the group, nothing else.
        assert_eq!(out.matches("color").count(), 2, "{style}: {out}");
        assert!(out.contains("opacity:0.5"), "{style}: {out}");
    }
}

#[test]
fn own_value_equal_to_the_parent_is_exported_for_use_references() {
    // The referenced group inherits from the `<use>` in its shadow tree
    // (SVG 2 §5.6.3): its own red must survive, though equal to its parent's.
    let out = exported(
        r##"<svg color="red"><defs><g id="a" color="red"><rect fill="currentColor"/></g></defs><use href="#a" color="blue"/></svg>"##,
        "",
    );
    assert_eq!(
        colors(&out),
        pairs(&[
            ("svg", Some(RED)),
            ("defs", None),
            ("g", Some(RED)),
            ("rect", None),
            ("use", Some(BLUE)),
        ]),
        "{out}"
    );
}

#[test]
fn style_declarations_without_a_document_are_kept_as_written() {
    // A shorthand whose expansion needs the document stays one declaration.
    let out = exported(
        r#"<svg style="--f: 12px serif"><text style="font: var(--f); color: red">x</text></svg>"#,
        "",
    );
    assert!(out.contains("font:var(--f)"), "{out}");
    assert!(out.contains("--f:12px serif"), "{out}");
    assert!(out.contains(RED), "{out}");
}
