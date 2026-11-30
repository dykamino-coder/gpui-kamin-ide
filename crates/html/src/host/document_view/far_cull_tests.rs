//! Far subtrees are skipped by one rule wherever they are painted
//! (`layout::far_cull`, `gpui::Window::far_subtree`): under a transform the
//! subtree's layout rect is tested by its window image, and a box placed
//! against a containing block inside the subtree keeps to it. Each frame
//! paints as a document that draws every subtree (a count, not speed).

use super::*;
use gpui::{
    Entity, ScrollDelta, ScrollWheelEvent, TestAppContext, VisualTestContext, point, px, size,
};

fn open_with<'a>(
    cx: &'a mut TestAppContext,
    html: &str,
    draw_all: bool,
) -> (Entity<DocumentView>, &'a mut VisualTestContext) {
    let (view, cx) = cx.add_window_view(|window, cx| {
        let document = Document::builder(html, "").build_for_view(true).unwrap();
        document.state_rc().far.draw_all.set(draw_all);
        DocumentView::new(document, size(px(400.), px(300.)), window, cx)
    });
    super::tests::frame(cx);
    (view, cx)
}

fn quads(cx: &mut VisualTestContext) -> Vec<String> {
    cx.update(|window, _| {
        let quads = window.painted_quads().into_iter();
        quads
            .map(|q| format!("{:?} {:?}", q.bounds, q.background))
            .collect()
    })
}

fn skipped(view: &Entity<DocumentView>, cx: &mut VisualTestContext) -> u64 {
    cx.update(|_, cx| view.read(cx).document.state_rc().far.skipped.get())
}

fn scroll(cx: &mut VisualTestContext, dy: f32) {
    cx.simulate_event(ScrollWheelEvent {
        position: point(px(10.), px(10.)),
        delta: ScrollDelta::Pixels(point(px(0.), px(dy))),
        ..Default::default()
    });
    super::tests::frame(cx);
}

/// 300 rows of a block with a paragraph, `row` styling each, inside `wrap`;
/// list items keep the rows out of the root flow's records (their marker
/// number comes from siblings).
fn page(wrap: &str, row: &str, inner: &str) -> String {
    let text = "alpha beta gamma delta ".repeat(6);
    let rows: String = (0..300)
        .map(|i| {
            format!(
                "<div class='r' style='padding:1px;{row}'>{inner}<p style='margin:0 0 3px;\
                 background:#eee'>{i} {text}</p></div>"
            )
        })
        .collect();
    format!(
        "<style>.r{{display:list-item;list-style:none}}</style><body style='margin:0'>\
         <div style='{wrap}'>{rows}</div></body>"
    )
}

/// The cold frame and frames scrolled by `steps` skip far subtrees and
/// paint as a document that draws them all.
fn same_as_drawn(cx: &mut TestAppContext, page: &str, steps: &[f32]) {
    let mut app = cx.clone();
    let (view, vcx) = open_with(&mut app, page, false);
    assert!(
        skipped(&view, vcx) > 0,
        "the cold frame drew every far subtree"
    );
    let mut frames = vec![quads(vcx)];
    for &dy in steps {
        scroll(vcx, dy);
        frames.push(quads(vcx));
    }
    let (_, all) = open_with(cx, page, true);
    let mut drawn = vec![quads(all)];
    for &dy in steps {
        scroll(all, dy);
        drawn.push(quads(all));
    }
    for (at, (kept, all)) in frames.iter().zip(&drawn).enumerate() {
        assert_eq!(kept, all, "after {at} scroll steps");
    }
}

/// A scale of a half shows twice as much of the layout: rows whose layout
/// lies past the cull rect are drawn while their image meets it, and only
/// rows whose image is past it too are skipped (a test in layout space would
/// skip the first, a refusal under transforms would draw the second).
#[gpui::test]
fn subtrees_under_a_transform_skip_by_their_window_image(cx: &mut TestAppContext) {
    let scaled = page("transform:scale(0.5);transform-origin:0 0", "", "");
    same_as_drawn(cx, &scaled, &[]);
    let count = |cx: &mut TestAppContext, page: &str| {
        let mut app = cx.clone();
        let (view, vcx) = open_with(&mut app, page, false);
        skipped(&view, vcx)
    };
    let (plain, halved) = (count(cx, &page("", "", "")), count(cx, &scaled));
    assert!(
        0 < halved && halved < plain,
        "the halved rows skip by their image: {halved} of {plain}"
    );
    let moved = page("transform:translate(0.5px, 0)", "", "");
    // Scrolled replay of this page panics in the scene's scroll marks with
    // or without the skip (a scroll replay defect, reported to the lead).
    same_as_drawn(cx, &moved, &[]);
}

/// The self-link of a spec heading: an absolute box placed against its
/// relative row keeps to the row's subtree, so far rows are skipped.
#[gpui::test]
fn absolute_boxes_of_a_positioned_row_keep_to_it(cx: &mut TestAppContext) {
    let link = "<a style='position:absolute;top:0;left:-6px;width:4px;height:4px;\
                background:#f00'></a>";
    same_as_drawn(cx, &page("", "position:relative", link), &[-3000.]);
}

/// Review 1319 rev18, point 2: an absolute box in a row's line placed far
/// from its row (3000px below) keeps to the row's containing block, yet is
/// drawn where it lies when the row itself is far from the window.
#[gpui::test]
fn an_absolute_box_placed_far_from_its_row_is_drawn(cx: &mut TestAppContext) {
    let link = "<a style='position:absolute;top:3000px;left:0;width:40px;height:40px;\
                background:#f00'></a>";
    same_as_drawn(cx, &page("", "position:relative", link), &[-3000.]);
}

/// The window's one cull policy (`gpui::cull_distance_for`): one viewport
/// along the larger side and a pixel, the same on both axes whatever the
/// window's shape; the window takes it from its viewport.
#[gpui::test]
fn the_cull_distance_is_a_viewport_along_the_larger_side(cx: &mut TestAppContext) {
    assert_eq!(gpui::cull_distance_for(size(px(800.), px(600.))), px(801.));
    assert_eq!(
        gpui::cull_distance_for(size(px(600.), px(3840.))),
        px(3841.)
    );
    let (_, vcx) = open_with(cx, &page("", "", ""), false);
    vcx.update(|window, _| {
        let far = gpui::cull_distance_for(window.viewport_size());
        assert_eq!(window.cull_distance(), far);
    });
}

/// A page scrolled by a viewport in any direction finds what it brings in
/// inside the cull rect; a box a viewport and two pixels away is outside.
#[test]
fn a_scroll_by_a_viewport_stays_inside_the_cull_rect() {
    let view = gpui::Bounds::new(point(px(0.), px(0.)), size(px(400.), px(300.)));
    let rect = gpui::grown_by(view, gpui::cull_distance_for(view.size));
    for (dx, dy) in [(400., 0.), (-400., 0.), (0., 400.), (0., -400.)] {
        let scrolled = gpui::Bounds::new(point(px(dx), px(dy)), view.size);
        assert!(rect.contains(&scrolled.origin) && rect.contains(&scrolled.bottom_right()));
    }
    let beyond = gpui::Bounds::new(point(px(0.), px(300. + 402.)), size(px(10.), px(10.)));
    assert!(!rect.intersects(&beyond));
}
