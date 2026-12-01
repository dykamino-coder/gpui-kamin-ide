//! Owner-walk regressions run in ordinary workspace tests, without a profiler feature.

use super::*;
use crate::host::document_view::DocumentView;
use gpui::{
    Context, Entity, IntoElement, Render, TestAppContext, VisualTestContext, Window, px, size,
};

struct Host(Entity<DocumentView>);

impl Render for Host {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        self.0.clone()
    }
}

fn draw(cx: &mut VisualTestContext) {
    cx.update(|window, cx| {
        window.refresh();
        window.draw(cx).clear(cx);
    });
}

#[gpui::test]
fn redraws_do_not_walk_owners_and_explicit_snapshots_follow_mutations(cx: &mut TestAppContext) {
    let (_one, reader) = crate::why::test_reader();
    drop(reader);
    let mut report = Report::new();
    let (host, cx) = cx.add_window_view(|window, cx| {
        Host(
            DocumentView::open(
                &mut Document::builder("<main>before</main>", ""),
                size(px(400.), px(300.)),
                window,
                cx,
            )
            .unwrap(),
        )
    });
    let page = cx.update(|_, cx| host.read(cx).0.clone());
    cx.update(|window, cx| {
        report.sample_memory("open", page.read(cx).document(), window, cx, None);
    });
    for _ in 0..3 {
        let watch = cx.update(|_, cx| report.watch(page.read(cx).document()));
        draw(cx);
        cx.update(|_, cx| {
            report
                .record(watch, page.read(cx).document(), false, json!({}))
                .unwrap();
        });
    }
    let before = report.to_json();
    assert_eq!(before["memory_samples"].as_array().unwrap().len(), 1);
    assert_eq!(before["frames"].as_array().unwrap().len(), 3);
    #[cfg(feature = "heap-report")]
    assert_eq!(before["owner_walks"], 1, "redraws walked owners");
    for frame in before["frames"].as_array().unwrap() {
        assert_eq!(frame["memory"]["sample_id"], 1);
        assert_eq!(frame["memory"]["sampled"], false);
        assert_eq!(frame["phases_ms"]["journal_memory"], 0.);
        assert!(frame["memory"].get("owners").is_none());
    }
    cx.update(|window, cx| {
        page.update(cx, |page, cx| {
            page.document_mut()
                .update(&format!("<main>{}</main>", "<p>new</p>".repeat(100)), "")
                .unwrap();
            cx.notify();
        });
        report.sample_memory("request", page.read(cx).document(), window, cx, None);
    });
    let watch = cx.update(|_, cx| report.watch(page.read(cx).document()));
    draw(cx);
    cx.update(|_, cx| {
        report
            .record(watch, page.read(cx).document(), false, json!({}))
            .unwrap();
    });
    let after = report.to_json();
    assert_eq!(after["memory_samples"].as_array().unwrap().len(), 2);
    assert_eq!(after["frames"][3]["memory"]["sample_id"], 2);
    #[cfg(feature = "heap-report")]
    {
        assert_eq!(after["owner_walks"], 2, "mutation redraw walked owners");
        assert_eq!(after["memory_samples"][1]["owner_walks"], 1);
        assert_ne!(
            before["memory_samples"][0]["owners"]["dom/nodes"],
            after["memory_samples"][1]["owners"]["dom/nodes"]
        );
    }
}

/// A built frame tells what its layout did (`layout_engine`): the nodes it
/// made or claimed, its measures and Taffy cache answers, and its times.
#[gpui::test]
fn a_built_frame_records_the_work_of_its_layout(cx: &mut TestAppContext) {
    let (_one, reader) = crate::why::test_reader();
    drop(reader);
    let mut report = Report::new();
    let (host, cx) = cx.add_window_view(|window, cx| {
        let page = format!("<main>{}</main>", "<p>new text</p>".repeat(20));
        let mut doc = Document::builder(&page, "");
        Host(DocumentView::open(&mut doc, size(px(400.), px(300.)), window, cx).unwrap())
    });
    let page = cx.update(|_, cx| host.read(cx).0.clone());
    // An edit lays the document out again; the sample spans its draws.
    let watch = cx.update(|_, cx| report.watch(page.read(cx).document()));
    cx.update(|_, cx| {
        page.update(cx, |page, cx| {
            let edited = format!("<main>{}</main>", "<p>other words</p>".repeat(30));
            page.document_mut().update(&edited, "").unwrap();
            cx.notify();
        })
    });
    for _ in 0..3 {
        draw(cx);
    }
    cx.update(|_, cx| {
        report
            .record(watch, page.read(cx).document(), false, json!({}))
            .unwrap();
    });
    let work = &report.to_json()["frames"][0]["layout_engine"];
    let made = work["nodes_created"].as_u64().unwrap() + work["nodes_claimed"].as_u64().unwrap();
    assert!(made >= 20, "{work}");
    assert!(work["layouts"].as_u64().unwrap() >= 1, "{work}");
    assert!(work["measures_performed"].as_u64().unwrap() >= 20, "{work}");
    assert!(
        work["layout_ms"].as_f64().unwrap() > 0.,
        "timed while a report lives: {work}"
    );
    let lookups = [
        "cache_leaf_hits",
        "cache_leaf_misses",
        "cache_parent_hits",
        "cache_parent_misses",
    ];
    assert!(
        lookups
            .iter()
            .map(|k| work[k].as_u64().unwrap())
            .sum::<u64>()
            > 0,
        "{work}"
    );
}

#[test]
fn the_block_counters_name_only_what_a_frame_moved() {
    let before = [("tracked", 4), ("recorded", 2), ("skipped", 0)];
    let after = [("tracked", 10), ("recorded", 2), ("skipped", 7)];
    assert_eq!(
        blocks(&before, &after),
        serde_json::json!({ "tracked": 6, "skipped": 7 })
    );
}
