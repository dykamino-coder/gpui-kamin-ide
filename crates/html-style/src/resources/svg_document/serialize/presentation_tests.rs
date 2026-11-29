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
    assert!(r.contains("fill:green"), "{out}");
    assert!(r.contains("stroke:blue"), "{out}");
    assert!(r.contains("stroke-width:2"), "{out}");
    assert!(!out.contains("red") && !out.contains('9'), "{out}");
}

#[test]
fn presentation_attribute_wins_over_inheritance_and_stays_without_rules() {
    let out = exported(r##"<svg fill="blue"><rect fill="#f00"/><rect/></svg>"##, "");
    assert!(rect(&out).contains("fill:#f00"), "{out}");
    assert!(out.contains("<svg") && out.contains("fill:blue"), "{out}");
    assert_eq!(out.matches("fill").count(), 2, "{out}");
}

#[test]
fn style_attribute_and_important_rule_keep_their_precedence() {
    let out = exported(
        r#"<svg><rect fill="red" style="fill: green; opacity: 0.5"/></svg>"#,
        "rect { fill: red }",
    );
    assert!(rect(&out).contains("fill:green"), "{out}");
    assert!(rect(&out).contains("opacity:0.5"), "{out}");
    assert!(!out.contains("red"), "{out}");
    let out = exported(
        r#"<svg><rect style="stroke: red"/></svg>"#,
        "rect { stroke: green !important }",
    );
    assert!(rect(&out).contains("stroke:green"), "{out}");
    assert!(!out.contains("red"), "{out}");
}

#[test]
fn paint_with_a_fallback_survives_the_cascade() {
    let out = exported(r##"<svg><rect fill="url(#a) #0000ff"/></svg>"##, "");
    assert!(rect(&out).contains("fill:url(#a) #0000ff"), "{out}");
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
