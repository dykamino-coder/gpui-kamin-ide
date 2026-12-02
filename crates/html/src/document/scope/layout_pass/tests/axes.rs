//! The canonical identity and geometry adapter is independent of writing direction and mode.

use super::*;

pub(super) fn frame(cx: &mut VisualTestContext) {
    cx.update(|window, cx| {
        cx.set_global(gpui::AnimationElapsedTime(std::time::Duration::from_secs(
            1,
        )));
        window.simulate_next_frame(cx);
        window.refresh();
        window.draw(cx).clear(cx);
    });
}

pub(super) fn assert_paint<T: PartialEq + std::fmt::Debug>(served: &[T], fresh: &[T]) {
    let difference = served
        .iter()
        .zip(fresh)
        .position(|(a, b)| a != b)
        .unwrap_or(served.len().min(fresh.len()));
    assert!(
        served == fresh,
        "full ordered paint differs at {difference} ({} vs {}): {:?} / {:?}",
        served.len(),
        fresh.len(),
        served.get(difference),
        fresh.get(difference)
    );
}

pub(super) fn initial_scroll(style: &str) -> (f32, f32) {
    scroll(
        style,
        if style.contains("writing-mode") {
            100.
        } else {
            700.
        },
    )
}

pub(super) fn scroll(style: &str, offset: f32) -> (f32, f32) {
    if style.contains("writing-mode") {
        (offset, 0.)
    } else {
        (0., offset)
    }
}

#[gpui::test]
fn rtl_document_pass_serves_the_complete_paint_sequence(cx: &mut TestAppContext) {
    check_document_pass(cx, "direction:rtl", "<!doctype html>");
}

#[gpui::test]
fn vertical_document_pass_serves_the_complete_paint_sequence(cx: &mut TestAppContext) {
    check_document_pass(
        cx,
        "writing-mode:vertical-rl;height:260px",
        "<!doctype html>",
    );
}

#[gpui::test]
fn sideways_document_pass_serves_the_complete_paint_sequence(cx: &mut TestAppContext) {
    check_document_pass(
        cx,
        "writing-mode:sideways-lr;height:260px",
        "<!doctype html>",
    );
}

#[gpui::test]
fn quirks_document_pass_serves_the_complete_paint_sequence(cx: &mut TestAppContext) {
    check_document_pass(cx, "", "");
}
