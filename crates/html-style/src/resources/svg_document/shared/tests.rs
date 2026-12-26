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
        out.contains("fill:red") && out.contains("stroke:blue"),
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
    let (out, generation) = written(&format!("{SPRITE}{own}"), 1);
    assert_eq!((out, generation), alone);
}

#[test]
fn elements_that_refer_to_each_other_are_written_once() {
    let page = r##"<svg><g id="a"><use href="#b"/></g><g id="b"><use href="#a"/></g></svg><svg><use href="#a"/></svg>"##;
    let (out, _) = written(page, 2);
    assert_eq!(out.matches("<g ").count(), 2, "{out}");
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
