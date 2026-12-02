//! A recorded session in the viewer's window: the owner's pointer over a
//! link, a press and a wheel turn are written with the element they reached
//! and the engine draw their work joined, the draws and frames after the
//! session began, the load once a second, and the end line, also when the
//! window closes instead of a stop.

use crate::{app::Browser, hud::record::JOURNAL, viewport};
use gpui::{
    Entity, Modifiers, ScrollDelta, ScrollWheelEvent, TestAppContext, VisualTestContext, point, px,
    size,
};
use kamin_html::{Document, host::document_view::DocumentView, metrics::FontContext};
use serde_json::Value;
use std::{path::PathBuf, time::Duration};

const PAGE: &str = "<style>body{margin:0}a{display:block;width:200px;height:60px;color:#00f}\
    a:hover{color:#f00;text-decoration:underline}</style><a id=l class=go href=#x>link</a>";

pub(super) fn draw(cx: &mut VisualTestContext) {
    cx.update(|window, cx| window.draw(cx).clear(cx));
}

/// A window on `PAGE`, its draws made with the engine journal on (F4)
/// before the session starts; the draw the session starts at.
pub(super) fn open(cx: &mut TestAppContext) -> (Entity<Browser>, &mut VisualTestContext, u64) {
    let (view, cx) = cx.add_window_view(|window, cx| {
        let fonts = FontContext::new(cx.text_system().clone());
        Browser::new(None, fonts, window, cx)
    });
    cx.simulate_resize(size(px(1200.), px(700.)));
    cx.update(|window, cx| {
        view.update(cx, |view, cx| {
            view.resize(window, cx);
            let viewport = size(px(view.viewport.0), px(view.viewport.1));
            let page = DocumentView::open(&mut Document::builder(PAGE, ""), viewport, window, cx);
            view.page = Some(page.unwrap());
            view.hud.toggle_journal();
        });
    });
    draw(cx);
    draw(cx);
    let first = cx.update(|window, cx| {
        view.update(cx, |view, cx| {
            view.toggle_record(window, cx);
            assert!(view.hud.recording(), "{:?}", view.hud.note);
        });
        kamin_html::why::open_draw()
    });
    (view, cx, first)
}

pub(super) fn read(path: &PathBuf) -> (String, Vec<Value>) {
    let text = std::fs::read_to_string(path).unwrap();
    let _ = std::fs::remove_file(path);
    let lines = text
        .lines()
        .map(|l| serde_json::from_str(l).unwrap())
        .collect();
    (text, lines)
}

#[gpui::test]
fn a_session_records_actions_with_their_element_and_the_engine_answer(cx: &mut TestAppContext) {
    let _one = JOURNAL.lock().unwrap_or_else(|e| e.into_inner());
    let (view, cx, first) = open(cx);
    // The page fills the window below the toolbar (no folder: no sidebar).
    let left = cx.update(|_, cx| 1200. - view.read(cx).viewport.0);
    let link = point(px(left + 20.), px(viewport::TOOLBAR_HEIGHT + 20.));
    cx.simulate_mouse_move(link, None, Modifiers::default());
    draw(cx);
    // The panel's one-second sample writes the frames, draws and load.
    cx.executor().advance_clock(Duration::from_millis(1100));
    cx.run_until_parked();
    cx.simulate_click(link, Modifiers::default());
    draw(cx);
    cx.simulate_event(ScrollWheelEvent {
        position: link,
        delta: ScrollDelta::Lines(point(0., -3.)),
        ..Default::default()
    });
    draw(cx);
    // A stop right after the last action writes it and its draws.
    let path = cx.update(|window, cx| {
        view.update(cx, |view, cx| {
            let path = view.hud.recorder.as_ref().unwrap().path.clone();
            view.toggle_record(window, cx);
            path
        })
    });
    let (text, lines) = read(&path);
    let kind = |k: &'static str| lines.iter().filter(move |l| l["kind"] == k);
    let action = |a: &str| kind("action").find(|l| l["action"] == a).cloned();
    assert_eq!(lines[0]["kind"], "header", "{text}");
    assert!(
        lines[0]["os_event_clock_step_ms"].is_number() || cfg!(not(windows)),
        "{text}"
    );
    assert_eq!(lines.last().unwrap()["kind"], "end", "{text}");
    let hover = action("hover").unwrap_or_else(|| panic!("a hover: {text}"));
    assert_eq!(
        (&hover["in"]["tag"], &hover["in"]["id"]),
        (&Value::from("a"), &Value::from("l")),
        "{text}"
    );
    let press = action("press").unwrap_or_else(|| panic!("a press: {text}"));
    assert_eq!(press["target"]["tag"], "a", "{text}");
    let wheel = action("wheel").unwrap_or_else(|| panic!("a wheel: {text}"));
    assert_eq!(wheel["target"]["id"], "l", "{text}");
    assert!(action("release").is_some(), "{text}");
    // Draws from before the session are not its own.
    assert!(kind("rebuild").count() > 0, "{text}");
    assert!(
        kind("rebuild").all(|d| d["draw"].as_u64() >= Some(first)),
        "{text}"
    );
    // The hover's restyle joined the draw named on the hover line.
    let worked = kind("rebuild").find(|d| d["draw"] == hover["draw"]);
    let worked = worked.unwrap_or_else(|| panic!("the hover's draw: {text}"));
    assert!(worked["nodes"]["style"].as_u64() > Some(0), "{text}");
    assert!(worked["phases_ms"].is_object(), "{text}");
    // The last action is in the file although no sample came after it.
    assert!(wheel["draw"].as_u64() > hover["draw"].as_u64(), "{text}");
    assert!(kind("load").count() >= 1, "{text}");
    let end = lines.last().unwrap();
    assert!(end["actions"].as_u64() >= Some(4), "{text}");
    assert_eq!(end["dropped_lines"], 0, "{text}");
}

#[gpui::test]
fn a_closed_window_ends_its_session(cx: &mut TestAppContext) {
    let _one = JOURNAL.lock().unwrap_or_else(|e| e.into_inner());
    let (view, cx, _) = open(cx);
    let left = cx.update(|_, cx| 1200. - view.read(cx).viewport.0);
    cx.simulate_mouse_move(
        point(px(left + 20.), px(viewport::TOOLBAR_HEIGHT + 20.)),
        None,
        Modifiers::default(),
    );
    draw(cx);
    let path = cx.update(|_, cx| view.read(cx).hud.recorder.as_ref().unwrap().path.clone());
    drop(view);
    cx.update(|window, _| window.remove_window());
    cx.run_until_parked();
    let (text, lines) = read(&path);
    let end = lines.last().unwrap();
    assert_eq!(end["kind"], "end", "{text}");
    assert!(lines.iter().any(|l| l["action"] == "hover"), "{text}");
}

#[gpui::test]
fn hidden_recording_restarts_sampling_without_notifying_the_panel(cx: &mut TestAppContext) {
    let _one = JOURNAL.lock().unwrap_or_else(|e| e.into_inner());
    let (view, cx, _) = open(cx);
    cx.update(|window, cx| view.update(cx, |v, cx| v.toggle_hud(window, cx)));
    cx.executor().advance_clock(Duration::from_millis(1100));
    cx.run_until_parked();
    cx.update(|_, cx| assert!(view.read(cx).hud.panel.is_empty()));
    let first = cx.update(|window, cx| {
        view.update(cx, |v, cx| {
            let path = v.hud.recorder.as_ref().unwrap().path.clone();
            v.toggle_record(window, cx);
            assert!(v.hud_task.is_none());
            path
        })
    });
    cx.executor().advance_clock(Duration::from_millis(1100));
    cx.run_until_parked();
    cx.update(|window, cx| view.update(cx, |v, cx| v.toggle_record(window, cx)));
    cx.executor().advance_clock(Duration::from_millis(1100));
    cx.run_until_parked();
    let second = cx.update(|window, cx| {
        view.update(cx, |v, cx| {
            let path = v.hud.recorder.as_ref().unwrap().path.clone();
            v.toggle_record(window, cx);
            path
        })
    });
    for path in [first, second] {
        let (_, rows) = read(&path);
        assert!(rows.iter().any(|r| r["kind"] == "load"), "{rows:?}");
    }
}

#[gpui::test]
fn fast_pointer_transitions_keep_targets_and_dispatch_relationship(cx: &mut TestAppContext) {
    let _one = JOURNAL.lock().unwrap_or_else(|e| e.into_inner());
    let (view, cx, _) = open(cx);
    let left = cx.update(|_, cx| 1200. - view.read(cx).viewport.0);
    let inside = point(px(left + 20.), px(viewport::TOOLBAR_HEIGHT + 20.));
    let outside = point(px(left + 300.), px(viewport::TOOLBAR_HEIGHT + 100.));
    for position in [inside, outside, inside] {
        cx.simulate_mouse_move(position, None, Modifiers::default());
    }
    let path = cx.update(|window, cx| {
        view.update(cx, |v, cx| {
            let path = v.hud.recorder.as_ref().unwrap().path.clone();
            v.toggle_record(window, cx);
            path
        })
    });
    let (_, rows) = read(&path);
    let moves: Vec<_> = rows.iter().filter(|r| r["action"] == "move").collect();
    assert_eq!(moves.len(), 3, "{rows:?}");
    assert_eq!(moves[2]["target"]["id"], "l");
    let hovers: Vec<_> = rows.iter().filter(|r| r["action"] == "hover").collect();
    assert_eq!(hovers.len(), 3, "{rows:?}");
    for hover in hovers {
        assert_eq!(hover["derived"], true);
        assert!(
            moves
                .iter()
                .any(|m| m["dispatch_id"] == hover["dispatch_id"])
        );
    }
}
