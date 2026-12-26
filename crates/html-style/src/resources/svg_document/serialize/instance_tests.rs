//! Instance paint must preserve native SVG structure, references and limits.

use super::{color_tests::exported, presentation_tests::pixels};
use crate::dom::{Node, parse_current};
use crate::style::values::svg_paint::SvgPaint;
use crate::values::DocumentValues;

pub(super) fn paint(source: &str) -> String {
    source.replace("MIX", "color-mix(in srgb,currentColor,blue)")
}

pub(super) fn same(svg: &str, expected: &str) {
    let a = pixels(svg);
    let b = pixels(&exported(expected, ""));
    assert!(a == b, "{}", svg.chars().take(500).collect::<String>());
}

pub(super) fn compare(source: &str, expected: &str) {
    same(&exported(&paint(source), ""), expected);
}

const SQUARE: &str = r#"<svg><rect width="5" height="5" fill="red"/></svg>"#;

#[test]
fn switch_keeps_its_first_child() {
    compare(
        r##"<svg fill="MIX"><defs><rect id="r" width="10" height="10" fill="red"/></defs><switch><use href="#r"/></switch></svg>"##,
        &SQUARE.replace('5', "10"),
    );
}

#[test]
fn ancestor_reference_remains_cyclic() {
    compare(
        r##"<svg fill="MIX"><g id="a"><rect width="5" height="5" fill="red"/><use href="#a" x="10"/></g></svg>"##,
        SQUARE,
    );
}

#[test]
fn mask_children_have_one_namespace() {
    let page = paint(
        r##"<svg><mask id="m"><g fill="MIX"><defs><rect id="a" width="5" height="5" fill="white"/></defs><use href="#a"/></g><g fill="MIX"><defs><rect id="b" x="10" width="5" height="5" fill="white"/></defs><use href="#b"/></g></mask></svg>"##,
    );
    let doc = DocumentValues::detached(Default::default());
    let nodes = parse_current(&page, "", Default::default(), &doc);
    doc.masks.collect(&nodes, doc.values());
    let markup = doc.masks.markup("m").unwrap();
    let svg =
        format!(r#"<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20">{markup}</svg>"#);
    let xml = roxmltree::Document::parse(&svg).unwrap();
    let mut ids = std::collections::HashSet::new();
    for id in xml.descendants().filter_map(|n| n.attribute("id")) {
        assert!(ids.insert(id), "{id}");
    }
    same(
        &svg,
        r#"<svg><rect width="5" height="5" fill="white"/><rect x="10" width="5" height="5" fill="white"/></svg>"#,
    );
}

#[test]
fn a_long_use_chain_keeps_its_instance_parent() {
    let chain: String = (1..=32)
        .map(|i| format!(r##"<use id="u{i}" href="#u{}"/>"##, i + 1))
        .collect();
    compare(
        &format!(
            r##"<svg color="red"><use color="blue" href="#u1"/><defs>{chain}<rect id="u33" width="5" height="5" fill="MIX"/></defs></svg>"##
        ),
        &SQUARE.replace("red", "blue"),
    );
}

#[test]
fn no_partial_target_at_the_expansion_limit() {
    let uses: String = (0..100)
        .map(|i| {
            format!(
                r##"<use href="#a" color="rgb({i},0,0)" x="{}"/>"##,
                if i == 99 { 0 } else { 30 }
            )
        })
        .collect();
    let page = format!(
        r#"<svg fill="MIX"><defs><g id="a">{}<rect fill="red" width="5" height="5"/></g></defs>{uses}</svg>"#,
        "<g/>".repeat(999)
    );
    compare(&page, SQUARE);
}

pub(super) fn svg(nodes: &[Node]) -> Option<&crate::dom::Element> {
    nodes.iter().find_map(|node| match node {
        Node::Element(e) if e.tag == "svg" => Some(e),
        Node::Element(e) => svg(&e.children),
        _ => None,
    })
}

#[test]
fn materialized_source_is_not_the_instance_parent() {
    for declaration in ["fill='MIX'", "stroke='MIX'", "fill='url(#missing) MIX'"] {
        let source = format!(
            r##"<svg color="red"><defs><rect id="a" width="10" height="10" {declaration}/></defs><use href="#a" color="blue"/></svg>"##
        );
        let doc = DocumentValues::detached(Default::default());
        let nodes = parse_current(&paint(&source), "", Default::default(), &doc);
        crate::style::cascade::materialize::materialize(&nodes, &Default::default(), doc.values());
        let out = super::serialize_sized(svg(&nodes).unwrap(), 20., 20., 0., 0., doc.values());
        same(&out, &source.replace("MIX", "blue"));
    }
}

#[test]
fn quoted_url_comments_and_continuations() {
    let doc = DocumentValues::detached(Default::default());
    for (text, want) in [
        ("url('#g'/**/) red", "#g"),
        ("url('#a\\\nb') red", "#ab"),
        ("url('#a\\\r\nb') red", "#ab"),
    ] {
        let Some(SvgPaint::Server(value)) = SvgPaint::parse(text, doc.values()) else {
            panic!("{text}")
        };
        assert_eq!(value.0, want);
    }
}

#[test]
fn control_escape_keeps_xml_valid() {
    compare(
        r#"<svg><rect width="5" height="5" fill="url('#\1') red"/><rect x="10" width="5" height="5" fill="blue"/></svg>"#,
        r#"<svg><rect width="5" height="5" fill="red"/><rect x="10" width="5" height="5" fill="blue"/></svg>"#,
    );
}

#[test]
fn a_source_ancestor_cannot_supply_an_instance_paint() {
    compare(
        r##"<svg><defs fill="MIX" color="red"><rect id="r" width="5" height="5"/></defs><use href="#r" fill="green"/></svg>"##,
        &SQUARE.replace("red", "green"),
    );
    compare(
        r##"<svg><defs><rect id="r" width="5" height="5" fill="MIX"/></defs><switch><use color="blue" href="#r"/></switch></svg>"##,
        &SQUARE.replace("red", "blue"),
    );
}
