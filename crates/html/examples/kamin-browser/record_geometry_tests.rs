//! Commands share a replaceable owner, including across different command types.

use super::{
    record_origin_tests::{frame, stop, summary},
    record_tests::{draw, open, read},
};
use crate::hud::record::JOURNAL;
use gpui::{Focusable, Modifiers, TestAppContext, px, size};

#[gpui::test]
fn every_window_command_replaces_the_previous_geometry_owner(cx: &mut TestAppContext) {
    let _one = JOURNAL.lock().unwrap_or_else(|e| e.into_inner());
    // TestPlatform::zoom is unimplemented; the maximize button's fullscreen
    // restore path still exercises its real handler and shared registration.
    for commands in [
        vec!["preset"],
        vec!["f11", "maximize"],
        vec!["f11"],
        vec!["preset", "f11"],
        vec!["f11", "f11"],
    ] {
        let (view, cx, _) = open(cx);
        cx.simulate_resize(size(px(2400.), px(700.)));
        cx.update(|window, cx| {
            view.read(cx)
                .page
                .as_ref()
                .unwrap()
                .read(cx)
                .focus_handle(cx)
                .focus(window, cx);
        });
        draw(cx);
        for command in &commands {
            if *command == "f11" {
                cx.simulate_keystrokes("f11");
            } else {
                let id = if *command == "preset" {
                    "preset-800"
                } else {
                    "maximize"
                };
                let button = cx.debug_bounds(id).unwrap().center();
                cx.simulate_click(button, Modifiers::default());
            }
            draw(cx);
        }
        // The test platform does not deliver native geometry notifications itself.
        cx.simulate_resize(size(px(1300.), px(750.)));
        frame(cx);
        let path = stop(&view, cx);
        let report = summary(&path);
        let (_, raw) = read(&path);
        let command = raw
            .iter()
            .filter(|r| r["action"] == "release" || r["action"] == "key" && r["key"] == "f11")
            .max_by(|a, b| {
                a["t"]
                    .as_f64()
                    .unwrap()
                    .total_cmp(&b["t"].as_f64().unwrap())
            })
            .unwrap();
        let geometry = raw
            .iter()
            .filter(|r| r["action"] == "resize")
            .max_by(|a, b| {
                a["t"]
                    .as_f64()
                    .unwrap()
                    .total_cmp(&b["t"].as_f64().unwrap())
            })
            .unwrap();
        assert_eq!(
            geometry["dispatch_id"], command["dispatch_id"],
            "{commands:?}: {raw:?}"
        );
        assert!(geometry["dispatch_id"].is_string());
        let items: Vec<_> = report["actions"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|i| {
                i["action"]["seq"] == command["seq"] || i["action"]["seq"] == geometry["seq"]
            })
            .collect();
        assert_eq!(items.len(), 2);
        assert_eq!(items[0]["series_from_ns"], items[1]["series_from_ns"]);
        assert_eq!(items[0]["series_frames"], items[1]["series_frames"]);
    }
}
