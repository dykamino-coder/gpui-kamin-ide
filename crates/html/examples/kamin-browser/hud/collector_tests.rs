//! The real window collector must deliver its final observed submission once.

use super::{
    record::JOURNAL,
    record_tests::{open, read},
};
use crate::viewport;
use gpui::{
    Modifiers, TestAppContext, point,
    profiler::{Instant, WindowProfiler},
    px,
};

fn final_submission(cx: &mut TestAppContext, close_window: bool) {
    let _one = JOURNAL.lock().unwrap_or_else(|e| e.into_inner());
    let (view, cx, _) = open(cx);
    cx.update(|_, cx| {
        view.update(cx, |v, _| {
            v.hud.recorder.as_mut().unwrap().stall_writer_for_test();
        })
    });
    let left = cx.update(|_, cx| 1200. - view.read(cx).viewport.0);
    // Test windows do not submit to a native renderer. Emit its observable
    // journal boundary around the real HTML paint, through WindowProfiler.
    let mut profiler =
        cx.update(|window, _| WindowProfiler::new(window.window_handle().window_id()).unwrap());
    profiler.begin_draw();
    cx.simulate_mouse_move(
        point(px(left + 20.), px(viewport::TOOLBAR_HEIGHT + 20.)),
        None,
        Modifiers::default(),
    );
    profiler.end_draw(None, 1);
    let submitted = Instant::now();
    profiler.record_present(submitted, submitted, true, false, false);
    profiler.record_present(submitted, submitted, true, false, false);
    let path = cx.update(|_, cx| view.read(cx).hud.recorder.as_ref().unwrap().path.clone());
    if close_window {
        drop(view);
        cx.update(|window, _| window.remove_window());
        cx.run_until_parked();
    } else {
        cx.update(|window, cx| view.update(cx, |v, cx| v.toggle_record(window, cx)));
    }
    let (text, rows) = read(&path);
    let frames: Vec<_> = rows.iter().filter(|r| r["kind"] == "frame").collect();
    assert_eq!(frames.len(), 1, "{text}");
    let hover = rows.iter().find(|r| r["action"] == "hover").unwrap();
    assert_eq!(hover["response"]["frame_t"], frames[0]["t"], "{text}");
    assert_eq!(hover["response"]["presentation_status"], "unconfirmed");
    assert!(
        frames[0]["root_intervals"].as_array().unwrap().len() > 0,
        "{text}"
    );
    assert_eq!(
        rows.iter()
            .filter(|r| r["kind"] == "present_without_draw")
            .count(),
        1,
        "{text}"
    );
    assert_eq!(
        rows.iter().filter(|r| r["kind"] == "end").count(),
        1,
        "{text}"
    );
    assert_eq!(rows.last().unwrap()["kind"], "end");
    assert_eq!(rows.last().unwrap()["frames"], 1);
    assert_eq!(rows.last().unwrap()["queue_dropped"], 0);
}

#[gpui::test]
fn f9_drains_the_observed_final_frame_and_unpaired_submission(cx: &mut TestAppContext) {
    final_submission(cx, false);
}

#[gpui::test]
fn closing_the_window_drains_the_observed_final_frame_and_unpaired_submission(
    cx: &mut TestAppContext,
) {
    final_submission(cx, true);
}
