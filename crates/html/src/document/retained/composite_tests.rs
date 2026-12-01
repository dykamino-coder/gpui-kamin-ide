//! Composited `transform`/`opacity` effects: what the window samples after
//! recording, at the effect's end, on its reversal, for several and nested
//! effects, and under reduced motion. The clock is the live one, so the
//! fixtures wait real time.

use super::{
    box_repaint_tests::{frames, quads},
    tests::{View, frame, open_document},
};
use crate::Document;
use gpui::{Entity, Modifiers, TestAppContext, VisualTestContext, point, px};
use std::time::Duration;

const BOX: &str = "<!doctype html><style>body{margin:0}.b{height:20px;width:20px;background:red}";

/// A page of one box `.b` with `css`, hovered when `hover`.
fn open<'a>(
    cx: &'a mut TestAppContext,
    css: &str,
    hover: bool,
) -> (Entity<View>, &'a mut VisualTestContext) {
    let page = format!("{BOX}{css}</style><div class=b></div>");
    let (view, cx) = open_document(cx, Document::builder(&page, "").build().unwrap());
    cx.simulate_mouse_move(point(px(500.), px(500.)), None, Modifiers::default());
    frame(cx);
    if hover {
        cx.simulate_mouse_move(point(px(5.), px(5.)), None, Modifiers::default());
        frame(cx);
        frame(cx);
    }
    (view, cx)
}

/// The quads of the box with `css` as its static style, hovered.
fn still(cx: &mut TestAppContext, css: &str) -> Vec<String> {
    let (_, cx) = open(cx, css, true);
    quads(cx)
}

/// The live groups' composite maps this frame.
fn live_maps(cx: &mut VisualTestContext) -> Vec<[f32; 9]> {
    cx.update(|window, _| window.painted_plane_maps().into_iter().flatten().collect())
}

/// The box's horizontal scale shown now: of its live composite, else of its quad.
fn scale(cx: &mut VisualTestContext) -> f32 {
    if let Some(map) = live_maps(cx).first() {
        return 1. / map[0];
    }
    cx.update(|window, _| window.painted_quads()[0].transformation.rotation_scale[0][0])
}

fn wait(ms: u64) {
    std::thread::sleep(Duration::from_millis(ms));
}

/// (a) The frame past the end asks for one more; that one builds the final
/// style once, which paints as the static style would, without a composite.
#[gpui::test]
fn an_ended_transition_builds_once_into_its_final_style(cx: &mut TestAppContext) {
    let expected = still(cx, ".b{transform:scale(2)}");
    let (view, cx) = open(
        cx,
        ".b{transition:transform 150ms linear}.b:hover{transform:scale(2)}",
        true,
    );
    assert_eq!(live_maps(cx).len(), 1, "the transition composites");
    wait(250);
    let before = frames(&view, cx);
    for _ in 0..3 {
        frame(cx);
    }
    assert_eq!(frames(&view, cx).0, before.0 + 1, "one build after the end");
    assert!(live_maps(cx).is_empty(), "no composite outlives its effect");
    assert_eq!(quads(cx), expected);
}

/// (a) An animation without `fill-mode` shows the box's own value again.
#[gpui::test]
fn an_ended_animation_without_fill_shows_the_own_value(cx: &mut TestAppContext) {
    let expected = still(cx, "");
    let css =
        "@keyframes s{from{transform:scale(2)}to{transform:scale(3)}}.b{animation:s 150ms linear}";
    let (view, cx) = open(cx, css, true);
    let ran = cx.update(|_, app| {
        view.read(app)
            .doc
            .animation_frame()
            .is_some_and(|f| f.time_dependent)
    });
    assert!(ran, "the animation runs");
    wait(250);
    for _ in 0..3 {
        frame(cx);
    }
    assert!(live_maps(cx).is_empty());
    assert_eq!(quads(cx), expected);
}

/// (b) Leaving the box midway reverses from the value shown, without a jump.
#[gpui::test]
fn a_reversed_transition_starts_where_the_composite_was(cx: &mut TestAppContext) {
    let (_, cx) = open(
        cx,
        ".b{transition:transform 2s linear}.b:hover{transform:scale(2)}",
        true,
    );
    wait(500);
    frame(cx);
    let shown = scale(cx);
    assert!(
        shown > 1.1 && shown < 1.9,
        "fixture must be midway: {shown}"
    );
    cx.simulate_mouse_move(point(px(500.), px(500.)), None, Modifiers::default());
    frame(cx);
    frame(cx);
    let reversed = scale(cx);
    assert!(
        (reversed - shown).abs() < 0.1,
        "reversal jumped from {shown} to {reversed}"
    );
}

/// (c) Hovering a box starts its transition and its two children's: two
/// neighbours inside an animated box. Each composites its own group, and
/// the frames replay.
#[gpui::test]
fn neighbouring_and_nested_effects_each_composite(cx: &mut TestAppContext) {
    let css = ".b{transition:transform 30s linear}.p{width:60px;height:60px}\
               .p:hover,.p:hover>.b{transform:translateX(100px)}";
    let page =
        format!("{BOX}{css}</style><div class='b p'><div class=b></div><div class=b></div></div>");
    let (view, cx) = open_document(cx, Document::builder(&page, "").build().unwrap());
    cx.simulate_mouse_move(point(px(500.), px(500.)), None, Modifiers::default());
    frame(cx);
    cx.simulate_mouse_move(point(px(5.), px(5.)), None, Modifiers::default());
    frame(cx);
    frame(cx);
    wait(300);
    let before = frames(&view, cx);
    frame(cx);
    frame(cx);
    assert_eq!(
        frames(&view, cx),
        (before.0, before.1 + 2),
        "effect frames replay"
    );
    let maps = live_maps(cx);
    assert_eq!(maps.len(), 3, "one composite per effect: {maps:?}");
    // Each moves its own box (the inverse moves back by its translation).
    assert!(maps.iter().all(|m| m[2] < 0.), "{maps:?}");
}
/// (e) Under reduced motion the effect shows its end at once, uncomposited.
#[gpui::test]
fn reduced_motion_shows_the_end_without_compositing(cx: &mut TestAppContext) {
    let expected = still(cx, ".b{transform:scale(2)}");
    cx.update(|cx| cx.set_reduce_motion(true));
    let (_, cx) = open(
        cx,
        ".b{transition:transform 2s linear}.b:hover{transform:scale(2)}",
        true,
    );
    assert!(
        live_maps(cx).is_empty(),
        "nothing composites under reduced motion"
    );
    assert_eq!(quads(cx), expected);
    cx.update(|window, _| window.take_frame_requests());
    frame(cx);
    assert_eq!(
        cx.update(|window, _| window.take_frame_requests()),
        0,
        "no frame is asked for"
    );
}

mod from_load;
