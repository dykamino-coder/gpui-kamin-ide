//! Element states in a quirks document (Quirks Mode §3.5, §3.12): a hover
//! restyles its targets by the plan, as in a standard document, and a
//! target the quirks postfixes reach (an `initial`-coloured table, a
//! percentage height, `body`'s colour) is rebuilt with its ancestors'
//! context, so it keeps the values a full build gives it.

use super::states::{find, look, source};
use crate::document::Document;
use crate::style::values::value::Len;
use std::rc::Rc;

/// `page` with `id` hovered; whether the document kept its values (no
/// rebuild of the document).
fn hovered(page: &str, id: &str) -> (Document, bool) {
    let mut doc = Document::builder(page, "").build().unwrap();
    doc.state
        .animation
        .set_elapsed(Some(std::time::Duration::from_secs(2)));
    let values = doc.state.values.clone();
    let target = source(&doc.source_dom(), id).unwrap();
    doc.set_hovered(Some(&target)).unwrap();
    let kept = Rc::ptr_eq(&values, &doc.state.values);
    (doc, kept)
}

const PAGE: &str = "<style>body{color:#0f0}b{color:#000;transition:color 1s linear}\
    .c:hover b{color:#f00}table:hover{background:#eee}.h:hover{background:#eee}</style>\
    <div class=c id=c><b id=b>x</b></div><table id=t><tr><td id=d>y</table>\
    <div style='height:100px'><div class=h id=h style='height:50%'>z</div></div>";

#[test]
fn a_hover_in_a_quirks_document_restyles_by_the_plan_and_starts_its_transition() {
    let (doc, kept) = hovered(PAGE, "c");
    assert!(kept, "the quirks document was rebuilt");
    let b = find(&doc.nodes, "b").expect("the box");
    assert!(b.anim.is_some(), "the hover transition did not start");
}

#[test]
fn a_hovered_quirks_table_keeps_the_colour_of_body() {
    let (doc, kept) = hovered(PAGE, "t");
    assert!(kept, "the quirks document was rebuilt");
    assert_eq!(look(&doc, "d").0, 0.0, "the cell is not red");
    let green = |id| {
        let e = find(&doc.nodes, id).expect("the box");
        e.style.computed().inh.ui.color.map(|c| c.g)
    };
    assert_eq!(green("t"), Some(1.0), "the table lost the colour of body");
}

#[test]
fn a_hovered_quirks_percentage_height_stays_resolved() {
    let (doc, kept) = hovered(PAGE, "h");
    assert!(kept, "the quirks document was rebuilt");
    let h = find(&doc.nodes, "h").expect("the box");
    let height = h.style.computed().reset_box_layout.height;
    assert_eq!(height, Some(Len::Px(50.0)));
}
