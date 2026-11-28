//! A smooth scroll into the kids a band host skips (`band_flow::cull`): every
//! animated frame paints as the same animation of a document that builds
//! every kid.

use super::fixed_tests::root;
use super::tests::frame;
use super::*;
use crate::Document;
use crate::document::ScrollBehavior;
use gpui::{AnimationElapsedTime, TestAppContext, VisualTestContext, px, size};
use std::time::Duration;

fn at(cx: &mut VisualTestContext, ms: u64) {
    cx.update(|window, cx| {
        cx.set_global(AnimationElapsedTime(Duration::from_millis(ms)));
        window.simulate_next_frame(cx);
        window.refresh();
        window.draw(cx).clear(cx);
    });
}

fn scroll_to(view: &Entity<DocumentView>, cx: &mut VisualTestContext, y: f32, how: ScrollBehavior) {
    cx.update(|window, cx| view.read(cx).document.scroll_to(0., y, how, window, cx));
}

fn quads(cx: &mut VisualTestContext) -> Vec<String> {
    cx.update(|window, _| {
        let quads = window.painted_quads().into_iter();
        quads
            .map(|q| format!("{:?} {:?}", q.bounds, q.background))
            .collect()
    })
}

/// A float opens `main`; the 300 paragraphs after it are the host's tail.
fn page() -> String {
    let text = "alpha beta gamma delta ".repeat(12);
    let rows: String = (0..300)
        .map(|i| format!("<p style='margin:0 0 3px;background:#eee'>{i} {text}</p>"))
        .collect();
    format!(
        "<body style='margin:0'><main style='padding:2px'>\
         <div style='float:right;width:40px;height:20px;background:#c33'></div>{rows}</main></body>"
    )
}

/// The frames of a smooth scroll to 6000px: offset and quads, every 48ms.
/// `tests::open`, the band hosts building every kid unless `cull`.
fn open<'a>(
    cx: &'a mut TestAppContext,
    html: &str,
    cull: bool,
) -> (Entity<DocumentView>, &'a mut VisualTestContext) {
    let (view, cx) = cx.add_window_view(|window, cx| {
        let document = Document::builder(html, "").build_for_view(true).unwrap();
        document.band_work().build_all.set(!cull);
        let view = DocumentView::new(document, size(px(400.), px(300.)), window, cx);
        view.focus.focus(window, cx);
        view
    });
    cx.update(|_, cx| cx.set_global(AnimationElapsedTime(Duration::ZERO)));
    frame(cx);
    frame(cx);
    (view, cx)
}

fn animate(cx: &mut TestAppContext, html: &str, cull: bool) -> Vec<(f32, Vec<String>)> {
    let (view, vcx) = open(cx, html, cull);
    at(vcx, 0);
    let handle = root(&view, vcx);
    scroll_to(&view, vcx, 6000., ScrollBehavior::Smooth);
    let mut frames = Vec::new();
    for ms in (16..=1600).step_by(48) {
        at(vcx, ms);
        frames.push((-f32::from(handle.offset().y), quads(vcx)));
    }
    frames
}

fn same(kept: &[String], all: &[String], what: &str) {
    if let Some(i) = kept.iter().zip(all).position(|(a, b)| a != b) {
        panic!(
            "{what}: quad {i} of {}/{}\n{}\n{}",
            kept.len(),
            all.len(),
            kept[i],
            all[i]
        );
    }
    assert_eq!(kept.len(), all.len(), "{what}");
}

#[gpui::test]
fn animated_frames_into_skipped_kids_paint_as_a_full_build(cx: &mut TestAppContext) {
    let html = page();
    let kept = animate(cx, &html, true);
    let moving = kept.iter().filter(|(y, _)| *y > 0. && *y < 6000.).count();
    let offsets: Vec<f32> = kept.iter().map(|f| f.0).collect();
    assert!(moving > 2, "the scroll did not animate: {offsets:?}");
    assert_eq!(offsets.last(), Some(&6000.), "the scroll did not settle");
    let all = animate(cx, &html, false);
    for ((y, kept), (z, all)) in kept.iter().zip(&all) {
        assert_eq!(y, z, "the same animation");
        same(kept, all, &format!("frame at {y}"));
    }
}
