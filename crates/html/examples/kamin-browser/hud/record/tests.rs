//! A session's file: the ring of parts at the bound, the end line, the
//! flush off the UI thread, and the joins of actions and frames.

use super::*;
use crate::hud::frames::{Input, Row, Sample};
use kamin_html::why::RebuildWork as Work;
use kamin_style::journal;
use std::sync::Mutex;

/// The engine journal is one per process: its tests take turns.
pub static JOURNAL: Mutex<()> = Mutex::new(());

pub(super) fn temp(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("kamin-record-{}-{name}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir.join("session.jsonl")
}

pub(super) fn lines(path: &std::path::Path) -> Vec<Value> {
    let text = std::fs::read_to_string(path).unwrap();
    text.lines()
        .map(|l| serde_json::from_str(l).unwrap())
        .collect()
}

fn kinds(lines: &[Value]) -> Vec<&str> {
    lines.iter().map(|l| l["kind"].as_str().unwrap()).collect()
}

fn never() -> Option<Instant> {
    None
}

#[test]
fn moves_are_thinned_and_a_stop_writes_the_waiting_actions_and_the_end() {
    let path = temp("stop");
    let mut r = Recorder::create(path.clone(), 7, json!({"page": "p.html"}), LIMIT, never).unwrap();
    let t0 = Instant::now();
    // An event queued before the start and handled after it is before 0.
    assert_eq!(r.ms(r.started - Duration::from_millis(5)), -5.);
    assert!(r.thin_move(t0));
    assert!(!r.thin_move(t0 + Duration::from_millis(10)));
    assert!(r.thin_move(t0 + MOVE_EVERY));
    r.action("press", t0, json!({"target": {"tag": "a"}}));
    r.load(json!({"cpu_core_pct": 1.5}));
    let saved = r.stop();
    let l = lines(&saved);
    assert_eq!(kinds(&l), ["header", "load", "action", "end"], "{l:#?}");
    assert_eq!(
        (l[0]["page"].as_str(), l[0]["unix"].as_u64()),
        (Some("p.html"), Some(7))
    );
    assert_eq!(l[2]["target"]["tag"], "a");
    assert_eq!(
        l[2]["no_response"],
        "the session ended before a frame presented its draw"
    );
    assert_eq!(
        (l[3]["actions"].as_u64(), l[3]["stopped_by"].as_str()),
        (Some(1), Some("stop"))
    );
}

#[test]
fn past_the_bound_the_oldest_part_goes_and_the_freshest_and_the_end_stay() {
    let path = temp("ring");
    let limit = 4096;
    let mut r = Recorder::create(path.clone(), 1, json!({}), limit, never).unwrap();
    for n in 0..200 {
        r.load(json!({"n": n, "pad": "x".repeat(40)}));
    }
    let last = r.stop();
    assert_ne!(last, path, "a later part holds the end");
    let l = lines(&last);
    assert_eq!(l[0]["kind"], "header", "each part starts with the header");
    assert_eq!(l[1]["kind"], "cut");
    let end = l.last().unwrap();
    assert_eq!(end["kind"], "end");
    // The freshest line is kept; what went is counted.
    assert_eq!(l[l.len() - 2]["n"], 199);
    assert!(end["dropped_lines"].as_u64() > Some(0), "{end}");
    assert!(!path.exists(), "the oldest part was deleted");
    let dir = path.parent().unwrap();
    let on_disk: u64 = (std::fs::read_dir(dir).unwrap())
        .map(|e| e.unwrap().metadata().unwrap().len())
        .sum();
    let end_bytes = end.to_string().len() as u64 + 1;
    assert!(on_disk <= limit + end_bytes, "{on_disk} on disk");
}

#[test]
fn lines_reach_the_disk_within_a_second_without_a_stop() {
    let path = temp("flush");
    let mut r = Recorder::create(path.clone(), 1, json!({}), LIMIT, never).unwrap();
    r.load(json!({"probe": 1}));
    let deadline = Instant::now() + Duration::from_secs(5);
    while std::fs::read_to_string(&path).unwrap().lines().count() < 2 {
        assert!(Instant::now() < deadline, "not flushed");
        std::thread::sleep(Duration::from_millis(50));
    }
    drop(r);
    // A recorder dropped without a stop still ends its file.
    let l = lines(&path);
    assert_eq!(l.last().unwrap()["stopped_by"], "drop", "{l:#?}");
}

#[test]
fn a_stalled_writer_drops_lines_past_the_queue_and_writes_their_count() {
    let path = temp("queue");
    let started = Instant::now();
    let (mut w, parts, rx) =
        writer::Writer::open(path.clone(), json!({"kind": "header"}), LIMIT, started, 2).unwrap();
    // Nothing drains the channel yet, as when the disk stalls.
    for n in 0..5 {
        w.line(json!({"t": 0., "kind": "load", "n": n}));
    }
    assert_eq!(w.queue_dropped.load(Ordering::Relaxed), 3);
    w.spawn(parts, rx).unwrap();
    let l = lines(&w.finish(json!({})));
    assert_eq!(
        kinds(&l),
        ["header", "queue_dropped", "load", "load", "end"],
        "{l:#?}"
    );
    assert_eq!(
        (l[1]["lines"].as_u64(), l[3]["n"].as_u64()),
        (Some(3), Some(1))
    );
    assert_eq!(l[4]["queue_dropped"], 3);
    // The panel shows the loss.
    let mut r = Recorder::create(temp("queue-panel"), 1, json!({}), LIMIT, never).unwrap();
    r.writer.queue_dropped.store(7, Ordering::Relaxed);
    assert!(r.load(json!({})).contains("7 lines LOST"));
}

#[test]
fn an_action_is_joined_to_its_input_dispatch_and_the_frame_of_its_draw() {
    let _one = JOURNAL.lock().unwrap_or_else(|e| e.into_inner());
    let _sub = journal::subscribe_thread();
    let _ = journal::take_frame_summaries();
    let path = temp("join");
    let mut r = Recorder::create(path.clone(), 1, json!({}), LIMIT, never).unwrap();
    let ms = Duration::from_millis;
    let before = Instant::now() + ms(20);
    let input = Input {
        start: before - ms(8),
        end: before - ms(2),
        invalidated: true,
    };
    let moved = Input {
        start: before - ms(19),
        end: before - ms(18),
        invalidated: false,
    };
    let draw = kamin_html::why::open_draw();
    r.action_at("press", before - ms(5), Some(before - ms(10)), json!({}));
    r.action_at("move", before - ms(18), Some(before - ms(20)), json!({}));
    journal::rebuild(Work::Style, 0, 2, "restyle", String::new);
    let phases = [ms(1), ms(0), ms(3), ms(0), ms(0), ms(2)];
    std::thread::sleep(ms(25));
    let start = Instant::now();
    journal::window_frame(true, Some((before, phases)));
    let end = Instant::now();
    // An action whose draw no frame has presented yet waits.
    r.action("key", end, json!({}));
    let frame = Row {
        draw_start: start,
        draw_end: end,
        dirty_at: Some(before - ms(3)),
        present_start: end,
        end: end + ms(3),
    };
    let tick = (end + ms(4), end + ms(5));
    let panel = Row {
        draw_start: end + ms(6),
        draw_end: end + ms(7),
        dirty_at: Some(end + ms(4)),
        present_start: end + ms(7),
        end: end + ms(8),
    };
    let sample = Sample {
        rows: vec![frame, panel],
        inputs: vec![moved, input],
        ..Default::default()
    };
    r.frames(sample, &[tick]);
    let l = lines(&r.stop());
    let find = |k: &str, f: &dyn Fn(&Value) -> bool| {
        l.iter()
            .find(|x| x["kind"] == k && f(x))
            .cloned()
            .unwrap_or_else(|| panic!("{k}: {l:#?}"))
    };
    let f = find("frame", &|x| x["draws"] == json!([draw]));
    assert_eq!(f["cause"], "input");
    assert_eq!(f["phases_ms"]["layout_as_root"], 3.);
    assert_eq!(
        find("frame", &|x| x["draws"] == json!([]))["cause"],
        "panel"
    );
    let rebuild = find("rebuild", &|x| x["draw"] == draw);
    assert_eq!(rebuild["cause"]["reason"], "restyle");
    assert_eq!(rebuild["phases_ms"]["paint"], 2.);
    let press = find("action", &|x| x["action"] == "press");
    assert_eq!(press["draw"], draw);
    let answer = &press["response"];
    assert_eq!(answer["input_delay_ms"], 2., "{press}");
    assert_eq!(answer["handling_ms"], 6., "{press}");
    assert!(
        answer["presentation_delay_ms"].as_f64() >= Some(5.),
        "{press}"
    );
    assert_eq!(answer["phases_ms"]["build"], 1., "{press}");
    assert_eq!(
        press["t"], press["input"]["os_t"],
        "t is the OS time of the event"
    );
    let moved = find("action", &|x| x["action"] == "move");
    assert_eq!(moved["no_response"], "the input asked for no frame");
    let key = find("action", &|x| x["action"] == "key");
    assert_eq!(
        key["no_response"],
        "the session ended before a frame presented its draw"
    );
}
