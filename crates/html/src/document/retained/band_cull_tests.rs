//! Kids of a band host far from the screen are not built (`band_flow::cull`,
//! counted per document, not speed):
//! after an early float the rest of a container is the host's tail, and every
//! frame, cold or after a width change, equals one that builds every kid.

use super::super::Document;
use super::kept_plan_tests::resize;
use super::tests::{View, frame, open, open_document};
use gpui::{Entity, TestAppContext, VisualTestContext};

fn quads(cx: &mut VisualTestContext) -> Vec<String> {
    cx.update(|window, _| {
        let quads = window.painted_quads().into_iter();
        quads
            .map(|q| format!("{:?} {:?}", q.bounds, q.background))
            .collect()
    })
}

/// A document whose band hosts build every kid from its first frame.
pub(super) fn open_whole<'a>(
    cx: &'a mut TestAppContext,
    page: &str,
) -> (Entity<View>, &'a mut VisualTestContext) {
    let doc = Document::builder(page, "").build().unwrap();
    doc.reuse.band_plans.work.build_all.set(true);
    open_document(cx, doc)
}

/// The quads of a document that builds every kid, at `width`.
fn reference(cx: &mut VisualTestContext, page: &str, width: f32) -> Vec<String> {
    let (view, fcx) = open_whole(cx, page);
    resize(&view, fcx, width);
    quads(fcx)
}

/// Kids the document of `view` skipped so far (counter, not speed).
fn culled(view: &Entity<View>, cx: &mut VisualTestContext) -> u64 {
    cx.update(|_, cx| view.read(cx).doc.reuse.band_plans.work.culled.get())
}

/// A float opens `main`; the 300 paragraphs after it are the host's tail,
/// about 30 of them within a viewport side of the 400x300 screen.
/// `shift` moves the flow up, so that kids lie above the screen too.
fn page(shift: u32) -> String {
    let text = "alpha beta gamma delta ".repeat(12);
    let rows: String = (0..300)
        .map(|i| format!("<p style='margin:0 0 3px;background:#eee'>{i} {text}</p>"))
        .collect();
    format!(
        "<body style='margin:0;margin-top:-{shift}px'><main style='padding:2px'>\
         <div style='float:right;width:40px;height:20px;background:#c33'></div>{rows}</main></body>"
    )
}

#[gpui::test]
fn a_cold_frame_builds_only_the_kids_near_the_screen(cx: &mut TestAppContext) {
    let page = page(6000);
    let (view, vcx) = open(cx, &page);
    frame(vcx);
    let culled = culled(&view, vcx);
    let kept = quads(vcx);
    assert!(culled > 250, "far kids were built: {culled} culled");
    let all = reference(vcx, &page, 400.);
    assert_eq!(kept, all, "cold frame");
}

#[gpui::test]
fn width_changes_build_only_the_kids_near_the_screen(cx: &mut TestAppContext) {
    let page = page(6000);
    let (view, cx) = open(cx, &page);
    frame(cx);
    for width in [401., 400., 397., 400.] {
        let before = culled(&view, cx);
        resize(&view, cx, width);
        let culled = culled(&view, cx) - before;
        let kept = quads(cx);
        assert!(culled > 250, "width {width}: {culled} culled");
        let all = reference(cx, &page, width);
        assert_eq!(kept, all, "width {width}");
    }
}

#[gpui::test]
fn a_host_on_the_screen_paints_as_a_full_build(cx: &mut TestAppContext) {
    // No shift: the first kids are on the screen, the rest below it.
    let page = page(0);
    let (view, cx) = open(cx, &page);
    frame(cx);
    for width in [401., 400.] {
        resize(&view, cx, width);
        let kept = quads(cx);
        assert_eq!(kept, reference(cx, &page, width), "width {width}");
    }
}

fn edit_page(edit: &str, shift: u32, nested: bool) -> String {
    let rows: String = (0..120)
        .map(|i| {
            let class = if i == 100 { edit } else { "" };
            let (parent, child) = if nested { ("", class) } else { (class, "") };
            format!("<p class='{parent}'><span class='{child}'>{i} alpha</span></p>")
        })
        .collect();
    format!(
        "<!doctype html><style>body{{margin:0;margin-top:-{shift}px}}\
         p{{height:20px;margin:0;background:#eee}} .edited{{background:#f00}}\
         </style><body><main><div style='float:right;width:40px;height:20px'></div>\
         {rows}</main></body>"
    )
}

#[gpui::test]
fn paint_edits_of_band_culled_subtrees_replay_and_survive_reveal(cx: &mut TestAppContext) {
    use super::box_repaint_tests::{frames, quads};
    use super::reuse_tests::{settled, update};

    for nested in [false, true] {
        let original = edit_page("", 0, nested);
        let (view, vcx) = settled(cx, &original, &edit_page("warm", 0, nested));
        vcx.simulate_resize(gpui::size(gpui::px(400.), gpui::px(300.)));
        frame(vcx);
        update(&view, vcx, &original);
        let before = frames(&view, vcx);
        let skipped = culled(&view, vcx);
        assert!(skipped > 0, "fixture did not cull its tail: {skipped}");
        let scene = quads(vcx);
        update(&view, vcx, &edit_page("edited", 0, nested));
        assert_eq!(
            frames(&view, vcx),
            (before.0, before.1 + 1),
            "nested={nested}"
        );
        assert_eq!(culled(&view, vcx), skipped, "edit rebuilt culled children");
        assert_eq!(
            quads(vcx),
            scene,
            "offscreen paint changed the visible scene"
        );
        update(&view, vcx, &original);
        update(&view, vcx, &edit_page("edited", 0, nested));
        assert_eq!(frames(&view, vcx), (before.0, before.1 + 3));

        let revealed = edit_page("edited", 1900, nested);
        update(&view, vcx, &revealed);
        let kept = quads(vcx);
        let (_, fresh) = open_whole(vcx, &revealed);
        fresh.simulate_resize(gpui::size(gpui::px(400.), gpui::px(300.)));
        frame(fresh);
        assert_eq!(kept, quads(fresh), "revealed edit, nested={nested}");
        let (_, unedited) = open_whole(fresh, &edit_page("", 1900, nested));
        unedited.simulate_resize(gpui::size(gpui::px(400.), gpui::px(300.)));
        frame(unedited);
        assert_ne!(kept, quads(unedited), "revealed edit was not observable");
    }
}

#[gpui::test]
fn layout_edits_of_band_culled_children_still_rebuild(cx: &mut TestAppContext) {
    use super::box_repaint_tests::{frames, quads};
    use super::reuse_tests::{settled, update};

    let page = |edit| edit_page(edit, 0, false).replace("background:#f00", "height:40px");
    let original = page("");
    let (view, vcx) = settled(cx, &original, &page("warm"));
    vcx.simulate_resize(gpui::size(gpui::px(400.), gpui::px(300.)));
    frame(vcx);
    update(&view, vcx, &original);
    assert!(culled(&view, vcx) > 0);
    update(&view, vcx, &page("edited"));
    assert_eq!(
        frames(&view, vcx).1,
        0,
        "layout damage replayed the old frame"
    );
    vcx.simulate_resize(gpui::size(gpui::px(400.), gpui::px(2600.)));
    frame(vcx);
    let kept = quads(vcx);
    let (_, fresh) = open_whole(vcx, &page("edited"));
    fresh.simulate_resize(gpui::size(gpui::px(400.), gpui::px(2600.)));
    frame(fresh);
    assert_eq!(kept, quads(fresh), "layout edit after growing the window");
}
