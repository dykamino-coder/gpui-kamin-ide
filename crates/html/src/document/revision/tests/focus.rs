//! The focus as element states (`Document::set_focused`): `:focus-visible`
//! belongs to the focus and goes with it (selectors-4 §9.5).

use super::states::{look, source};
use crate::document::Document;

#[test]
fn focus_moved_or_lost_drops_the_focus_ring() {
    use crate::style::css::ElementState;
    let page = "<!doctype html><style>:focus-visible{color:#f00}</style>\
        <a href=#x id=a>a</a><a href=#y id=b>b</a>";
    let mut doc = Document::builder(page, "").build().unwrap();
    let dom = doc.source_dom();
    let (a, b) = (source(&dom, "a").unwrap(), source(&dom, "b").unwrap());
    doc.set_focused(Some(&a), true).unwrap();
    assert_eq!(look(&doc, "a").0, 1.0, "a keyboard focus shows the ring");
    doc.set_focused(Some(&b), false).unwrap();
    let store = &doc.state.values.element_states;
    assert!(
        !store.of(&a).intersects(ElementState::FOCUS_VISIBLE),
        "the element that lost the focus keeps no ring"
    );
    assert_ne!(look(&doc, "a").0, 1.0, "nor its colour");
    doc.set_focused(Some(&b), true).unwrap();
    doc.set_focused(Some(&b), false).unwrap();
    let store = &doc.state.values.element_states;
    assert_eq!(
        store.of(&b),
        ElementState::FOCUS.union(ElementState::FOCUS_WITHIN)
    );
    doc.set_focused(None, false).unwrap();
    assert_eq!(doc.state.values.element_states.of(&b), ElementState::NONE);
}
