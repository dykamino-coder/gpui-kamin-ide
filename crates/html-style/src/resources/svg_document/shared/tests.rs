//! A drawing is written with the elements of other drawings it refers to.

use crate::dom::{Element, Node, parse_current};
use crate::resources::svg_document::serialize::serialize_sized;
use crate::values::DocumentValues;

fn drawing(nodes: &[Node], left: &mut usize) -> Option<Element> {
    nodes.iter().find_map(|node| match node {
        Node::Element(e) if e.tag == "svg" => {
            *left -= 1;
            (*left == 0).then(|| e.clone())
        }
        Node::Element(e) => drawing(&e.children, left),
        Node::Text(_) => None,
    })
}

/// The markup of the `n`th drawing with a box and the document's generation.
fn written(page: &str, n: usize) -> (String, u64) {
    let doc = DocumentValues::detached(Default::default());
    let nodes = parse_current(page, "", Default::default(), &doc);
    doc.values().doc.masks.collect(&nodes, doc.values());
    let svg = drawing(&nodes, &mut n.clone()).expect("svg");
    let markup = serialize_sized(&svg, 20.0, 20.0, 0.0, 0.0, doc.values());
    (markup, doc.values().doc.masks.generation())
}

const SPRITE: &str = r##"<svg style="display:none"><symbol id="a" viewBox="0 0 24 24"><path d="M1 1h9" fill="url(#g)"/></symbol><symbol id="b"><path d="M2 2h9"/></symbol><linearGradient id="g"><stop offset="0"/></linearGradient></svg>"##;

#[test]
fn an_icon_is_written_with_its_symbol_and_what_the_symbol_needs() {
    let icon = r##"<svg><use href="#a"></use><use href="#a"></use></svg>"##;
    let (out, _) = written(&format!("{SPRITE}<p>{icon}</p>"), 1);
    assert_eq!(out.matches("<symbol").count(), 1, "{out}");
    assert!(out.contains("M1 1h9") && !out.contains("M2 2h9"), "{out}");
    assert_eq!(out.matches("<linearGradient").count(), 1, "{out}");
    assert_eq!(out.matches("<defs>").count(), 1, "{out}");
    // The place of the sprite does not matter.
    assert_eq!(written(&format!("{icon}{SPRITE}"), 1).0, out);
}

#[test]
fn a_paint_of_a_rule_refers_to_another_drawing() {
    let page = format!("<style>rect {{ fill: url(\"#g\") }}</style>{SPRITE}<svg><rect/></svg>");
    let (out, _) = written(&page, 1);
    assert_eq!(out.matches("<linearGradient").count(), 1, "{out}");
}

#[test]
fn a_hidden_sprite_is_styled_in_its_place() {
    let css = ".s path { fill: red } [hidden] path { stroke: blue } .off { display: none }";
    let sprite = r##"<div hidden class="s"><p>text</p><svg><symbol id="a"><path d="M1 1"/><path class="off" d="M3 3"/></symbol></svg></div>"##;
    let page = format!(r##"<style>{css}</style>{sprite}<svg><use href="#a"/></svg>"##);
    let (out, _) = written(&page, 1);
    assert!(
        out.contains("fill:rgba(255,0,0,1)") && out.contains("stroke:rgba(0,0,255,1)"),
        "{out}"
    );
    assert!(out.contains("M1 1") && !out.contains("M3 3"), "{out}");
}

#[test]
fn a_drawing_that_holds_what_it_names_is_written_alone() {
    let own =
        r##"<svg><g id="a"/><use href="#a"/><use href="#absent"/><a href="#b"><path/></a></svg>"##;
    let alone = written(own, 1);
    assert_eq!(alone.1, 0, "a document of one drawing shares nothing");
    let (out, generation) = written(&format!("{own}{SPRITE}"), 1);
    assert_eq!((out, generation), alone);
}

#[test]
fn elements_that_refer_to_each_other_are_written_once() {
    let page = r##"<svg><g id="a"><use href="#b"/></g><g id="b"><use href="#a"/></g></svg><svg><use href="#a"/></svg>"##;
    let (out, _) = written(page, 2);
    assert_eq!(out.matches(" id=\"").count(), 2, "{out}");
}

#[test]
fn the_generation_follows_what_is_shared() {
    let page = |d: &str| {
        format!(r##"<svg><path id="a" d="{d}"/><path d="M9 9"/></svg><svg><use href="#a"/></svg>"##)
    };
    let first = written(&page("M1 1"), 2).1;
    assert_ne!(first, 0);
    assert_eq!(written(&page("M1 1").replace("M9 9", "M8 8"), 2).1, first);
    assert_ne!(written(&page("M2 2"), 2).1, first);
}

fn pixels(svg: &str) -> Vec<u8> {
    let tree = resvg::usvg::Tree::from_str(svg, &Default::default()).unwrap();
    let mut pix = resvg::tiny_skia::Pixmap::new(20, 20).unwrap();
    resvg::render(&tree, Default::default(), &mut pix.as_mut());
    pix.take()
}

fn matches_rect(svg: &str, width: usize, color: &str) {
    let reference = written(
        &format!(r#"<svg><rect width="{width}" height="{width}" fill="{color}"/></svg>"#),
        1,
    )
    .0;
    assert!(pixels(svg) == pixels(&reference), "{svg}");
}

#[test]
fn pattern_inherits_from_its_source_and_tracks_repaint() {
    let page = r##"<svg fill="red"><pattern id="p" width="1" height="1"><rect width="10" height="10"/></pattern></svg><svg fill="blue"><rect width="10" height="10" fill="url(#p)"/></svg>"##;
    let (out, generation) = written(page, 2);
    matches_rect(&out, 10, "red");
    let (green, next) = written(&page.replace("red", "green"), 2);
    assert_ne!(generation, next);
    matches_rect(&green, 10, "green");
}

#[test]
fn decoded_fragment_names_the_same_target_in_markup() {
    let page = r##"<svg><rect id="a" width="1" height="1"/></svg><svg><use href="#%61"/></svg>"##;
    let (out, _) = written(page, 2);
    assert!(out.contains("href=\"#a\""), "{out}");
    matches_rect(&out, 1, "black");
}

#[test]
fn first_target_precedes_a_local_duplicate() {
    let page =
        r##"<svg><rect id="x" width="1" height="1"/></svg><svg><g id="x"/><use href="#x"/></svg>"##;
    let (out, _) = written(page, 2);
    matches_rect(&out, 1, "black");
    assert_eq!(out.matches("id=\"x\"").count(), 1, "{out}");
}

#[test]
fn imported_ancestor_already_contains_the_descendant() {
    for (one, two) in [("a", "b"), ("b", "a")] {
        let page = format!(
            r##"<svg><g id="a"><g id="b"/></g></svg><svg><use href="#{one}"/><use href="#{two}"/></svg>"##
        );
        let (out, _) = written(&page, 2);
        assert_eq!(out.matches("id=\"b\"").count(), 1, "{out}");
    }
}

#[test]
fn hidden_first_target_and_escaped_paint_keep_their_source() {
    let page = r##"<svg style="display:none" fill="red"><pattern id="p" width="1" height="1"><rect width="10" height="10"/></pattern></svg><svg fill="blue"><g id="p"/><rect width="10" height="10" fill="url('#\25 70') green"/></svg>"##;
    let (out, _) = written(page, 1);
    matches_rect(&out, 10, "red");
    assert_eq!(out.matches("id=\"p\"").count(), 1, "{out}");
}

#[test]
fn imported_use_inherits_from_the_caller() {
    let page = r##"<svg color="red" fill="red"><rect id="a" width="1" height="1" fill="color-mix(in srgb,currentColor,blue)"/></svg><svg color="blue"><use href="#%61"/></svg>"##;
    matches_rect(&written(page, 2).0, 1, "blue");
}

#[test]
fn the_source_ancestor_participates_in_repaint_invalidation() {
    let doc = DocumentValues::detached(Default::default());
    let page = r##"<svg fill="red"><pattern id="p" width="1" height="1"><rect width="10" height="10"/></pattern></svg><svg><rect fill="url(#p)"/></svg>"##;
    let nodes = parse_current(page, "", Default::default(), &doc);
    doc.masks.collect(&nodes, doc.values());
    let ancestor = drawing(&nodes, &mut 1).unwrap();
    assert!(!doc.masks.apart_from(ancestor.node_id));
}

#[test]
fn decoded_clip_urls_resolve_like_paint_servers() {
    for attr in ["clip-path='url(#%61)'", "style='clip-path:url(#%61)'"] {
        let page = format!(
            r#"<svg><clipPath id="a"><rect width="1" height="1"/></clipPath></svg><svg><rect width="10" height="10" {attr}/></svg>"#
        );
        matches_rect(&written(&page, 2).0, 1, "black");
    }
}

#[test]
fn imported_symbol_sizes_override_each_axis_in_the_caller() {
    let page = r##"<svg style="display:none"><symbol id="a" width="10" height="10"><rect width="2" height="2" style="translate:50% 50%"/></symbol></svg><svg width="20" height="20"><use href="#%61" width="40%"/><use href="#a" width="80%" height="80%"/></svg>"##;
    let out = written(page, 1).0;
    let data = pixels(&out);
    for (x, y) in [(4, 5), (8, 8)] {
        assert_eq!(data[(20 * y + x) * 4 + 3], 255, "{out}");
    }
}
