//! The style change event of a restyle (css-transitions-1 §3, Overview.bs
//! :780-999): a reversed transition is shortened, a transition whose
//! property is no longer listed is cancelled, `border-*-color` transitions,
//! and a restyle that also changes a box of the element starts one.

use super::states::{find, source};
use crate::document::Document;

/// The document of `page` at `seconds` on its timeline.
fn at_time(page: &str, seconds: f64) -> Document {
    let mut doc = Document::builder(page, "").build().unwrap();
    set_time(&mut doc, seconds);
    doc
}

fn set_time(doc: &mut Document, seconds: f64) {
    let elapsed = std::time::Duration::from_secs_f64(seconds);
    doc.state.animation.set_elapsed(Some(elapsed));
}

fn hover(doc: &mut Document, on: bool) {
    hover_on(doc, "b", on);
}

fn hover_on(doc: &mut Document, id: &str, on: bool) {
    let e = source(&doc.source_dom(), id).unwrap();
    doc.set_hovered(on.then_some(&e)).unwrap();
}

/// The style `#b` shows at `t` s, as its box plays.
fn shown(doc: &Document, t: f64) -> crate::style::computed::Computed {
    let e = find(&doc.nodes, "b").expect("the box");
    match (&e.anim, &e.style.used().reset_context.animation) {
        (Some(frames), Some(spec)) => {
            crate::animation::frames::sample_at(frames, spec, t, doc.state.values())
                .expect("a frame")
        }
        _ => (*e.style.computed()).clone(),
    }
}

fn red(doc: &Document, t: f64) -> f32 {
    shown(doc, t).inh.ui.color.map_or(0.0, |c| c.r)
}

#[test]
fn border_colors_transition() {
    let mut doc = at_time(
        "<!doctype html><style>#b{border:2px solid #000;transition:border-color 1s linear}\
         #b:hover{border-color:#f00}</style><p id=b>x</p>",
        2.0,
    );
    hover(&mut doc, true);
    let side = shown(&doc, 2.5).used_border_color(0);
    assert!((side.r - 0.5).abs() < 0.05, "half way: {side:?}");
    assert_eq!(shown(&doc, 3.5).used_border_color(3).r, 1.0, "the end");
}

/// Leaving a hover a quarter of the way reverses over a quarter of the
/// duration (the reversing shortening factor, Overview.bs:913-952).
#[test]
fn a_reversed_transition_is_shortened() {
    let mut doc = at_time(
        "<!doctype html><style>#b{color:#000;transition:color 1s linear}\
         #b:hover{color:#f00}</style><p id=b>x</p>",
        2.0,
    );
    hover(&mut doc, true);
    set_time(&mut doc, 2.25);
    hover(&mut doc, false);
    let e = find(&doc.nodes, "b").expect("the box");
    let spec = e
        .style
        .used()
        .reset_context
        .animation
        .clone()
        .expect("a reversed transition");
    assert!(
        (spec.seconds - 0.25).abs() < 1e-3,
        "a quarter of the duration: {}",
        spec.seconds
    );
    assert!(
        (red(&doc, 2.25) - 0.25).abs() < 0.02,
        "from the colour shown"
    );
    assert!((red(&doc, 2.375) - 0.125).abs() < 0.02, "half way back");
    assert_eq!(red(&doc, 2.5), 0.0, "back at the start");
}

/// The after-change style lists no property of the running transition: it
/// is cancelled and the after-change value shows at once (Overview.bs:857-866).
#[test]
fn a_transition_no_longer_listed_is_cancelled() {
    let mut doc = at_time(
        "<!doctype html><style>#b{color:#000}\
         #b:hover{color:#f00;transition:color 1s linear}</style><p id=b>x</p>",
        2.0,
    );
    hover(&mut doc, true);
    assert!((red(&doc, 2.5) - 0.5).abs() < 0.05, "the hover transitions");
    set_time(&mut doc, 2.5);
    hover(&mut doc, false);
    let e = find(&doc.nodes, "b").expect("the box");
    assert!(e.anim.is_none(), "no transition plays");
    assert_eq!(red(&doc, 2.5), 0.0, "black at once");
}

/// A restyle that changes a custom property too (the element's walk output
/// beside its style, `rest_change`) still starts the transition.
#[test]
fn a_restyle_that_also_changes_custom_properties_starts_a_transition() {
    let mut doc = at_time(
        "<!doctype html><style>#b{color:#000;transition:color 1s linear}\
         #b:hover{color:#f00;--x:1}</style><p id=b>x</p>",
        2.0,
    );
    hover(&mut doc, true);
    assert!(
        (red(&doc, 2.5) - 0.5).abs() < 0.05,
        "half way: {}",
        red(&doc, 2.5)
    );
}

// Not in this change: the style change event runs only for the restyle
// targets of a batch (`repaint::levels`). These record the missing cases.

/// A descendant whose inherited value changes transitions too.
#[test]
#[should_panic(expected = "an inherited change transitions")]
fn not_yet_an_inherited_change_starts_a_transition() {
    let mut doc = at_time(
        "<!doctype html><style>#p:hover{color:#f00}\
         #b{transition:color 1s linear}</style><div id=p><p id=b>x</p></div>",
        2.0,
    );
    hover_on(&mut doc, "p", true);
    let r = red(&doc, 2.5);
    assert!(
        (r - 0.5).abs() < 0.05,
        "an inherited change transitions: {r}"
    );
}

/// A batch the restyle refuses rebuilds the document (here: a restyle
/// inside a shadow host); its build starts the transition as well.
#[test]
#[should_panic(expected = "a document build transitions")]
fn not_yet_a_document_build_starts_a_transition() {
    let mut doc = at_time(
        "<!doctype html><style>#b{color:#000;transition:color 1s linear}\
         #b:hover{color:#f00}</style><div><template shadowrootmode=open>\
         <slot></slot></template><p id=b>x</p></div>",
        2.0,
    );
    hover(&mut doc, true);
    let r = red(&doc, 2.5);
    assert!((r - 0.5).abs() < 0.05, "a document build transitions: {r}");
}

/// A transition of paint-only values plays at paint by the clock: the box
/// keeps its layout (M4).
#[test]
#[should_panic(expected = "a paint-only transition keeps the layout")]
fn not_yet_a_paint_only_transition_keeps_the_box_layout() {
    let mut doc = at_time(
        "<!doctype html><style>#b{color:#000;transition:color 1s linear}\
         #b:hover{color:#f00}</style><p id=b>x</p>",
        2.0,
    );
    let layout = |doc: &Document| {
        let boxes = doc.state.boxes.borrow();
        let key = find(&doc.nodes, "b").expect("the box").node_id;
        boxes
            .epochs(boxes.box_of(key).expect("a box"))
            .expect("live")
            .layout
    };
    let before = layout(&doc);
    hover(&mut doc, true);
    assert_eq!(
        layout(&doc),
        before,
        "a paint-only transition keeps the layout"
    );
}
