//! Exclusive creation and delivery of writer failures to the caller.

use super::tests::{lines, never, temp};
use super::*;

impl Recorder {
    /// A real collector stop must release a full channel before draining frames.
    pub(crate) fn stall_writer_for_test(&mut self) {
        let path = temp("collector-full");
        let (mut w, parts, rx) = writer::Writer::open(
            path.clone(),
            json!({"kind": "header", "format": 2}),
            LIMIT,
            self.started,
            1,
        )
        .unwrap();
        w.spawn_stalled(parts, rx);
        self.writer = w;
        self.path = path;
        self.load(json!({}));
    }
}

#[test]
fn starting_the_same_file_twice_cannot_destroy_a_saved_session() {
    let path = temp("exclusive");
    let first = Recorder::create(path.clone(), 1, json!({}), LIMIT, never).unwrap();
    let saved = first.stop().unwrap();
    let original = std::fs::read(&saved).unwrap();
    let second = Recorder::create(path.clone(), 1, json!({}), LIMIT, never);
    assert!(second.is_err());
    assert_eq!(std::fs::read(path).unwrap(), original);
}

#[test]
fn end_has_the_last_sender_sequence_and_frame_count() {
    let r = Recorder::create(temp("terminal-count"), 1, json!({}), LIMIT, never).unwrap();
    r.line(json!({"kind": "load", "t": 1}));
    let rows = lines(&r.stop().unwrap());
    assert_eq!(rows.last().unwrap()["last_seq"], 1);
    assert_eq!(rows.last().unwrap()["frames"], 0);
}

struct FlushFails;
impl std::io::Write for FlushFails {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        Ok(bytes.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Err(std::io::Error::other("injected flush failure"))
    }
}

#[test]
fn final_flush_failure_reaches_stop_and_is_cached() {
    let path = temp("flush-error");
    let now = Instant::now();
    let (mut w, mut parts, rx) =
        writer::Writer::open(path.clone(), json!({}), LIMIT, now, 2).unwrap();
    parts.out = std::io::BufWriter::new(Box::new(FlushFails));
    w.spawn(parts, rx).unwrap();
    let mut r = Recorder::with_writer(w, path, now, never);
    let first = r.close("test");
    assert!(
        first
            .as_ref()
            .unwrap_err()
            .contains("injected flush failure")
    );
    assert_eq!(r.close("test again"), first);
}

#[test]
fn nanosecond_rounding_uses_the_integer_source_before_float_conversion() {
    for micros in 0..1_000_000_u64 {
        let nanos = micros * 1000 + 500;
        assert_eq!(ms(Duration::from_nanos(nanos)), (micros + 1) as f64 / 1000.);
    }
}

#[test]
fn writer_nanosecond_grid_remains_exact_in_the_repository_reader() {
    use crate::origin::{ActionStart, Origin, Source};
    let mut r = Recorder::create(temp("time-grid"), 1, json!({}), LIMIT, never).unwrap();
    // Windows Instant cannot precede uptime zero; shift the test origin forward.
    r.started += Duration::from_nanos(u64::MAX);
    let mut grid = vec![0, 1, 499, 500, 501, 999, 1000, 125_000_500, u64::MAX];
    for boundary in [
        1_u64 << 32,
        1 << 53,
        (1 << 43) * 1_000_000,
        1 << 63,
        u64::MAX - 1000,
    ] {
        grid.extend((0..=1000).step_by(100).map(|n| boundary.saturating_add(n)));
    }
    for nanos in grid {
        for negative in [false, true] {
            let d = Duration::from_nanos(nanos);
            let at = if negative {
                r.started - d
            } else {
                r.started + d
            };
            r.action(
                "open",
                ActionStart::at(at, Origin::Autonomous(Source::FileWatcher)),
                json!({}),
            );
        }
    }
    let path = r.stop().unwrap();
    crate::hud::record_origin_tests::summary(&path);
}
