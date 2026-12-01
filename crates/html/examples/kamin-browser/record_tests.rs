//! A recorded session in the viewer's window: the owner's pointer over a
//! link, a press and a wheel turn are written with the element they reached,
//! the engine's frames and rebuilt draws after them, the load once a second,
//! and the end line with the counts.

use crate::{app::Browser, viewport};
use gpui::{
    Modifiers, ScrollDelta, ScrollWheelEvent, TestAppContext, VisualTestContext, point, px, size,
};
use kamin_html::{Document, host::document_view::DocumentView, metrics::FontContext};
use serde_json::Value;
use std::time::Duration;

const PAGE: &str = "<style>body{margin:0}a{display:block;width:200px;height:60px;color:#00f}\
    a:hover{color:#f00;text-decoration:underline}</style><a id=l class=go href=#x>link</a>";

fn draw(cx: &mut VisualTestContext) {
    cx.update(|window, cx| window.draw(cx).clear(cx));
}

#[gpui::test]
fn a_session_records_actions_with_their_element_and_the_engine_answer(cx: &mut TestAppContext) {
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
            view.toggle_record(window, cx);
            assert!(view.hud.recording(), "{:?}", view.hud.note);
        });
    });
    draw(cx);
    // The page fills the window below the toolbar (no folder: no sidebar).
    let left = cx.update(|_, cx| 1200. - view.read(cx).viewport.0);
    let link = point(px(left + 20.), px(viewport::TOOLBAR_HEIGHT + 20.));
    cx.simulate_mouse_move(link, None, Modifiers::default());
    draw(cx);
    cx.simulate_click(link, Modifiers::default());
    draw(cx);
    cx.simulate_event(ScrollWheelEvent {
        position: link,
        delta: ScrollDelta::Lines(point(0., -3.)),
        ..Default::default()
    });
    draw(cx);
    // The panel's one-second sample writes the frames, draws and load.
    cx.executor().advance_clock(Duration::from_millis(1100));
    cx.run_until_parked();
    let path = cx.update(|window, cx| {
        view.update(cx, |view, cx| {
            let path = view.hud.recorder.as_ref().unwrap().path.clone();
            view.toggle_record(window, cx);
            path
        })
    });
    let text = std::fs::read_to_string(&path).unwrap();
    let _ = std::fs::remove_file(&path);
    let lines: Vec<Value> = text
        .lines()
        .map(|l| serde_json::from_str(l).unwrap())
        .collect();
    let kind = |k: &'static str| lines.iter().filter(move |l| l["kind"] == k);
    let action = |a: &str| kind("action").find(|l| l["action"] == a).cloned();
    assert_eq!(lines[0]["kind"], "header", "{text}");
    assert_eq!(lines.last().unwrap()["kind"], "end", "{text}");
    let hover = action("hover").unwrap_or_else(|| panic!("a hover: {text}"));
    assert_eq!(
        (&hover["in"]["tag"], &hover["in"]["id"]),
        (&Value::from("a"), &Value::from("l")),
        "{text}"
    );
    let press = action("press").unwrap_or_else(|| panic!("a press: {text}"));
    assert_eq!(press["target"]["tag"], "a", "{text}");
    assert!(
        action("release").is_some() && action("wheel").is_some(),
        "{text}"
    );
    assert!(kind("load").count() >= 1, "{text}");
    // The hover's restyle is a draw that did work, after the hover.
    let worked = kind("rebuild").find(|d| d["nodes"]["style"].as_u64() > Some(0));
    let worked = worked.unwrap_or_else(|| panic!("a draw with the hover's work: {text}"));
    assert!(worked["t"].as_f64() >= hover["t"].as_f64(), "{text}");
    let end = lines.last().unwrap();
    assert!(end["actions"].as_u64() >= Some(4), "{text}");
    assert_eq!(end["dropped_lines"], 0, "{text}");
}
