//! Count aggregation work through frame and action serialization, without window edges.

use super::sample::{Input, Row, Sample};
use super::tests::{JOURNAL, lines, temp};
use super::*;
use kamin_style::journal;

#[test]
fn html_fallback_aggregates_once_per_frame_not_per_waiting_action() {
    let _one = JOURNAL.lock().unwrap_or_else(|e| e.into_inner());
    let _sub = journal::subscribe_thread();
    let _ = journal::take_frame_summaries();
    let mut r = Recorder::create(temp("frame-count-cache"), 1, json!({}), LIMIT, || None).unwrap();
    let t0 = Instant::now();
    let _ = kamin_html::why::open_draw();
    let inputs: Vec<_> = (0..80_u64)
        .map(|n| Input {
            start: t0 + Duration::from_nanos(n),
            end: t0 + Duration::from_nanos(n + 1),
            invalidated: n < 78,
        })
        .collect();
    for input in &inputs {
        r.action_input(
            "move",
            crate::origin::ActionStart::at(t0, crate::origin::Origin::Dispatch(input.start)),
            None,
            json!({}),
        );
    }
    let began = Instant::now();
    let start = Instant::now();
    journal::window_frame(true, Some((began, [Duration::ZERO; 6])));
    let end = Instant::now();
    let before = identity::FRAME_COUNT_CALLS.with(|calls| calls.get());
    r.frames(
        Sample {
            rows: vec![Row {
                draw_start: start,
                draw_end: end,
                dirty_at: Some(t0),
                present_start: end,
                end,
            }],
            inputs,
            ..Default::default()
        },
        &[],
    );
    assert_eq!(
        identity::FRAME_COUNT_CALLS.with(|calls| calls.get()) - before,
        1
    );
    let rows = lines(&r.stop().unwrap());
    let responses: Vec<_> = rows.iter().filter(|r| r["response"].is_object()).collect();
    assert_eq!(responses.len(), 78);
    for action in responses {
        assert_eq!(action["response"]["link_source"], "html_draw");
        assert_eq!(action["response"]["draw_candidates"], 80);
        assert_eq!(action["response"]["draw_shared_by"], 78);
        assert_eq!(action["response"]["draw_dispatches"], 78);
    }
}
