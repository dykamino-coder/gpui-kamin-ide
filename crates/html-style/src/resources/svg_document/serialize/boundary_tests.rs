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
fn translate_uses_each_instance_viewport_independent_of_reference_order() {
    let inner = r##"<svg y="50" width="80" height="40"><use color="blue" href="#r"/></svg>"##;
    let outer = r##"<use color="blue" href="#r"/>"##;
    for refs in [format!("{inner}{outer}"), format!("{outer}{inner}")] {
        for target in [r#"color="red" fill="red""#, r#"fill="MIX""#] {
            let page = paint(&format!(
                r#"<svg width="200" height="100"><defs><rect id="r" {target} width="5" height="5" style="translate:50% 0"/></defs>{refs}</svg>"#
            ));
            let doc = DocumentValues::detached(Default::default());
            let nodes = parse_current(&page, "", Default::default(), &doc);
            let out =
                super::serialize_sized(svg(&nodes).unwrap(), 200., 100., 0., 0., doc.values());
            let tree = resvg::usvg::Tree::from_str(&out, &Default::default()).unwrap();
            let mut pix = resvg::tiny_skia::Pixmap::new(200, 100).unwrap();
            resvg::render(&tree, Default::default(), &mut pix.as_mut());
            let expected = if target.contains("red") {
                [255, 0, 0, 255]
            } else {
                [0, 0, 255, 255]
            };
            for (x, y) in [(40, 50), (100, 0)] {
                let at = (200 * y + x) * 4;
                assert_eq!(pix.data()[at..at + 4], expected, "{out}");
            }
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
fn large_instance_sets_preserve_the_visible_color() {
    let page = expanded("", 100, "")
        .replace(r#"id="a" color="red""#, r#"id="a""#)
        .replace(r#"fill="red""#, r#"fill="MIX""#);
    let out = super::color_tests::exported(&paint(&page.replace("rgb(0,0,0)", "green")), "");
    let data = pixels(&out);
    assert_eq!(data[3], 255);
    assert!(
        data[0].abs_diff(50) <= 1 && data[2].abs_diff(128) <= 1,
        "{:?}",
        &data[..4]
    );
}

#[test]
fn clipping_geometry_ignores_paint() {
    for style in ["fill='none'", "stroke='red' stroke-width='4' fill='none'"] {
        let doc = DocumentValues::detached(Default::default());
        let page = format!(
            r#"<svg width="0" height="0"><clipPath id="c" {style}><rect width="10" height="10"/></clipPath></svg><div style="width:20px;height:20px;background:red;clip-path:url(#c)"></div>"#
        );
        let nodes = parse_current(&page, "", Default::default(), &doc);
        doc.masks.collect(&nodes, doc.values());
        let body = doc.masks.markup("c").unwrap();
        let out = format!(
            r##"<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><g fill="#ffffff">{body}</g></svg>"##
        );
        same(
            &out,
            r#"<svg><rect width="10" height="10" fill="white"/></svg>"#,
        );
    }
}
