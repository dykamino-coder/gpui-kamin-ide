//! One compound matcher for the subject and for every compound a combinator
//! reaches; specificity from the selector's parsed arguments.

use crate::dom::{Element, Node};
use crate::style::css::Selector;

fn find<'a>(nodes: &'a [Node], id: &str) -> Option<&'a Element> {
    nodes.iter().find_map(|n| match n {
        Node::Element(e) if e.attrs.iter().any(|(k, v)| k == "id" && v == id) => Some(e),
        Node::Element(e) => find(&e.children, id),
        _ => None,
    })
}

/// The red channel of the computed color of the element `id`.
fn red(html: &str, id: &str) -> f32 {
    let parsed = crate::dom::parse(html, "");
    let e = find(&parsed.nodes, id).expect("element with the id");
    e.style.computed().inh.ui.color.map_or(0.0, |c| c.r)
}

#[test]
fn ancestor_not_is_tested_like_the_subjects() {
    let html = "<style>.box:not(.off) > span{color:red}</style>\
        <div class='box off'><span id=a>X</span></div>\
        <div class=box><span id=b>Y</span></div>";
    assert_eq!(
        red(html, "a"),
        0.0,
        ":not(.off) on the parent forbids the match"
    );
    assert_eq!(red(html, "b"), 1.0);
}

#[test]
fn every_pseudo_class_of_an_ancestor_compound_is_tested() {
    let html = "<style>li:nth-child(2 of .x) b{color:red}\
        p:lang(fr) b{color:red} p:defined:any-link b{color:red}\
        div:has(> i) > b{color:red}</style>\
        <ul><li class=x><b id=a>1</b></li><li class=x><b id=b>2</b></li></ul>\
        <p lang=de><b id=c>3</b></p><p lang=fr><b id=d>4</b></p>\
        <div><b id=e>5</b></div><div><i></i><b id=f>6</b></div>";
    assert_eq!(red(html, "a"), 0.0);
    assert_eq!(red(html, "b"), 1.0);
    assert_eq!(red(html, "c"), 0.0);
    assert_eq!(red(html, "d"), 1.0);
    assert_eq!(red(html, "e"), 0.0);
    assert_eq!(red(html, "f"), 1.0);
}

#[test]
fn a_state_of_an_ancestor_does_not_hold_without_that_state() {
    let html = "<style>.card:hover .icon{color:red} .card:focus-within b{color:red}\
        .card:not(:hover) i{color:red}</style>\
        <div class=card><span class=icon id=a>x</span><b id=b>y</b><i id=c>z</i></div>";
    assert_eq!(red(html, "a"), 0.0);
    assert_eq!(red(html, "b"), 0.0);
    assert_eq!(red(html, "c"), 1.0, "no element is hovered");
}

#[test]
fn unsupported_pseudo_classes_never_match() {
    let html = "<style>div:nth-col(1) b{color:red} b:fullscreen{color:red}</style>\
        <div><b id=a>x</b></div>";
    assert_eq!(red(html, "a"), 0.0);
}

#[test]
fn scope_outside_a_scoped_rule_is_the_root_element() {
    let html = "<style>:scope > body b{color:red} & i{color:red}</style>\
        <b id=a>x</b><i id=b>y</i>";
    assert_eq!(red(html, "a"), 1.0);
    assert_eq!(red(html, "b"), 1.0);
}

#[test]
fn specificity_follows_the_selector_argument_lists() {
    let spec = |s: &str| Selector::parse(s).unwrap().specificity();
    assert_eq!(spec(":not(#absent)"), (1, 0, 0));
    assert_eq!(spec(":not(.a, #b p)"), (1, 0, 1));
    assert_eq!(spec(":is(.a, #b)"), (1, 0, 0));
    assert_eq!(spec(":where(#b .a)"), (0, 0, 0));
    assert_eq!(spec("a:has(> #b)"), (1, 0, 1));
    assert_eq!(spec(":nth-child(2n of #a)"), (1, 1, 0));
    assert_eq!(spec("p::before"), (0, 0, 2));
    assert_eq!(spec("li:hover::marker"), (0, 1, 2));
    assert_eq!(spec(":host(.a)"), (0, 2, 0));
    assert_eq!(spec("::slotted(.a)"), (0, 1, 1));
}

#[test]
fn negation_takes_the_specificity_of_its_argument_in_the_cascade() {
    let html = "<style>:not(#absent){color:red}.x{color:green}</style><div id=d class=x>X</div>";
    assert_eq!(red(html, "d"), 1.0);
}

#[test]
fn a_subject_of_pseudo_classes_only_under_a_negated_ancestor() {
    let html = "<style>.g:not(.v)>:not(:last-child):not(.t):not(.m){color:red}</style>\
        <div class=g> <input id=a> <b id=b>x</b> </div>\
        <div class='g v'> <i id=c>x</i> <b>y</b> </div>";
    assert_eq!(red(html, "a"), 1.0);
    assert_eq!(red(html, "b"), 0.0);
    assert_eq!(red(html, "c"), 0.0);
}
