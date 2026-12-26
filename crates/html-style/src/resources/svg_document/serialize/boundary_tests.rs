//! Materialized roots, detached resources and repeated use targets.

use super::instance_tests::{compare, paint, same, svg};
use super::presentation_tests::pixels;
use crate::dom::parse_current;
use crate::style::values::svg_paint::SvgPaint;
use crate::values::DocumentValues;

fn materialized(page: &str) -> String {
    let doc = DocumentValues::detached(Default::default());
    let nodes = parse_current(&paint(page), "", Default::default(), &doc);
    crate::style::cascade::materialize::materialize(&nodes, &Default::default(), doc.values());
    super::serialize_sized(svg(&nodes).unwrap(), 20., 20., 0., 0., doc.values())
}

#[test]
fn html_color_survives_the_boundary() {
    for prop in [
        "fill='currentColor'",
        "stroke='currentColor'",
        "fill='url(#missing) currentColor'",
    ] {
        let page = format!(
            r#"<div style="color:red"><svg width="20" height="20"><rect width="5" height="5" {prop}/></svg></div>"#
        );
        same(&materialized(&page), &page.replace("currentColor", "red"));
    }
}

#[test]
fn materialized_root_resolves_color_only_once() {
    let page = r#"<div style="color:red"><svg color="MIX" width="20" height="20"><rect width="5" height="5" fill="currentColor"/></svg></div>"#;
    same(&materialized(page), &page.replace("MIX", "purple"));
}

#[test]
fn translate_uses_the_source_viewport_independent_of_reference_order() {
    let inner = r##"<svg y="50" width="80" height="40"><use href="#r"/></svg>"##;
    let outer = r##"<use href="#r"/>"##;
    for refs in [format!("{inner}{outer}"), format!("{outer}{inner}")] {
        for fill in ["red", "MIX"] {
            let page = paint(&format!(
                r#"<svg width="200" height="100" fill="MIX"><defs><rect id="r" color="red" fill="{fill}" width="5" height="5" style="translate:50% 0"/></defs>{refs}</svg>"#
            ));
            let doc = DocumentValues::detached(Default::default());
            let nodes = parse_current(&page, "", Default::default(), &doc);
            let out =
                super::serialize_sized(svg(&nodes).unwrap(), 200., 100., 0., 0., doc.values());
            assert!(
                out.contains("translate(100 0)") && !out.contains("translate(40 0)"),
                "{out}"
            );
        }
    }
}

fn expanded(extra: &str, count: usize, last: &str) -> String {
    let uses: String = (0..count)
        .map(|i| {
            format!(
                r##"<use href="#a" color="rgb({i},0,0)" x="{}"/>"##,
                if i == 99 { 0 } else { 30 }
            )
        })
        .collect();
    format!(
        r#"<svg fill="MIX" color="black"><defs><g id="a" color="red">{}<rect fill="red" width="5" height="5"/></g>{extra}</defs>{uses}{last}</svg>"#,
        "<g/>".repeat(999)
    )
}

#[test]
fn target_own_color_does_not_exhaust_the_copy_budget() {
    compare(
        &expanded("", 100, ""),
        r#"<svg><rect fill="red" width="5" height="5"/></svg>"#,
    );
}

#[test]
fn nested_use_survives_a_large_sibling() {
    let extra = format!(
        r##"<rect id="c" color="red" fill="red" width="5" height="5"/><g id="b">{}<rect width="5" height="5" fill="red"/><use href="#c" x="10"/></g>"##,
        "<g/>".repeat(897)
    );
    compare(
        &expanded(&extra, 99, r##"<use href="#b" color="blue"/>"##),
        r#"<svg><rect fill="red" width="5" height="5"/><rect x="10" fill="red" width="5" height="5"/></svg>"#,
    );
}

#[test]
fn detached_mask_keeps_the_paint_of_its_root() {
    let page = r#"<svg><mask id="m" color="white" fill="color-mix(in srgb,currentColor,white)"><rect width="20" height="20"/></mask></svg><div style="width:20px;height:20px;background:red;mask:url(#m)"></div>"#;
    for source in [
        page.to_string(),
        page.replace("color-mix(in srgb,currentColor,white)", "white"),
    ] {
        let doc = DocumentValues::detached(Default::default());
        let nodes = parse_current(&source, "", Default::default(), &doc);
        doc.masks.collect(&nodes, doc.values());
        let contents = doc.masks.markup("m").unwrap();
        let out = format!(
            r#"<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20">{contents}</svg>"#
        );
        assert!(pixels(&out).iter().all(|b| *b == 255), "{out}");
    }
}

#[test]
fn continuation_does_not_extend_a_hex_escape() {
    let doc = DocumentValues::detached(Default::default());
    for line in ["\n", "\r", "\r\n", "\u{c}"] {
        let url = format!("url('#\\61\\{line}b') red");
        let Some(SvgPaint::Server(server)) = SvgPaint::parse(&url, doc.values()) else {
            panic!("{url}")
        };
        assert_eq!(server.0, "#ab");
    }
}

#[test]
fn a_color_function_also_overrides_inherited_color() {
    compare(
        r##"<svg color="red"><defs fill="MIX"><rect id="r" color="MIX" width="5" height="5"/></defs><use href="#r" fill="green"/></svg>"##,
        r#"<svg><rect fill="green" width="5" height="5"/></svg>"#,
    );
}

#[test]
fn exhausted_specializations_leave_the_native_link_intact() {
    let page = expanded("", 100, "")
        .replace(r#"id="a" color="red""#, r#"id="a""#)
        .replace(r#"fill="red""#, r#"fill="MIX""#);
    let out = super::color_tests::exported(&paint(&page.replace("rgb(0,0,0)", "green")), "");
    let tree = roxmltree::Document::parse(&out).unwrap();
    let links: Vec<_> = tree
        .descendants()
        .filter(|n| n.has_tag_name("use"))
        .map(|n| n.attribute("href").unwrap())
        .collect();
    assert_eq!(links.len(), 100);
    assert!(links[..99].iter().all(|link| *link != "#a"));
    assert_eq!(links[99], "#a");
    assert!(pixels(&out).chunks_exact(4).any(|p| p[3] != 0));
}
