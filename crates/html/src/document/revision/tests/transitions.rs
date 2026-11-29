//! Transitions started by a restyle (css-transitions-1 §2.1, §3): only a
//! change of a property `transition-property` lists starts one and is
//! interpolated; any other value takes its after-change value at once. And
//! the known limit of the restyle plan: a quirks document is built again.

use super::states::{find, source};
use crate::document::Document;
use crate::style::values::value::Len;
use std::rc::Rc;

/// The document with `#b` hovered at 2 s on its timeline.
fn hovered(page: &str) -> Document {
    let mut doc = Document::builder(page, "").build().unwrap();
    doc.state
        .animation
        .set_elapsed(Some(std::time::Duration::from_secs(2)));
    let b = source(&doc.source_dom(), "b").unwrap();
    doc.set_hovered(Some(&b)).unwrap();
    doc
}

/// Red of the colour and the width of `#b` at `t` s, as its box plays.
fn at(doc: &Document, t: f64) -> (f32, Option<Len>) {
    let e = find(&doc.nodes, "b").expect("the box");
    let style = match (&e.anim, &e.style.used().reset_context.animation) {
        (Some(frames), Some(spec)) => {
            crate::animation::frames::sample_at(frames, spec, t, doc.state.values())
                .expect("a frame")
        }
        _ => (*e.style.computed()).clone(),
    };
    let red = style.inh.ui.color.map_or(0.0, |c| c.r);
    (red, style.reset_box_layout.width)
}

#[test]
fn only_the_listed_property_transitions() {
    let doc = hovered(
        "<!doctype html><style>#b{color:#000;width:10px;transition:color 1s linear}\
         #b:hover{color:#f00;width:50px}</style><p id=b>x</p>",
    );
    let (red, width) = at(&doc, 2.5);
    assert!((red - 0.5).abs() < 0.05, "the colour is half way: {red}");
    assert_eq!(width, Some(Len::Px(50.0)), "the width is not listed");
    assert_eq!(
        at(&doc, 2.0).1,
        Some(Len::Px(50.0)),
        "not even at the start"
    );
}

#[test]
fn a_change_of_no_listed_property_starts_none() {
    for transition in ["opacity 1s linear", "1s linear; transition-property: none"] {
        let doc = hovered(&format!(
            "<!doctype html><style>#b{{color:#000;transition:{transition}}}\
             #b:hover{{color:#f00}}</style><p id=b>x</p>"
        ));
        let e = find(&doc.nodes, "b").expect("the box");
        assert!(e.anim.is_none(), "{transition}: no transition plays");
        assert_eq!(at(&doc, 2.0).0, 1.0, "{transition}: red at once");
    }
}

#[test]
fn the_property_longhand_lists_the_transitioned_properties() {
    let doc = hovered(
        "<!doctype html><style>#b{color:#000;width:10px;transition:1s linear;\
         transition-property:width, -webkit-transform}\
         #b:hover{color:#f00;width:50px}</style><p id=b>x</p>",
    );
    let (red, width) = at(&doc, 2.5);
    assert_eq!(red, 1.0, "the colour is not listed");
    let half = matches!(width, Some(Len::Px(w)) if (w - 30.0).abs() < 0.5);
    assert!(half, "the width is half way: {width:?}");
}

/// Known limit: the restyle plan refuses a quirks document (its probe does
/// not model the quirks fix-ups), so a state change builds the document
/// again — still with the hovered style.
#[test]
fn a_quirks_document_is_built_again_for_a_state_change() {
    let page = "<html><style>#b{color:#000} #b:hover{color:#f00}</style><p id=b>x</p>";
    let mut doc = Document::builder(page, "").build().unwrap();
    assert!(doc.state.values.quirks(), "no doctype: quirks mode");
    let values = doc.state.values.clone();
    let b = source(&doc.source_dom(), "b").unwrap();
    doc.set_hovered(Some(&b)).unwrap();
    assert!(
        !Rc::ptr_eq(&values, &doc.state.values),
        "built again, not restyled in place"
    );
    assert_eq!(at(&doc, 0.0).0, 1.0, "the hovered style holds");
}
