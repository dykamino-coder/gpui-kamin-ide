//! A frame asked for by inputs and the panel together, two actions sharing
//! one draw, and the place of the draw's phases on the session's clock.

use super::sample::{Input, Row, Sample};
use super::tests::{JOURNAL, lines, temp};
use super::*;
use crate::origin::Origin;
use kamin_html::why::RebuildWork as Work;
use kamin_style::journal;

fn never() -> Option<Instant> {
    None
}

#[test]
fn dense_candidates_count_only_linked_actions_and_unique_exact_dispatches() {
    let _one = JOURNAL.lock().unwrap_or_else(|e| e.into_inner());
    let mut r = Recorder::create(temp("dense-identity"), 1, json!({}), LIMIT, never).unwrap();
    let start = Instant::now();
    let mut inputs = Vec::new();
    for n in 0..1200_u64 {
        let id = start + Duration::from_nanos(n / 2);
        if n % 2 == 0 {
            inputs.push(Input {
                start: id,
                end: id + Duration::from_millis(1),
                invalidated: n < 600,
            });
        }
        r.action_input(
            "move",
            crate::origin::ActionStart::at(start, Origin::Dispatch(id)),
            None,
            json!({}),
        );
    }
    // All handler times overlap all dispatches; only the captured identity can join them.
    let links = identity::Links::collect(&mut r.pending, &inputs, &Default::default());
    assert_eq!(links.0.len(), 1);
    let count = links.0.values().next().unwrap();
    assert_eq!(
        (count.candidates, count.linked, count.dispatches.len()),
        (1200, 600, 300)
    );
    for (p, n) in r.pending.iter().zip(0..1200_u64) {
        assert_eq!(p.input.unwrap().start, start + Duration::from_nanos(n / 2));
    }
    let draw = r.pending[0].draw;
    r.pending[0].draw = draw + 1;
    let windows = inputs
        .iter()
        .filter(|i| i.invalidated)
        .map(|i| (i.start, start))
        .collect();
    let links = identity::Links::collect(&mut r.pending, &inputs, &windows);
    assert_eq!(links.for_frame(start, [draw].into_iter()), (1200, 600, 300));
    assert_eq!(
        links.for_frame(start, [draw, draw + 1].into_iter()),
        (1200, 600, 300)
    );
    assert_eq!(links.for_frame(start, std::iter::empty()), (600, 600, 300));
    assert_eq!(
        links.for_frame(start + Duration::from_secs(1), [draw, draw + 1].into_iter()),
        (1200, 600, 300)
    );
}

#[test]
fn window_links_preserve_all_html_candidates() {
    let _one = JOURNAL.lock().unwrap_or_else(|e| e.into_inner());
    let _sub = journal::subscribe_thread();
    let _ = journal::take_frame_summaries();
    let mut r = Recorder::create(temp("window-candidates"), 1, json!({}), LIMIT, never).unwrap();
    let t0 = Instant::now();
    let draw = kamin_html::why::open_draw();
    let inputs: Vec<_> = (0..42_u64)
        .map(|n| Input {
            start: t0 + Duration::from_nanos(n),
            end: t0 + Duration::from_nanos(n + 1),
            invalidated: n < 40,
        })
        .collect();
    for n in 0..80 {
        let id = if n < 76 { n / 2 } else { n - 38 };
        r.action_input(
            "move",
            crate::origin::ActionStart::at(t0, Origin::Dispatch(inputs[id].start)),
            None,
            json!({}),
        );
    }
    journal::rebuild(Work::Style, 0, 2, "restyle", String::new);
    let began = Instant::now();
    let start = Instant::now();
    journal::window_frame(true, Some((began, [Duration::ZERO; 6])));
    let end = Instant::now();
    r.frames(
        Sample {
            rows: vec![Row {
                draw_start: start,
                draw_end: end,
                dirty_at: Some(t0),
                present_start: end,
                end,
            }],
            frame_inputs: inputs[..40].iter().map(|i| (i.start, start)).collect(),
            inputs,
            ..Default::default()
        },
        &[],
    );
    let l = lines(&r.stop().unwrap());
    let frame = l.iter().find(|l| l["kind"] == "frame").unwrap();
    assert_eq!(frame["draws"], json!([draw]));
    assert_eq!(
        frame["invalidated_by"],
        json!([{
            "by": "input", "inputs": 40, "actions": 78, "candidates": 80, "dispatches": 40
        }])
    );
    let responses: Vec<_> = l.iter().filter(|l| l["response"].is_object()).collect();
    assert_eq!(responses.len(), 78);
    for action in responses {
        let response = &action["response"];
        assert_eq!(response["link_source"], "window_invalidation");
        assert_eq!(response["draw_candidates"], 80);
        assert_eq!(response["draw_shared_by"], 78);
        assert_eq!(response["draw_dispatches"], 40);
    }
}

#[test]
fn a_frame_lists_every_invalidation_and_actions_sharing_a_draw_keep_their_own_handling() {
    let _one = JOURNAL.lock().unwrap_or_else(|e| e.into_inner());
    let _sub = journal::subscribe_thread();
    let _ = journal::take_frame_summaries();
    let path = temp("causes");
    let mut r = Recorder::create(path, 1, json!({}), LIMIT, never).unwrap();
    let ms = Duration::from_millis;
    let t0 = Instant::now();
    // The panel's tick invalidates first; two inputs follow before the draw.
    let tick = (t0, t0 + ms(1));
    let hover = Input {
        start: t0 + ms(2),
        end: t0 + ms(5),
        invalidated: true,
    };
    let press = Input {
        start: t0 + ms(6),
        end: t0 + ms(13),
        invalidated: true,
    };
    let draw = kamin_html::why::open_draw();
    let no_frame = Input {
        start: t0 + ms(14),
        end: t0 + ms(16),
        invalidated: false,
    };
    for (name, at, input) in [
        ("hover", t0 + ms(3), hover),
        ("press", t0 + ms(7), press),
        ("move", t0 + ms(15), no_frame),
    ] {
        r.action_input(
            name,
            crate::origin::ActionStart::at(at, Origin::Dispatch(input.start)),
            None,
            json!({}),
        );
    }
    journal::rebuild(Work::Style, 0, 2, "restyle", String::new);
    // The root's attempt begins in `update_rendering`, before the window draw.
    let began = t0 + ms(14);
    std::thread::sleep(ms(20));
    let start = Instant::now();
    journal::window_frame(
        true,
        Some((began, [ms(1), ms(0), ms(4), ms(0), ms(0), ms(1)])),
    );
    let end = Instant::now();
    let frame = Row {
        draw_start: start,
        draw_end: end,
        dirty_at: Some(t0 + Duration::from_micros(500)),
        present_start: end,
        end: end + ms(2),
    };
    let sample = Sample {
        rows: vec![frame],
        inputs: vec![hover, press, no_frame],
        ..Default::default()
    };
    r.frames(sample, &[tick]);
    let began_t = r.ms(began);
    let l = lines(&r.stop().unwrap());
    let find = |k: &str, f: &dyn Fn(&Value) -> bool| {
        (l.iter().find(|x| x["kind"] == k && f(x)).cloned())
            .unwrap_or_else(|| panic!("{k}: {l:#?}"))
    };
    let f = find("frame", &|x| x["draws"] == json!([draw]));
    // Not «the panel caused it»: the inputs did, the tick came along.
    assert_eq!(f["cause"], "input", "{f}");
    assert_eq!(
        f["invalidated_by"],
        json!([{"by": "input", "inputs": 2, "actions": 2, "candidates": 3, "dispatches": 2}, {"by": "panel", "ticks": 1}])
    );
    // The phases began before the window draw: readable from the file.
    let (from, draw_start) = (f["phases_from_t"].as_f64(), f["draw_start_t"].as_f64());
    assert_eq!(from, Some(began_t), "{f}");
    assert!(from < draw_start, "{f}");
    let rebuild = find("rebuild", &|x| x["draw"] == draw);
    assert_eq!(rebuild["phases_from_t"], f["phases_from_t"]);
    for (action, handling) in [("hover", 3.), ("press", 7.)] {
        let a = find("action", &|x| x["action"] == action);
        let response = &a["response"];
        assert_eq!(response["handling_ms"], handling, "{a}");
        assert_eq!(response["draw_shared_by"], 2, "{a}");
        assert_eq!(response["phases_from_t"], f["phases_from_t"], "{a}");
    }
}

#[test]
fn a_dispatch_that_did_not_invalidate_cannot_hide_an_unknown_first_invalidation() {
    let _one = JOURNAL.lock().unwrap_or_else(|e| e.into_inner());
    let mut r = Recorder::create(temp("unmarked-input"), 1, json!({}), LIMIT, never).unwrap();
    let at = Instant::now();
    let input = Input {
        start: at,
        end: at + Duration::from_millis(2),
        invalidated: false,
    };
    let row = Row {
        draw_start: input.end,
        draw_end: input.end,
        dirty_at: Some(at + Duration::from_millis(1)),
        present_start: input.end,
        end: input.end,
    };
    r.frames(
        Sample {
            rows: vec![row],
            inputs: vec![input],
            ..Default::default()
        },
        &[],
    );
    let l = lines(&r.stop().unwrap());
    let frame = l.iter().find(|l| l["kind"] == "frame").unwrap();
    assert_eq!(frame["invalidated_by"], json!([{"by": "other"}]));
}
