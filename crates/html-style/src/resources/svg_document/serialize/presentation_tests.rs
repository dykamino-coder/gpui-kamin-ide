//! Tests: the SVG presentation attributes of `dom::SVG_PRESENTED` take one
//! path, cascade then export of the computed value (parse -> cascade ->
//! serialize).

use super::color_tests::{BLUE, RED, colors, exported, pairs};

/// The markup of the first `<rect>`.
fn rect(out: &str) -> &str {
    let at = out.find("<rect").expect("rect");
    &out[at..at + out[at..].find('>').expect("end")]
}

#[test]
fn author_rule_wins_over_each_presentation_attribute() {
    let out = exported(
        r#"<svg><rect fill="red" stroke="red" stroke-width="9"/></svg>"#,
        "rect { fill: green; stroke: blue; stroke-width: 2 }",
    );
    let r = rect(&out);
    assert!(r.contains("fill:rgba(0,128,0,1)"), "{out}");
    assert!(r.contains("stroke:rgba(0,0,255,1)"), "{out}");
    assert!(r.contains("stroke-width:2"), "{out}");
    assert!(!out.contains("red") && !out.contains('9'), "{out}");
}

#[test]
fn presentation_attribute_wins_over_inheritance_and_stays_without_rules() {
    let out = exported(r##"<svg fill="blue"><rect fill="#f00"/><rect/></svg>"##, "");
    assert!(rect(&out).contains("fill:rgba(255,0,0,1)"), "{out}");
    assert!(
        out.contains("<svg") && out.contains("fill:rgba(0,0,255,1)"),
        "{out}"
    );
    assert_eq!(out.matches("fill").count(), 2, "{out}");
}

#[test]
fn style_attribute_and_important_rule_keep_their_precedence() {
    let out = exported(
        r#"<svg><rect fill="red" style="fill: green; opacity: 0.5"/></svg>"#,
        "rect { fill: red }",
    );
    assert!(rect(&out).contains("fill:rgba(0,128,0,1)"), "{out}");
    assert!(rect(&out).contains("opacity:0.5"), "{out}");
    assert!(!out.contains("red"), "{out}");
    let out = exported(
        r#"<svg><rect style="stroke: red"/></svg>"#,
        "rect { stroke: green !important }",
    );
    assert!(rect(&out).contains("stroke:rgba(0,128,0,1)"), "{out}");
    assert!(!out.contains("red"), "{out}");
}

#[test]
fn paint_with_a_fallback_survives_the_cascade() {
    let out = exported(r##"<svg><rect fill="url(#a) #0000ff"/></svg>"##, "");
    assert!(rect(&out).contains("fill:url(#a) rgba(0,0,255,1)"), "{out}");
}

#[test]
fn every_css_color_reaches_the_rasterizer_as_rgba() {
    for (value, expected) in [
        ("light-dark(red, blue)", "rgba(255,0,0,1)"),
        ("oklch(100% 0 0)", "rgba(255,255,255,1)"),
        ("color-mix(in srgb, red, blue)", "rgba(128,0,128,1)"),
        ("rgb(0 128 0 / 50%)", "rgba(0,128,0,0.5)"),
        ("color-mix(in srgb, currentColor, blue)", "rgba(0,64,128,1)"),
        ("currentcolor", "currentColor"),
        ("none", "none"),
        ("context-stroke", "context-stroke"),
        ("url(#a) light-dark(red, blue)", "url(#a) rgba(255,0,0,1)"),
    ] {
        let css = format!("svg {{ color: green }} rect {{ fill: {value}; stroke: {value} }}");
        let out = exported("<svg><g><rect/></g></svg>", &css);
        let r = rect(&out);
        assert!(r.contains(&format!("fill:{expected}")), "{value}: {out}");
        assert!(r.contains(&format!("stroke:{expected}")), "{value}: {out}");
    }
}

#[test]
fn invalid_presentation_attribute_maps_to_nothing() {
    let out = exported(r#"<svg fill="green"><rect fill="bogus"/></svg>"#, "");
    assert!(!out.contains("bogus"), "{out}");
    assert!(!rect(&out).contains("fill"), "{out}");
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

#[test]
fn paint_server_tokens() {
    use crate::style::values::svg_paint::SvgPaint;
    let doc = crate::values::DocumentValues::detached(Default::default());
    for raw in [
        "url('#x' junk) red",
        "url(#a b)",
        "url('#)') none red",
        "url(#x) url(#y)",
    ] {
        assert!(SvgPaint::parse(raw, doc.values()).is_none(), "{raw}");
    }
    for raw in ["url('#)') red", r##"URL( "#)" ) red"##, r"url(#\)) red"] {
        let Some(SvgPaint::Server(server)) = SvgPaint::parse(raw, doc.values()) else {
            panic!("{raw}")
        };
        assert_eq!(server.0, "#)");
        assert!(server.1.is_some());
    }
}

pub(super) fn pixels(svg: &str) -> Vec<u8> {
    let tree = resvg::usvg::Tree::from_str(svg, &Default::default()).unwrap();
    let mut pix = resvg::tiny_skia::Pixmap::new(20, 20).unwrap();
    resvg::render(&tree, Default::default(), &mut pix.as_mut());
    pix.take()
}

#[test]
fn paint_function_inherits_until_draw() {
    for prefix in ["", "url(#missing) "] {
        for prop in ["fill", "stroke"] {
            let source = format!(
                r#"<svg color="red" {prop}="{prefix}color-mix(in srgb,currentColor,blue)"><g><rect color="blue" width="10" height="10"/></g></svg>"#
            );
            let got = exported(&source, "");
            let want = exported(
                &source.replace("color-mix(in srgb,currentColor,blue)", "blue"),
                "",
            );
            assert!(pixels(&got) == pixels(&want), "{got}");
        }
    }
}

#[test]
fn paint_function_in_use_instances() {
    let source = r##"<svg color="red"><defs><rect id="a" fill="color-mix(in srgb,currentColor,blue)" width="10" height="10"/></defs><use href="#a" color="blue"/><use href="#a" x="10" color="red"/></svg>"##;
    let got = exported(source, "");
    let want = exported(
        r#"<svg><rect width="10" height="10" fill="blue"/><rect x="10" width="10" height="10" fill="purple"/></svg>"#,
        "",
    );
    assert!(pixels(&got) == pixels(&want), "{got}");
}

#[test]
fn paint_function_crosses_nested_use_and_stops_at_override() {
    let source = r##"<svg fill="color-mix(in srgb,currentColor,blue)" color="red"><defs><g id="b"><rect width="10" height="10" color="blue"/><rect x="10" width="10" height="10" fill="green"/></g><use id="a" href="#b"/></defs><use href="#a"/></svg>"##;
    let got = exported(source, "");
    let want = exported(
        r#"<svg><rect width="10" height="10" fill="blue"/><rect x="10" width="10" height="10" fill="green"/></svg>"#,
        "",
    );
    assert!(pixels(&got) == pixels(&want), "{got}");
}
