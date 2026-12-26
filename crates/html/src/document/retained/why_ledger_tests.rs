//! The rebuild ledger in a window: every draw that built its frame names its
//! work with a reason, whatever path built it (a text edit, a width change,
//! a flipped `@media` query, a running animation), and the work of one draw
//! is not given to another.

use super::tests::{View, frame, open_document};
use crate::Document;
use gpui::{Entity, TestAppContext, VisualTestContext};
use kamin_style::journal::{Rebuilds, take_rebuilds};

const PAGE: &str = "<!doctype html><style>body{margin:0}p{margin:4px}\
    @media (max-width:350px){p{font-size:30px}}</style>\
    <p id=t>some text</p><div style='width:40px;height:40px;background:blue'></div>";

/// Run `step` on the view, draw, and check every built draw of the ledger.
fn built_draws_name_their_work(
    view: &Entity<View>,
    cx: &mut VisualTestContext,
    what: &str,
    step: impl FnOnce(&mut View),
) -> Rebuilds {
    frame(cx);
    take_rebuilds();
    cx.update(|_, app| view.update(app, |v, _| step(v)));
    frame(cx);
    frame(cx);
    let r = take_rebuilds();
    let mut seen = 0;
    for d in r.draws.iter().filter(|d| d.built) {
        seen += 1;
        let work: u64 = d.records[..3].iter().sum();
        assert!(
            work > 0,
            "{what}: draw {} built with no record: {r:#?}",
            d.draw
        );
        let own = r.entries.iter().filter(|e| e.draw == d.draw);
        assert!(own.clone().all(|e| !e.reason.is_empty()), "{what}: {r:#?}");
    }
    // The two draws after the step are the ledger's draws, one built at least.
    assert_eq!(r.draws.len(), 2, "{what}: {r:#?}");
    assert!(seen >= 1, "{what}: the step builds a frame: {r:#?}");
    // A replayed draw carries no rebuild of boxes.
    for d in r.draws.iter().filter(|d| !d.built) {
        assert_eq!(
            d.records[2], 0,
            "{what}: replayed draw {} built: {r:#?}",
            d.draw
        );
    }
    r
}

#[gpui::test]
fn every_built_draw_names_its_work(cx: &mut TestAppContext) {
    let (_one, _reader) = crate::why::test_reader();
    let (view, cx) = open_document(cx, Document::builder(PAGE, "").build().unwrap());
    let edited = PAGE.replace("some text", "other words");
    let r = built_draws_name_their_work(&view, cx, "text edit", |v| {
        v.doc.update(&edited, "").unwrap();
    });
    assert!(
        r.entries
            .iter()
            .any(|e| e.reason == "text_patch" || e.source == "markup")
    );
    built_draws_name_their_work(&view, cx, "width", |v| v.viewport = (380., 300.));
    let r = built_draws_name_their_work(&view, cx, "@media", |v| {
        v.viewport = (300., 300.);
        v.doc.set_viewport((300., 300.)).unwrap();
    });
    assert!(r.entries.iter().any(|e| e.source == "media"), "{r:#?}");
}

#[gpui::test]
fn a_new_width_names_the_viewport_and_counts_the_layout(cx: &mut TestAppContext) {
    let (_one, _reader) = crate::why::test_reader();
    let page = "<!doctype html><p>some text</p><div style='width:50%;height:9px'></div>";
    let (view, cx) = open_document(cx, Document::builder(page, "").build().unwrap());
    let r = built_draws_name_their_work(&view, cx, "width", |v| v.viewport = (381., 300.));
    let built = r.draws.iter().find(|d| d.built).expect("a built draw");
    let own: Vec<_> = r.entries.iter().filter(|e| e.draw == built.draw).collect();
    assert!(
        own.iter().all(|e| e.reason != "unattributed"),
        "the width explains the draw: {r:#?}"
    );
    let layout = own
        .iter()
        .find(|e| e.work == kamin_style::journal::Work::Layout);
    let layout = layout.unwrap_or_else(|| panic!("a layout record: {r:#?}"));
    assert_eq!((layout.source, layout.reason), ("viewport", "host_input"));
    let nodes = view.read_with(cx, |v, _| v.doc.node_count()) as u64;
    assert_eq!(layout.nodes, nodes, "{r:#?}");
    assert!(layout.detail.contains("381"), "{r:#?}");
}

#[gpui::test]
fn a_draw_laid_out_again_names_the_input_gpui_saw_change(cx: &mut TestAppContext) {
    let (_one, _reader) = crate::why::test_reader();
    let page = "<!doctype html><style>.c{container-type:inline-size;width:50%}\
        @container (min-width:150px){p{font-size:30px}}</style><div class=c><p>text</p></div>";
    take_rebuilds();
    let (_view, cx) = open_document(cx, Document::builder(page, "").build().unwrap());
    frame(cx);
    let calls = take_rebuilds().layout_calls;
    let retry = calls.iter().find(|c| c.call == 2);
    let retry =
        retry.unwrap_or_else(|| panic!("the container lays the draw out again: {calls:#?}"));
    assert!(
        retry.initiator.starts_with("layout_retry at ")
            && retry.initiator.contains("container_units.rs"),
        "{calls:#?}"
    );
    assert!(calls.iter().any(|c| c.call == 1 && c.draw == retry.draw));
}

#[gpui::test]
fn an_animated_draw_names_its_work(cx: &mut TestAppContext) {
    let (_one, _reader) = crate::why::test_reader();
    let page = "<!doctype html><style>@keyframes w{from{width:10px}to{width:90px}}\
        div{height:10px;background:red;animation:w 10s linear infinite}</style><div></div>";
    let (view, cx) = open_document(cx, Document::builder(page, "").build().unwrap());
    built_draws_name_their_work(&view, cx, "animation", |_| {
        std::thread::sleep(std::time::Duration::from_millis(30));
    });
}
