//! Element states as revisions (`Document::set_states`, `set_hovered`): a
//! state read in any compound restyles its subjects in place, layout values
//! included, and a state no rule reads leaves the frame as it was.

use crate::document::Document;
use crate::dom::{Element, Node};
use crate::style::values::value::Len;
use markup5ever_rcdom::{Handle, NodeData};
use std::rc::Rc;

const PAGE: &str = "<!doctype html><html><head><style>\
    .icon{display:block;color:#000;width:10px}\
    .card:hover .icon{color:#f00;width:50px}\
    .card:not(:hover) b{color:#00f}</style></head><body>\
    <div class=card id=c><span class=icon id=i>x</span><b id=bc>1</b></div>\
    <div class=card id=d><span class=icon id=j>y</span><b id=bd>2</b></div>\
    <p id=p>z</p></body></html>";

pub(super) fn source(node: &Handle, id: &str) -> Option<Handle> {
    if let NodeData::Element { attrs, .. } = &node.data
        && attrs
            .borrow()
            .iter()
            .any(|a| &*a.name.local == "id" && &*a.value == id)
    {
        return Some(node.clone());
    }
    let children = node.children.borrow();
    children.iter().find_map(|c| source(c, id))
}

pub(super) fn find<'a>(nodes: &'a [Node], id: &str) -> Option<&'a Element> {
    nodes.iter().find_map(|n| match n {
        Node::Element(e) if e.attrs.iter().any(|(k, v)| k == "id" && v == id) => Some(e),
        Node::Element(e) => find(&e.children, id),
        _ => None,
    })
}

/// Red and blue of the color of the box `id`, and its width in pixels.
pub(super) fn look(doc: &Document, id: &str) -> (f32, f32, Option<f32>) {
    let e = find(&doc.nodes, id).expect("box with the id");
    let style = e.style.computed();
    // An element no color rule reaches inherits black here.
    let (r, b) = style.inh.ui.color.map_or((0.0, 0.0), |c| (c.r, c.b));
    let width = match style.reset_box_layout.width {
        Some(Len::Px(px)) => Some(px),
        _ => None,
    };
    (r, b, width)
}

#[test]
fn the_pointer_finds_its_element_in_the_index_of_the_build() {
    // The build indexes the elements it builds by node key: a pointer key
    // names one without a walk of the document; a key it did not index
    // (a removed node) names none.
    use kamin_style::values::traversal::KEYED_MISSES;
    use std::sync::atomic::Ordering::Relaxed;
    let mut doc = Document::builder(PAGE, "").build().unwrap();
    let key = |doc: &Document, id| source(&doc.source_dom(), id).unwrap().key().packed();
    let misses = KEYED_MISSES.load(Relaxed);
    for (id, red) in [("c", "i"), ("d", "j")] {
        assert!(doc.sync_pointer(Some(key(&doc, id))).unwrap(), "{id}");
        assert_eq!(look(&doc, red).0, 1.0, "{id} is hovered");
    }
    assert_eq!(KEYED_MISSES.load(Relaxed), misses, "an indexed key missed");
    let gone = doc.source_dom().key().packed() + 1_000_000;
    assert!(doc.sync_pointer(Some(gone)).unwrap(), "the hover ends");
    assert_eq!(look(&doc, "j").0, 0.0);
}

#[test]
fn hovering_an_ancestor_restyles_its_descendants_layout_included() {
    let mut doc = Document::builder(PAGE, "").build().unwrap();
    let values = doc.state.values.clone();
    let hover = crate::style::css::ElementState::HOVER;
    assert!(
        values.element_states.read().intersects(hover),
        "the sheet reads :hover"
    );
    let card = source(&doc.source_dom(), "c").unwrap();
    assert_eq!(look(&doc, "i"), (0.0, 0.0, Some(10.0)));
    assert_eq!(look(&doc, "bc").1, 1.0);
    doc.set_hovered(Some(&card)).unwrap();
    assert_eq!(look(&doc, "i"), (1.0, 0.0, Some(50.0)));
    assert_eq!(look(&doc, "bc").1, 0.0, ":not(:hover) stops holding");
    assert_eq!(look(&doc, "j"), (0.0, 0.0, Some(10.0)), "the other card");
    assert_eq!(look(&doc, "bd").1, 1.0);
    // Moving to the other card hands the state over; leaving clears it.
    let other = source(&doc.source_dom(), "j").unwrap();
    doc.set_hovered(Some(&other)).unwrap();
    assert_eq!(look(&doc, "i"), (0.0, 0.0, Some(10.0)));
    assert_eq!(look(&doc, "j"), (1.0, 0.0, Some(50.0)));
    doc.set_hovered(None).unwrap();
    assert_eq!(look(&doc, "j"), (0.0, 0.0, Some(10.0)));
    assert_eq!(look(&doc, "bd").1, 1.0);
    assert!(
        Rc::ptr_eq(&values, &doc.state.values),
        "restyled in place, not built again"
    );
}

#[test]
fn a_state_no_rule_reads_keeps_the_frame() {
    let mut doc = Document::builder(PAGE, "").build().unwrap();
    let p = source(&doc.source_dom(), "p").unwrap();
    let nodes = doc.nodes.clone();
    let focus = crate::style::css::ElementState::FOCUS;
    let report = doc.set_states(&[(p.clone(), focus)]).unwrap();
    assert!(Rc::ptr_eq(&nodes, &doc.nodes), "{report:?}");
    assert_eq!(doc.state.values.element_states.of(&p), focus);
}

#[test]
fn a_state_survives_a_rebuild_of_the_same_source() {
    let mut doc = Document::builder(PAGE, "").build().unwrap();
    let card = source(&doc.source_dom(), "c").unwrap();
    doc.set_hovered(Some(&card)).unwrap();
    // A changed `id` is read by the build: the document is built again.
    let p = source(&doc.source_dom(), "p").unwrap();
    let record = crate::document::revision::Mutation::Attribute {
        element: p,
        name: html5ever::QualName::new(None, html5ever::ns!(), "id".into()),
        value: Some("q".into()),
    };
    doc.apply(&[record], "").unwrap();
    assert_eq!(look(&doc, "i"), (1.0, 0.0, Some(50.0)));
}

#[test]
fn hover_reaches_labeled_controls_and_any_namespace() {
    let page = "<!doctype html><style>input:hover{color:#f00} mi:hover{color:#f00}\
        p:focus-within{color:#00f}</style>\
        <label for=c id=l>x</label><input id=c>\
        <math><mi id=m>y</mi></math><p id=p><a href=#x id=a>z</a></p>";
    let mut doc = Document::builder(page, "").build().unwrap();
    let dom = doc.source_dom();
    doc.set_hovered(Some(&source(&dom, "l").unwrap())).unwrap();
    assert_eq!(
        look(&doc, "c").0,
        1.0,
        "the control of a hovered label is hovered"
    );
    doc.set_hovered(Some(&source(&dom, "m").unwrap())).unwrap();
    assert_eq!(look(&doc, "c").0, 0.0);
    assert_eq!(look(&doc, "m").0, 1.0, "MathML is hovered too");
    doc.set_focused(Some(&source(&dom, "a").unwrap()), false)
        .unwrap();
    assert_eq!(
        look(&doc, "p").1,
        1.0,
        ":focus-within holds on the ancestor"
    );
}

#[test]
fn states_within_name_what_a_subtree_holds() {
    use crate::style::css::ElementState;
    let mut doc = Document::builder(PAGE, "").build().unwrap();
    let dom = doc.source_dom();
    let (c, d, i) = (
        source(&dom, "c").unwrap(),
        source(&dom, "d").unwrap(),
        source(&dom, "i").unwrap(),
    );
    assert_eq!(doc.states_within(&c), ElementState::NONE);
    doc.set_hovered(Some(&i)).unwrap();
    assert_eq!(doc.states_within(&c), ElementState::HOVER);
    assert_eq!(doc.states_within(&i), ElementState::HOVER);
    assert_eq!(
        doc.states_within(&d),
        ElementState::NONE,
        "the other card holds none"
    );
}

#[test]
fn a_removed_hovered_element_does_not_hold_the_state() {
    let mut doc = Document::builder(PAGE, "").build().unwrap();
    let dom = doc.source_dom();
    let card = source(&dom, "c").unwrap();
    doc.set_hovered(Some(&source(&dom, "i").unwrap())).unwrap();
    let body = source(&dom, "d")
        .and_then(|d| crate::dom::shadow::flat::dom_parent(&d))
        .unwrap();
    let record = crate::document::revision::Mutation::RemoveChild {
        parent: body,
        child: card.clone(),
    };
    doc.apply(&[record], "").unwrap();
    doc.set_hovered(Some(&source(&dom, "j").unwrap())).unwrap();
    assert_eq!(look(&doc, "j"), (1.0, 0.0, Some(50.0)));
    let held = doc
        .state
        .values
        .element_states
        .with(crate::style::css::ElementState::HOVER);
    assert!(
        !held.iter().any(|n| Rc::ptr_eq(n, &card)),
        "the removed card lost its state"
    );
}

#[test]
fn a_state_restyle_starts_a_transition_from_the_before_change_value() {
    let page = "<!doctype html><style>#b{color:#000;transition:1s linear}\
        #b:hover{color:#f00}</style><p id=b>x</p>";
    let mut doc = Document::builder(page, "").build().unwrap();
    doc.state
        .animation
        .set_elapsed(Some(std::time::Duration::from_secs(2)));
    let b = source(&doc.source_dom(), "b").unwrap();
    doc.set_hovered(Some(&b)).unwrap();
    let e = find(&doc.nodes, "b").expect("the box").clone();
    let frames = e.anim.clone().expect("the transition plays as frames");
    let spec = e
        .style
        .used()
        .reset_context
        .animation
        .clone()
        .expect("and a spec");
    let vcx = doc.state.values();
    let red_at = |t: f64| {
        let frame = crate::animation::frames::sample_at(&frames, &spec, t, vcx).expect("a frame");
        frame.inh.ui.color.map_or(0.0, |c| c.r)
    };
    assert_eq!(red_at(2.0), 0.0, "starts from the before-change colour");
    assert!(
        (red_at(2.5) - 0.5).abs() < 0.05,
        "half way at half the duration"
    );
    assert_eq!(
        red_at(3.5),
        1.0,
        "fills forwards with the after-change colour"
    );
    // Leaving mid-flight reverses from the colour shown now.
    doc.state
        .animation
        .set_elapsed(Some(std::time::Duration::from_millis(2500)));
    doc.set_hovered(None).unwrap();
    let e = find(&doc.nodes, "b").expect("the box").clone();
    let first = &e.anim.as_ref().expect("a reversed transition")[0].1;
    let red = first.inh.ui.color.map_or(0.0, |c| c.r);
    assert!(
        (red - 0.5).abs() < 0.05,
        "from the colour shown, not from red: {red}"
    );
}
