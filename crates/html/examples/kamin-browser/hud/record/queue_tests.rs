//! The bounded channel to the writer: where lost lines are marked, their
//! numbers, the panel's count, and the last actions and frames of a stop that wait.

use super::tests::{kinds, lines, never, temp};
use super::*;

fn seq_range(l: &Value) -> (Option<u64>, Option<u64>) {
    (l["first_seq"].as_u64(), l["last_seq"].as_u64())
}

#[test]
fn a_stalled_writer_drops_lines_past_the_queue_and_writes_their_count() {
    let started = Instant::now();
    let (mut w, parts, rx) =
        writer::Writer::open(temp("queue"), json!({"kind": "header"}), LIMIT, started, 2).unwrap();
    // Nothing drains the channel yet, as when the disk stalls.
    for n in 0..5 {
        w.line(json!({"t": 0., "kind": "load", "n": n}));
    }
    assert_eq!(w.queue_dropped.load(Ordering::Relaxed), 3);
    w.spawn(parts, rx).unwrap();
    let l = lines(&w.finish(json!({})).unwrap());
    // The marker stands where the lines are missing: after the two kept.
    assert_eq!(
        kinds(&l),
        ["header", "load", "load", "queue_dropped", "end"],
        "{l:#?}"
    );
    let seq = |l: &Value| l["seq"].as_u64();
    assert_eq!((seq(&l[1]), seq(&l[2])), (Some(1), Some(2)));
    assert_eq!(
        (l[3]["lines"].as_u64(), seq_range(&l[3])),
        (Some(3), (Some(3), Some(5)))
    );
    assert_eq!(l[4]["queue_dropped"], 3);
    // The panel shows the loss.
    let mut r = Recorder::create(temp("queue-panel"), 1, json!({}), LIMIT, never).unwrap();
    r.writer.queue_dropped.store(7, Ordering::Relaxed);
    assert!(r.load(json!({})).contains("7 lines LOST"));
}

#[test]
fn a_gap_inside_the_session_is_marked_between_the_lines_around_it() {
    let started = Instant::now();
    let (mut w, parts, rx) =
        writer::Writer::open(temp("gap"), json!({"kind": "header"}), LIMIT, started, 2).unwrap();
    for n in 1..=3 {
        w.line(json!({"t": 0., "kind": "load", "n": n}));
    }
    w.spawn(parts, rx).unwrap();
    // Line 4 waits for the writer to drain the two queued before it.
    w.wait_for_room();
    w.line(json!({"t": 0., "kind": "load", "n": 4}));
    let l = lines(&w.finish(json!({})).unwrap());
    assert_eq!(
        kinds(&l),
        ["header", "load", "load", "queue_dropped", "load", "end"],
        "{l:#?}"
    );
    let n: Vec<_> = [1, 2, 4].iter().map(|&i| l[i]["seq"].as_u64()).collect();
    assert_eq!(n, [Some(1), Some(2), Some(4)]);
    assert_eq!(seq_range(&l[3]), (Some(3), Some(3)));
    assert_eq!(l[5]["queue_dropped"], 1);
}

#[test]
fn a_stop_while_the_disk_is_behind_writes_its_last_actions() {
    let path = temp("stop-full");
    let started = Instant::now();
    let (mut w, parts, rx) =
        writer::Writer::open(path.clone(), json!({"kind": "header"}), LIMIT, started, 1).unwrap();
    // The writer cannot drain until stop switches to the blocking path.
    w.spawn_stalled(parts, rx);
    let mut r = Recorder::with_writer(w, path, started, never);
    r.load(json!({}));
    for key in ["a", "b", "c"] {
        let at = Instant::now();
        r.action(
            "key",
            crate::origin::ActionStart::at(at, crate::origin::Origin::Dispatch(at)),
            json!({"key": key}),
        );
    }
    let l = lines(&r.stop().unwrap());
    assert_eq!(
        kinds(&l),
        ["header", "load", "action", "action", "action", "end"],
        "{l:#?}"
    );
    assert_eq!(l[4]["key"], "c");
    assert_eq!(l[5]["queue_dropped"], 0);
}

#[test]
fn a_stop_while_the_disk_is_behind_writes_its_last_frame() {
    let _one = tests::JOURNAL.lock().unwrap_or_else(|e| e.into_inner());
    let path = temp("stop-frame-full");
    let started = Instant::now();
    let (mut w, parts, rx) =
        writer::Writer::open(path.clone(), json!({"kind": "header"}), LIMIT, started, 1).unwrap();
    w.spawn_stalled(parts, rx);
    let mut r = Recorder::with_writer(w, path, started, never);
    r.load(json!({}));
    let at = Instant::now();
    r.last_frames(
        sample::Sample {
            rows: vec![sample::Row {
                draw_start: at,
                draw_end: at,
                dirty_at: Some(at),
                present_start: at,
                end: at,
            }],
            ..Default::default()
        },
        &[],
    );
    let l = lines(&r.stop().unwrap());
    assert_eq!(
        kinds(&l),
        ["header", "load", "frame", "checkpoint", "end"],
        "{l:#?}"
    );
    assert_eq!(l[4]["queue_dropped"], 0);
}
