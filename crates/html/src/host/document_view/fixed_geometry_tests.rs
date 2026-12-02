//! Fixed geometry (spd1 DESIGN-STRUCT, step 1a): a page with a float in a
//! band host, multicol, an absolutely positioned box and a paragraph with
//! atoms is recorded at one scroll position (`gpui::SolvedMode::Record`).
//! Served from that record at another position, a frame makes no layout
//! node, runs no measure, misses no read, and draws the primitive sequence
//! (text, paths and paint order included) of a fresh layout at that place:
//! in a fresh window (cold document caches) and in the recording window
//! itself after the recorded frame (warm caches: kept paragraphs, scroll
//! replay, the paragraph line cache).
//!
//! Every window sets `build_all` on its band hosts, so the record holds the
//! whole page. A product frame builds only the kids near the viewport; for
//! step 1a, where the test owns the record, the whole page is the record.

use super::fixed_tests::root;
use super::tests::frame;
use super::*;
use crate::test_glyphs::GlyphTextSystem;
use gpui::{SolvedLayout, SolvedMode, TestAppContext, VisualTestContext, point, size};
use std::sync::Arc;

type Sequence = Vec<(String, gpui::Bounds<gpui::ScaledPixels>)>;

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
    sequence: Sequence,
    work: gpui::LayoutWork,
}

/// A fresh window of `html` opened at `y` in `mode`: the window draws when it
/// opens, so the mode and the scroll are set first.
fn open<'a>(
    app: &'a mut TestAppContext,
    html: &str,
    y: f32,
    mode: Option<SolvedMode>,
) -> (Entity<DocumentView>, &'a mut VisualTestContext) {
    let (view, cx) = app.add_window_view(|window, cx| {
        window.set_solved_layout(mode);
        let document = Document::builder(html, "").build_for_view(true).unwrap();
        document.band_work().build_all.set(true);
        document.set_root_scroll_offset((0., y));
        let view = DocumentView::new(document, size(px(400.), px(300.)), window, cx);
        view.focus.focus(window, cx);
        view
    });
    cx.update(|_, cx| cx.set_global(gpui::AnimationElapsedTime(std::time::Duration::ZERO)));
    (view, cx)
}

/// Two frames of the window, the layout work since `before` and the frame's
/// primitives in draw order.
fn paint(cx: &mut VisualTestContext, before: gpui::LayoutWork) -> Painted {
    frame(cx);
    frame(cx);
    let work = gpui::layout_work().since(&before);
    let sequence = cx.update(|window, _| window.painted_sequence());
    Painted { sequence, work }
}

/// A fresh window opened at `y` in `mode`, painted, then out of the mode.
fn paint_at(cx: &TestAppContext, html: &str, y: f32, mode: Option<SolvedMode>) -> Painted {
    let mut app = cx.clone();
    let before = gpui::layout_work();
    let (_view, vcx) = open(&mut app, html, y, mode);
    let painted = paint(vcx, before);
    vcx.update(|window, _| window.set_solved_layout(None));
    painted
}

/// Scroll the window of `view` to `y` and paint it.
fn scroll_to(view: &Entity<DocumentView>, cx: &mut VisualTestContext, y: f32) -> Painted {
    root(view, cx).set_offset(point(px(0.), px(-y)));
    paint(cx, gpui::layout_work())
}

/// Fails at the first primitive the two sequences draw differently.
fn same(a: &Sequence, b: &Sequence, what: &str) {
    let kinds = |s: &Sequence, kind: &str| s.iter().filter(|p| p.0.starts_with(kind)).count();
    assert!(
        kinds(a, "glyph ") + kinds(a, "subpixel ") > 0 && kinds(a, "quad ") > 0,
        "{what}: the frame draws text and boxes ({} primitives: {:?})",
        a.len(),
        a.iter()
            .map(|p| p.0.chars().take(160).collect::<String>())
            .collect::<Vec<_>>()
    );
    let first = (0..a.len().max(b.len())).find(|&i| a.get(i) != b.get(i));
    assert!(
        first.is_none(),
        "{what}: the sequences differ at {first:?} of {}/{}: {:?} vs {:?}",
        a.len(),
        b.len(),
        first.and_then(|i| a.get(i)),
        first.and_then(|i| b.get(i))
    );
}

fn laid_out_nothing(w: &gpui::LayoutWork, what: &str) {
    assert_eq!(
        w.solved_misses, 0,
        "{what}: every read found its record: {w:?}"
    );
    assert_eq!(
        w.measures_performed + w.measures_probed,
        0,
        "{what}: nothing measured: {w:?}"
    );
    assert_eq!(w.nodes_created, 0, "{what}: no layout node made: {w:?}");
    assert_eq!(w.layouts, 0, "{what}: nothing laid out: {w:?}");
    assert!(
        w.solved_hits > 0,
        "{what}: the frame was built from the record: {w:?}"
    );
}

#[gpui::test]
fn a_frame_from_recorded_geometry_draws_the_sequence_of_a_fresh_layout(cx: &mut TestAppContext) {
    // The default test text system rasterizes no glyph: text would not be
    // compared at all.
    let glyphs = TestAppContext::build_with_text_system(
        cx.dispatcher.clone(),
        None,
        Arc::new(GlyphTextSystem),
    );
    let cx = &glyphs;
    let html = page();
    let record = SolvedLayout::default();

    // The recording window, then the same window served after a scroll.
    let mut recording_app = cx.clone();
    let before = gpui::layout_work();
    let (recording, rcx) = open(
        &mut recording_app,
        &html,
        0.,
        Some(SolvedMode::Record(record.clone())),
    );
    let recorded = paint(rcx, before);
    rcx.update(|window, _| window.set_solved_layout(Some(SolvedMode::Serve(record.clone()))));
    gpui::take_solved_misses();
    let warm = scroll_to(&recording, rcx, 700.);
    let warm_misses = gpui::take_solved_misses();
    rcx.update(|window, _| window.set_solved_layout(None));

    // A window that never had a mode, painted the same way.
    let mut plain_app = cx.clone();
    let (plain, pcx) = open(&mut plain_app, &html, 0., None);
    let plain_top = paint(pcx, gpui::layout_work());
    let plain_scrolled = scroll_to(&plain, pcx, 700.);

    let fresh = paint_at(cx, &html, 700., None);
    let again = paint_at(cx, &html, 700., None);
    let cold = paint_at(cx, &html, 700., Some(SolvedMode::Serve(record.clone())));
    let cold_misses = gpui::take_solved_misses();
    eprintln!(
        "record {record:?}: {} B tables, {} B per node entry; recorded {:?}; fresh {:?}; \
         warm served {:?}; cold served {:?}; primitives {}; misses warm {warm_misses:#?} cold {cold_misses:#?}",
        record.table_bytes(),
        SolvedLayout::NODE_ENTRY_BYTES,
        recorded.work,
        fresh.work,
        warm.work,
        cold.work,
        fresh.sequence.len(),
    );
    assert!(
        recorded.work.measures_performed > 0,
        "the recording laid the page out"
    );
    same(&fresh.sequence, &again.sequence, "two fresh layouts");
    assert_ne!(
        recorded.sequence, fresh.sequence,
        "the scroll moved the page"
    );
    same(
        &plain_top.sequence,
        &recorded.sequence,
        "a recorded frame draws as a plain one",
    );
    laid_out_nothing(&cold.work, "served in a fresh window");
    same(&fresh.sequence, &cold.sequence, "served in a fresh window");
    laid_out_nothing(&warm.work, "served in the recording window");
    same(
        &plain_scrolled.sequence,
        &warm.sequence,
        "served in the recording window",
    );
}
