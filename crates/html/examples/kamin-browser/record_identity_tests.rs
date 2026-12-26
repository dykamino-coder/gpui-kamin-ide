//! Recording admission must not depend on a paint after F9.

use crate::{
    hud::{
        record::JOURNAL,
        record_tests::{open, read},
    },
    viewport,
};
use gpui::{
    Entity, Focusable, Modifiers, MouseMoveEvent, PlatformInput, TestAppContext, VisualTestContext,
    point, px,
};

fn focus(view: &Entity<crate::app::Browser>, cx: &mut VisualTestContext) {
    cx.update(|window, cx| {
        view.read(cx)
            .page
            .as_ref()
            .unwrap()
            .read(cx)
            .focus_handle(cx)
            .focus(window, cx)
    });
    super::record_tests::draw(cx);
}

#[gpui::test]
fn timing_wheel_dispatch_reaches_recording_listeners_without_reborrowing(cx: &mut TestAppContext) {
    let _one = JOURNAL.lock().unwrap_or_else(|e| e.into_inner());
    let (view, cx, _) = open(cx);
    super::record_tests::draw(cx);
    cx.update(|window, cx| {
        let journal = kamin_html::why::WindowJournal::new(window, cx);
        crate::timing::wheel(&view, false, &journal, window, cx);
    });
    let path = cx.update(|window, cx| {
        view.update(cx, |v, cx| {
            let path = v.hud.recorder.as_ref().unwrap().path.clone();
            v.toggle_record(window, cx);
            path
        })
    });
    let (_, rows) = read(&path);
    let wheel = rows.iter().find(|r| r["action"] == "wheel").unwrap();
    assert!(wheel["dispatch_id"].is_string(), "{rows:?}");
}

#[gpui::test]
fn stopping_f9_preserves_active_dispatch_identity(cx: &mut TestAppContext) {
    let _one = JOURNAL.lock().unwrap_or_else(|e| e.into_inner());
    let (view, cx, _) = open(cx);
    focus(&view, cx);
    super::record_tests::draw(cx);
    let path = cx.update(|_, cx| view.read(cx).hud.recorder.as_ref().unwrap().path.clone());
    cx.simulate_keystrokes("f9");
    let (_, rows) = read(&path);
    let f9 = rows.iter().find(|r| r["key"] == "f9").unwrap();
    assert!(f9["dispatch_id"].is_string(), "{f9}");
    assert!(f9["input"].is_null(), "dispatch has not ended yet: {f9}");
}

#[gpui::test]
fn reload_open_inherits_the_shortcut_dispatch(cx: &mut TestAppContext) {
    let _one = JOURNAL.lock().unwrap_or_else(|e| e.into_inner());
    let (view, cx, _) = open(cx);
    focus(&view, cx);
    cx.update(|_, cx| {
        view.update(cx, |v, _| {
            v.current = Some(std::path::PathBuf::from(
                "nonexistent-recording-fixture.html",
            ));
        })
    });
    super::record_tests::draw(cx);
    cx.simulate_keystrokes("f5");
    let path = cx.update(|window, cx| {
        view.update(cx, |v, cx| {
            let path = v.hud.recorder.as_ref().unwrap().path.clone();
            v.toggle_record(window, cx);
            path
        })
    });
    let (_, rows) = read(&path);
    let key = rows.iter().find(|r| r["key"] == "f5").unwrap();
    let open = rows.iter().find(|r| r["action"] == "open").unwrap();
    assert!(key["dispatch_id"].is_string(), "{key}");
    assert_eq!(key["dispatch_id"], open["dispatch_id"], "{rows:?}");
}

#[gpui::test]
fn hiding_hud_has_a_window_response_without_an_html_draw(cx: &mut TestAppContext) {
    let _one = JOURNAL.lock().unwrap_or_else(|e| e.into_inner());
    let (view, cx, _) = open(cx);
    focus(&view, cx);
    assert!(cx.update(|_, cx| view.read(cx).hud.visible));
    super::record_tests::draw(cx);
    cx.simulate_keystrokes("f3");
    assert!(!cx.update(|_, cx| view.read(cx).hud.visible));
    let handle = cx.update(|window, _| window.window_handle());
    cx.simulate_window_frame_request(handle, Default::default());
    let path = cx.update(|window, cx| {
        view.update(cx, |v, cx| {
            let path = v.hud.recorder.as_ref().unwrap().path.clone();
            v.toggle_record(window, cx);
            path
        })
    });
    let (_, rows) = read(&path);
    let f3 = rows.iter().find(|r| r["key"] == "f3").unwrap();
    assert!(f3["response"].is_object(), "{rows:?}");
    assert_eq!(f3["response"]["link_source"], "window_invalidation");
}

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
