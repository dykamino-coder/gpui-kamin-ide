//! Recording admission must not depend on a paint after F9.

use crate::{
    hud::{
        record::JOURNAL,
        record_tests::{open, read},
    },
    viewport,
};
use gpui::{Modifiers, MouseMoveEvent, PlatformInput, TestAppContext, point, px};

#[gpui::test]
fn recording_admits_input_before_the_first_recording_paint(cx: &mut TestAppContext) {
    let _one = JOURNAL.lock().unwrap_or_else(|e| e.into_inner());
    let (view, cx, _) = open(cx);
    let first = cx.update(|window, cx| {
        view.update(cx, |v, cx| {
            let path = v.hud.recorder.as_ref().unwrap().path.clone();
            v.toggle_record(window, cx);
            v.toggle_hud(window, cx);
            path
        })
    });
    let _ = read(&first);
    super::record_tests::draw(cx);
    cx.update(|window, cx| {
        view.update(cx, |v, cx| v.toggle_record(window, cx));
        let position = point(px(20.), px(viewport::TOOLBAR_HEIGHT + 20.));
        window.dispatch_event(
            PlatformInput::MouseMove(MouseMoveEvent {
                position,
                pressed_button: None,
                modifiers: Modifiers::default(),
            }),
            cx,
        );
    });
    let path = cx.update(|window, cx| {
        view.update(cx, |v, cx| {
            let path = v.hud.recorder.as_ref().unwrap().path.clone();
            v.toggle_record(window, cx);
            path
        })
    });
    let (_, rows) = read(&path);
    let moves: Vec<_> = rows.iter().filter(|r| r["action"] == "move").collect();
    assert_eq!(moves.len(), 1, "{rows:?}");
    assert!(moves[0]["dispatch_id"].is_string());
}
