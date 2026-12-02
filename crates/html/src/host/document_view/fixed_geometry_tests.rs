//! The prototype of fixed geometry (spd1 DESIGN-STRUCT, step 0, risk R1): a
//! page with a float in a band host, multicol, an absolutely positioned box
//! and a paragraph with atoms is laid out with no culling (an interest past
//! the whole document) and its solved layouts recorded at one scroll
//! position (`gpui::FixedTape`). A fresh window of the same page at another
//! scroll position takes those layouts without solving or measuring; what it
//! paints must equal what a fresh layout at that position paints.

use super::tests::frame;
use super::*;
use gpui::{Bounds, FixedTape, ScaledPixels, TestAppContext, size};

/// A float in a band host beside paragraphs, two columns, an absolutely
/// positioned box and a paragraph with inline-block atoms, then enough of
/// them again for the page to scroll past several windows.
fn page() -> String {
    let words: String = (0..30).map(|i| format!("word{i} ")).collect();
    let atom = "<span style='display:inline-block;width:30px;height:12px;background:#36c'></span>";
    let part = |i: usize| {
        format!(
            "<div style='float:right;width:120px;height:90px;background:#9c9'>float {i}</div>\
             <p>beside the float {i} {words}</p>\
             <div style='columns:2;column-gap:10px'><p>col {i} {words}</p><p>{words}</p></div>\
             <div style='position:relative;height:40px'>\
             <div style='position:absolute;top:10px;left:20px;width:50px;height:20px;background:#c33'></div></div>\
             <p>atoms {i} {atom} {words} {atom} end</p>"
        )
    };
    let body: String = (0..6).map(part).collect();
    format!("<body style='margin:0;width:380px'>{body}</body>")
}

struct Painted {
    sequence: Vec<(String, Bounds<ScaledPixels>)>,
    measures: u64,
    nodes: u64,
    tape: Option<FixedTape>,
}

/// The first frames of a fresh window of `html` opened at `y` with `tape`.
fn paint_at(cx: &TestAppContext, html: &str, y: f32, tape: Option<FixedTape>) -> Painted {
    let mut app = cx.clone();
    let work = gpui::layout_work();
    // The window draws when it opens: the tape and the scroll are set first.
    let (_view, cx) = app.add_window_view(|window, cx| {
        window.set_fixed_tape(tape);
        let document = Document::builder(html, "").build_for_view(true).unwrap();
        document.set_root_scroll_offset((0., y));
        let view = DocumentView::new(document, size(px(400.), px(300.)), window, cx);
        view.focus.focus(window, cx);
        view
    });
    cx.update(|_, cx| cx.set_global(gpui::AnimationElapsedTime(std::time::Duration::ZERO)));
    frame(cx);
    frame(cx);
    let work = gpui::layout_work().since(&work);
    let (sequence, tape) =
        cx.update(|window, _| (window.painted_sequence(), window.set_fixed_tape(None)));
    Painted {
        sequence,
        measures: work.measures_performed + work.measures_probed,
        nodes: work.nodes_created,
        tape,
    }
}

/// Geometry with the measured leaves' outputs (a text leaf's shaped lines).
/// Step 0 finding: not yet — a band host's measure makes its plan (band_flow
/// probe.rs:74-88, kept in cache.rs:46-49); a replayed request runs no
/// measure, so prepaint probes again: new compute requests, the tape misses.
#[gpui::test]
#[ignore = "step 0 finding: derived plans (band_flow) must come with the geometry"]
fn a_frame_from_recorded_geometry_paints_as_a_fresh_layout(cx: &mut TestAppContext) {
    from_recorded_geometry(cx, true);
}

/// Geometry alone: a text leaf paints the lines its measure shaped, so a
/// frame that measures nothing has none to paint.
#[gpui::test]
#[ignore = "step 0 finding: measured leaves need their outputs with the geometry"]
fn a_frame_from_geometry_alone_paints_as_a_fresh_layout(cx: &mut TestAppContext) {
    from_recorded_geometry(cx, false);
}

fn from_recorded_geometry(cx: &mut TestAppContext, outputs: bool) {
    kamin_layout::interactive::scroll_animation::set_bench_interest(1.0e6);
    let html = page();
    let recorded = paint_at(cx, &html, 0., Some(FixedTape::record(outputs)));
    eprintln!(
        "recorded: nodes {} measures {}",
        recorded.nodes, recorded.measures
    );
    let fresh = paint_at(cx, &html, 700., Some(FixedTape::record(false)));
    eprintln!(
        "fresh at 700: {} requests",
        fresh.tape.as_ref().map_or(0, |t| t.requests())
    );
    let again = paint_at(cx, &html, 700., None);
    let tape = recorded
        .tape
        .expect("the window keeps its tape")
        .into_replay();
    let requests = tape.requests();
    let fixed = paint_at(cx, &html, 700., Some(tape));
    kamin_layout::interactive::scroll_animation::set_bench_interest(0.);
    let tape = fixed.tape.expect("the window keeps its tape");
    eprintln!(
        "fixed geometry (outputs {outputs}): recorded nodes {} primitives {}; {requests} requests recorded, {} replayed, {} missed, {} leaves inherited; measures fresh {} fixed {}; nodes fresh {} fixed {}; primitives fresh {} fixed {}",
        recorded.nodes,
        recorded.sequence.len(),
        tape.replayed,
        tape.misses,
        tape.inherited,
        fresh.measures,
        fixed.measures,
        fresh.nodes,
        fixed.nodes,
        fresh.sequence.len(),
        fixed.sequence.len()
    );
    eprintln!("first miss: {:?}", tape.first_miss);
    assert!(recorded.measures > 0, "the recorded pass laid the page out");
    assert_eq!(
        fresh.sequence, again.sequence,
        "two fresh layouts paint alike"
    );
    assert_eq!(tape.misses, 0, "every compute request found its recording");
    assert_eq!(
        fixed.measures, 0,
        "a frame from recorded geometry measures nothing"
    );
    let first = (0..fresh.sequence.len().max(fixed.sequence.len()))
        .find(|&i| fresh.sequence.get(i) != fixed.sequence.get(i));
    assert!(
        first.is_none(),
        "the paint differs at primitive {first:?}: fresh {:?} fixed {:?}",
        first.and_then(|i| fresh.sequence.get(i)),
        first.and_then(|i| fixed.sequence.get(i))
    );
}
