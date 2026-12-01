//! A far smooth path moves from the first vsync: the motion waits for no
//! frame. Steps within the fixed interest the last built frame recorded
//! replay it moved; a step past it builds a frame there, as Blink paints again
//! once the cull rect changed enough (`CullRect::ChangedEnough`) and never
//! holds the scroll for it.
use super::*;
use crate::document::ScrollBehavior;
use gpui::AnimationElapsedTime;
use std::time::Duration;

fn at(cx: &mut VisualTestContext, ms: u64) {
    cx.update(|window, cx| {
        cx.set_global(AnimationElapsedTime(Duration::from_millis(ms)));
        window.simulate_next_frame(cx);
        window.refresh();
        window.draw(cx).clear(cx);
    });
}

#[gpui::test]
fn a_far_smooth_path_moves_at_once_and_builds_only_past_the_interest(cx: &mut TestAppContext) {
    let html = format!(
        "<style>html{{background:#fafafa}}</style>{}",
        rows(&fixed_box())
    );
    let mut app = cx.clone();
    let (view, vcx) = open(&mut app, &html);
    at(vcx, 0);
    let before = frames(&view, vcx);
    vcx.update(|window, cx| {
        view.read(cx)
            .document
            .scroll_to(0., 6500., ScrollBehavior::Smooth, window, cx);
    });
    for ms in (16..=560).step_by(16) {
        at(vcx, ms);
        if ms == 16 {
            assert!(
                root(&view, vcx).offset().y < px(0.),
                "the first vsync moves"
            );
        }
        if [96, 256, 544].contains(&ms) {
            let offset = root(&view, vcx).offset();
            let range = root(&view, vcx).max_offset();
            let mut app = cx.clone();
            let (fresh_view, fresh) = open(&mut app, &html);
            root(&fresh_view, fresh).set_offset(offset);
            frame(fresh);
            assert_eq!(
                range,
                root(&fresh_view, fresh).max_offset(),
                "range vsync {ms}"
            );
            assert_same(
                &format!("vsync {ms}"),
                &painted(vcx),
                &fresh_quads(cx, &html, offset),
            );
        }
    }
    assert_eq!(root(&view, vcx).offset().y, px(-6500.));
    let (builds, replays) = frames(&view, vcx);
    // 6500px past a screen recorded 4000px beyond each side: two builds at most.
    assert!(builds - before.0 <= 2, "builds {}", builds - before.0);
    assert!(replays - before.1 >= 25, "replays {}", replays - before.1);
}
