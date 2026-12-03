//! Follow real producer paths through the repository reader, without fixture actions.

use super::record_tests::{draw, open, read};
use crate::{app::Browser, hud::record::JOURNAL};
use gpui::{Entity, Modifiers, TestAppContext, VisualTestContext, px, size};
use serde_json::Value;
use std::{
    path::PathBuf,
    process::Command,
    time::{Duration, Instant},
};

fn stop(view: &Entity<Browser>, cx: &mut VisualTestContext) -> PathBuf {
    cx.update(|window, cx| {
        view.update(cx, |v, cx| {
            let path = v.hud.recorder.as_ref().unwrap().path.clone();
            v.toggle_record(window, cx);
            path
        })
    })
}

fn summary(path: &PathBuf) -> Value {
    let output = Command::new("python")
        .args([
            "-I",
            concat!(env!("CARGO_MANIFEST_DIR"), "/../../tools/record-session.py"),
        ])
        .arg(path)
        .arg("--json")
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let value: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(value["counts_status"], "exact", "{value}");
    assert_eq!(value["warnings"], serde_json::json!([]), "{value}");
    value
}

fn frame(cx: &mut VisualTestContext) {
    let handle = cx.update(|window, _| window.window_handle());
    cx.simulate_window_frame_request(handle, Default::default());
}

#[gpui::test]
fn file_watcher_reload_reaches_reader_as_an_autonomous_action(cx: &mut TestAppContext) {
    let _one = JOURNAL.lock().unwrap_or_else(|e| e.into_inner());
    // The operating-system watcher wakes from a real I/O thread.
    cx.executor().allow_parking();
    let (view, cx, _) = open(cx);
    let directory = std::env::temp_dir().join(format!("kamin-origin-{}", std::process::id()));
    std::fs::create_dir_all(&directory).unwrap();
    let html = directory.join("watched.html");
    std::fs::write(&html, "<p>before</p>").unwrap();
    cx.update(|window, cx| view.update(cx, |v, cx| v.open(html.clone(), window, cx)));
    frame(cx);
    let before = cx.update(|_, cx| view.read(cx).stamp);
    std::fs::write(&html, "<p>after file watcher changed the page</p>").unwrap();
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        cx.run_until_parked();
        if cx.update(|_, cx| view.read(cx).stamp != before) {
            break;
        }
        assert!(Instant::now() < deadline, "file watcher did not reload");
        std::thread::sleep(Duration::from_millis(20));
    }
    frame(cx);
    let path = stop(&view, cx);
    let report = summary(&path);
    let (_, raw) = read(&path);
    let action = raw
        .iter()
        .find(|r| r["origin"]["source"] == "file_watcher")
        .unwrap();
    assert_eq!(action["action"], "open");
    assert_eq!(action["origin"]["kind"], "autonomous");
    assert!(action["dispatch_id"].is_null());
    let item = report["actions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["action"]["seq"] == action["seq"])
        .unwrap();
    assert!(item["series_frames"].as_u64() > Some(0), "{report}");
    cx.update(|_, cx| {
        view.update(cx, |v, _| {
            v.file_watch = None;
            v.current = None;
        })
    });
    std::fs::remove_file(html).unwrap();
    std::fs::remove_dir(directory).unwrap();
}

#[gpui::test]
fn preset_click_and_its_resize_share_the_reader_series(cx: &mut TestAppContext) {
    let _one = JOURNAL.lock().unwrap_or_else(|e| e.into_inner());
    let (view, cx, _) = open(cx);
    cx.simulate_resize(size(px(2400.), px(700.)));
    draw(cx);
    let button = cx
        .debug_bounds("preset-800")
        .expect("visible preset button");
    cx.simulate_click(button.center(), Modifiers::default());
    frame(cx);
    let path = stop(&view, cx);
    let report = summary(&path);
    let (_, raw) = read(&path);
    let release = raw.iter().find(|r| r["action"] == "release").unwrap();
    let resize = raw
        .iter()
        .find(|r| r["action"] == "resize" && r["origin"]["kind"] == "dispatch")
        .unwrap();
    assert!(release["dispatch_id"].is_string(), "{raw:?}");
    assert_eq!(resize["dispatch_id"], release["dispatch_id"], "{raw:?}");
    let items: Vec<_> = report["actions"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|i| i["action"]["seq"] == release["seq"] || i["action"]["seq"] == resize["seq"])
        .collect();
    assert_eq!(items.len(), 2);
    assert_eq!(items[0]["series_from_ns"], items[1]["series_from_ns"]);
    assert_eq!(items[0]["series_until_ns"], items[1]["series_until_ns"]);
    assert_eq!(items[0]["series_frames"], items[1]["series_frames"]);
    assert!(items[0]["series_frames"].as_u64() > Some(0), "{report}");
    assert!(
        items.iter().all(|i| i["worst_frame"].is_object()),
        "{report}"
    );
}
