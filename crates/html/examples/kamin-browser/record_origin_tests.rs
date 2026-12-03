//! Follow real producer paths through the repository reader, without fixture actions.

use super::record_tests::{draw, open, read};
use crate::{app::Browser, hud::record::JOURNAL};
use gpui::{
    Entity, Modifiers, TestAppContext, TouchEvent, TouchId, TouchPhase, VisualTestContext, point,
    px, size,
};
use serde_json::Value;
use std::{
    path::PathBuf,
    process::Command,
    time::{Duration, Instant},
};

pub(super) fn stop(view: &Entity<Browser>, cx: &mut VisualTestContext) -> PathBuf {
    cx.update(|window, cx| {
        view.update(cx, |v, cx| {
            let path = v.hud.recorder.as_ref().unwrap().path.clone();
            v.toggle_record(window, cx);
            path
        })
    })
}

pub(super) fn summary(path: &PathBuf) -> Value {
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

pub(super) fn frame(cx: &mut VisualTestContext) {
    let handle = cx.update(|window, _| window.window_handle());
    cx.simulate_window_frame_request(handle, Default::default());
}

#[gpui::test]
fn dialog_completion_does_not_invent_a_geometry_action(cx: &mut TestAppContext) {
    let _one = JOURNAL.lock().unwrap_or_else(|e| e.into_inner());
    cx.executor().allow_parking();
    let (view, cx, _) = open(cx);
    let html = std::env::temp_dir().join(format!("kamin-dialog-{}.html", std::process::id()));
    std::fs::write(&html, "<p>selected file</p>").unwrap();
    // The mocked GPUI prompt exercises the shared completion without a native modal loop.
    cx.update(|window, cx| view.update(cx, |v, cx| v.prompt(true, window, cx)));
    assert!(cx.did_prompt_for_paths());
    cx.simulate_path_prompt_response(|_| Some(vec![html.clone()]));
    cx.run_until_parked();
    assert!(!cx.update(|_, cx| view.read(cx).dialog_open));
    frame(cx);
    cx.update(|window, cx| {
        view.update(cx, |v, cx| {
            v.resize(window, cx);
            v.resize(window, cx);
            v.relayout(window, cx);
        })
    });
    frame(cx);
    let path = stop(&view, cx);
    let report = summary(&path);
    let (_, raw) = read(&path);
    let actions: Vec<_> = raw.iter().filter(|r| r["kind"] == "action").collect();
    assert_eq!(actions.len(), 1, "{raw:?}");
    assert_eq!(actions[0]["action"], "open");
    assert_eq!(report["actions_without_dispatch"], 1);
    cx.update(|_, cx| view.update(cx, |v, _| v.file_watch = None));
    std::fs::remove_file(html).unwrap();
}

#[gpui::test]
fn touch_momentum_outside_dispatch_is_recorded_without_panicking(cx: &mut TestAppContext) {
    let _one = JOURNAL.lock().unwrap_or_else(|e| e.into_inner());
    let (view, cx, _) = open(cx);
    for (phase, y) in [
        (TouchPhase::Started, 500.),
        (TouchPhase::Moved, 460.),
        (TouchPhase::Moved, 420.),
        (TouchPhase::Moved, 380.),
        (TouchPhase::Ended, 380.),
    ] {
        cx.executor().advance_clock(Duration::from_millis(16));
        cx.simulate_event(TouchEvent {
            id: TouchId(1),
            phase,
            position: point(px(100.), px(y)),
            ..Default::default()
        });
    }
    cx.executor().advance_clock(Duration::from_millis(16));
    frame(cx);
    let path = stop(&view, cx);
    let report = summary(&path);
    let (_, raw) = read(&path);
    let inertia = raw
        .iter()
        .find(|r| r["action"] == "wheel" && r["origin"]["source"] == "gesture_inertia")
        .expect("momentum wheel");
    assert_eq!(inertia["origin"]["kind"], "autonomous");
    assert!(inertia["dispatch_id"].is_null());
    assert!(report["actions_without_dispatch"].as_u64() > Some(0));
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
    let neighbor = directory.join("neighbor.css");
    std::fs::write(&neighbor, "before").unwrap();
    std::fs::write(&html, "<p>before</p>").unwrap();
    cx.update(|window, cx| view.update(cx, |v, cx| v.open(html.clone(), window, cx)));
    frame(cx);
    let before = cx.update(|_, cx| view.read(cx).stamp);
    let (noticed, received) = std::sync::mpsc::channel();
    *crate::source_event::PROBE.lock().unwrap() =
        Some((crate::origin::Source::FileWatcher, noticed));
    std::fs::write(&neighbor, "changed neighbor").unwrap();
    let source_at = received.recv_timeout(Duration::from_secs(5)).unwrap();
    std::thread::sleep(Duration::from_millis(30));
    let target_at = cx.update(|_, cx| {
        view.read(cx)
            .hud
            .recorder
            .as_ref()
            .unwrap()
            .ms(Instant::now())
    });
    std::fs::write(&html, "<p>after file watcher changed the page</p>").unwrap();
    *crate::source_event::PROBE.lock().unwrap() = None;
    // Block the real GUI consumer while the OS callback queues the source event.
    let busy = Instant::now();
    std::thread::sleep(Duration::from_millis(30));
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
    assert!(action["t"].as_f64().unwrap() >= target_at, "{action}");
    assert!(source_at <= busy);
    assert!(action["response"]["total_ms"].as_f64().unwrap() >= 30.);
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
    std::fs::remove_file(neighbor).unwrap();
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
    // The test platform stores resize requests but delivers no callback itself.
    let actual = cx.update(|window, _| window.bounds().size);
    cx.update(|window, cx| view.update(cx, |v, cx| v.relayout(window, cx)));
    cx.simulate_resize(actual);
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
