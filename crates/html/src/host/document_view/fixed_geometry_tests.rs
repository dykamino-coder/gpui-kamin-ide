//! Fixed geometry (spd1 DESIGN-STRUCT, step 1a): a page with a float in a
//! band host, multicol, an absolutely positioned box and a paragraph with
//! atoms is recorded at one scroll position (`gpui::SolvedMode::Record`). A
//! fresh window of the same page at another scroll position is served from
//! that record: it makes no layout node, runs no measure, misses no read,
//! and places the quads a fresh layout at that position places.

use super::paint_compare::placed_quads;
use super::tests::frame;
use super::*;
use gpui::{SolvedLayout, SolvedMode, TestAppContext, size};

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
    quads: Vec<(String, f32, f32)>,
    work: gpui::LayoutWork,
}

/// The first frames of a fresh window of `html` opened at `y` in `mode`.
fn paint_at(cx: &TestAppContext, html: &str, y: f32, mode: Option<SolvedMode>) -> Painted {
    let mut app = cx.clone();
    let before = gpui::layout_work();
    // The window draws when it opens: the mode and the scroll are set first.
    let (_view, cx) = app.add_window_view(|window, cx| {
        window.set_solved_layout(mode);
        let document = Document::builder(html, "").build_for_view(true).unwrap();
        // The record holds the whole page: band hosts build every kid.
        document.band_work().build_all.set(true);
        document.set_root_scroll_offset((0., y));
        let view = DocumentView::new(document, size(px(400.), px(300.)), window, cx);
        view.focus.focus(window, cx);
        view
    });
    cx.update(|_, cx| cx.set_global(gpui::AnimationElapsedTime(std::time::Duration::ZERO)));
    frame(cx);
    frame(cx);
    let work = gpui::layout_work().since(&before);
    let quads = placed_quads(cx);
    cx.update(|window, _| window.set_solved_layout(None));
    Painted { quads, work }
}

#[gpui::test]
fn a_frame_from_recorded_geometry_places_the_quads_of_a_fresh_layout(cx: &mut TestAppContext) {
    let html = page();
    let record = SolvedLayout::default();
    let recorded = paint_at(cx, &html, 0., Some(SolvedMode::Record(record.clone())));
    let fresh = paint_at(cx, &html, 700., None);
    let again = paint_at(cx, &html, 700., None);
    gpui::take_solved_misses();
    let served = paint_at(cx, &html, 700., Some(SolvedMode::Serve(record.clone())));
    eprintln!("first misses: {:#?}", gpui::take_solved_misses());
    eprintln!(
        "record {record:?}: {} B tables, {} B per node entry; recorded {:?}; fresh {:?}; served {:?}",
        record.table_bytes(),
        SolvedLayout::NODE_ENTRY_BYTES,
        recorded.work,
        fresh.work,
        served.work,
    );
    assert!(
        recorded.work.measures_performed > 0,
        "the recording laid the page out"
    );
    assert_eq!(fresh.quads, again.quads, "two fresh layouts place alike");
    assert_ne!(recorded.quads, fresh.quads, "the scroll moved the page");
    let w = served.work;
    assert_eq!(w.solved_misses, 0, "every read found its record: {w:?}");
    assert_eq!(
        w.measures_performed + w.measures_probed,
        0,
        "nothing measured: {w:?}"
    );
    assert_eq!(w.nodes_created, 0, "no layout node made: {w:?}");
    assert_eq!(w.layouts, 0, "nothing laid out: {w:?}");
    let first = (0..fresh.quads.len().max(served.quads.len()))
        .find(|&i| fresh.quads.get(i) != served.quads.get(i));
    assert!(
        first.is_none(),
        "the quads differ at {first:?} of {}/{}: fresh {:?} served {:?}",
        fresh.quads.len(),
        served.quads.len(),
        first.and_then(|i| fresh.quads.get(i)),
        first.and_then(|i| served.quads.get(i))
    );
}
