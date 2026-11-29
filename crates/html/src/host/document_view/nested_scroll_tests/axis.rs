//! A wheel moves only the axes a box scrolls, as in browsers: a vertical
//! wheel over a box that scrolls only horizontally scrolls the root, and the
//! box stays where it is.

use super::super::fixed_tests::root;
use super::*;

#[gpui::test]
fn a_vertical_wheel_over_a_horizontal_scroller_scrolls_the_root(cx: &mut TestAppContext) {
    let html = format!(
        "{STYLE}<div id=wide style='overflow-x:scroll;height:100px'>\
         <div style='width:3000px;height:80px;background:#ccc'></div></div>{}",
        rows(400)
    );
    let mut app = cx.clone();
    let (view, vcx) = open(&mut app, &html);
    frame(vcx);
    for step in 1..=3 {
        wheel_at(vcx, 100., 40., -60.);
        frame(vcx);
        let offset = root(&view, vcx).offset();
        assert_eq!(offset, point(px(0.), px(-60. * step as f32)), "step {step}");
    }
}

/// Native line deltas take the animated path used by a mouse wheel, including
/// Shift+wheel's horizontal delta. Text ink, not a wide child box, overflows.
fn discrete(cx: &mut VisualTestContext, horizontal: bool) {
    cx.simulate_event(ScrollWheelEvent {
        position: point(px(50.), px(30.)),
        delta: ScrollDelta::Lines(if horizontal {
            point(-3., 0.)
        } else {
            point(0., -3.)
        }),
        modifiers: Modifiers {
            shift: horizontal,
            ..Modifiers::default()
        },
        touch_phase: gpui::TouchPhase::Moved,
    });
    frame(cx);
}

#[gpui::test]
fn a_discrete_wheel_over_pre_without_vertical_overflow_chains_immediately(cx: &mut TestAppContext) {
    let html = format!(
        "{STYLE}<pre style='margin:0;padding:16px;overflow:auto;width:200px;font:16px monospace'>{}</pre>{}",
        "long line ".repeat(10),
        rows(100)
    );
    let (view, vcx) = open(cx, &html);
    discrete(vcx, false);
    assert!(
        root(&view, vcx).offset().y < px(0.),
        "a horizontal text overflow must not consume a vertical wheel"
    );
}

#[gpui::test]
fn a_discrete_wheel_reaches_each_pre_text_boundary_and_chains(cx: &mut TestAppContext) {
    for horizontal in [false, true] {
        let html = format!(
            "{STYLE}<pre style='margin:0;padding:16px;overflow:auto;white-space:pre;width:200px;height:100px;font:16px monospace'>{}</pre><main style='width:1600px;height:3000px'></main>",
            "abcdefghij abcdefghij abcdefghij\n".repeat(10)
        );
        let mut app = cx.clone();
        let (view, vcx) = open(&mut app, &html);
        discrete(vcx, horizontal);
        assert_eq!(
            root(&view, vcx).offset(),
            point(px(0.), px(0.)),
            "the pre consumes its first step on axis {horizontal}"
        );
        for _ in 0..12 {
            discrete(vcx, horizontal);
        }
        let offset = root(&view, vcx).offset();
        assert!(
            if horizontal {
                offset.x < px(0.)
            } else {
                offset.y < px(0.)
            },
            "the finite pre must pass its boundary wheel to the parent on axis {horizontal}: {offset:?}"
        );
    }
}

#[gpui::test]
fn a_shift_wheel_over_a_padded_pre_without_overflow_chains_immediately(cx: &mut TestAppContext) {
    let html = format!(
        "{STYLE}<pre style='margin:0;padding:16px;overflow:auto;width:200px;font:16px monospace'>short</pre><main style='width:1600px;height:3000px'></main>"
    );
    let (view, vcx) = open(cx, &html);
    discrete(vcx, true);
    assert!(
        root(&view, vcx).offset().x < px(0.),
        "padding is not horizontal scrollable overflow"
    );
}
