//! Session recording of the test browser, as JSON lines in `records\` next
//! to the exe (`format` 2). Lines by `kind`:
//! - `header`: page, window, display, build, machine, the OS event clock step;
//! - `action`: one action of the owner (hover in/out with the element, press,
//!   release, wheel, key, resize, open). `t` is when the OS queued its event,
//!   `draw` the engine draw its work joins (as Blink's `frame_index`), `input`
//!   gpui's dispatch of it, `response` the frame that presented that draw:
//!   input delay, handling, presentation delay (DevTools' interaction parts)
//!   and the draw's wall time by root phase; `draw_shared_by`: actions whose
//!   work joined that draw (its phases are theirs together, `handling_ms`
//!   each one's own); or `no_response` and why;
//! - `frame`: a presented frame, the engine draws it painted, `invalidated_by`
//!   everything that asked for it (input dispatches with the actions joined
//!   to its draws, the profiler panel's own ticks, `other`), `cause` the
//!   first of input, panel, other present;
//! - `rebuild`: a draw that did work: nodes by kind, `top` (most nodes),
//!   `cause`, its phases; `load`: process and GPU once a second;
//! - `cut`: an older part was deleted at the size bound; `queue_dropped`:
//!   lines dropped while the disk was behind, placed where they are
//!   missing (`writer`); `end`.
//!
//! Every line the UI thread sends carries `seq`, its number from 1 counted
//! also for lines dropped: a gap in `seq` is exactly the lines lost (by the
//! `cut` of an older part or by a `queue_dropped` at the gap).
//!
//! Phases (`phases_ms`) are the document root's wall time from its attempt's
//! start, `phases_from_t`, to the close of its draw. gpui runs the document's
//! layout (`update_rendering`) in `Window::draw` before the window draw that
//! `draw_start_t`/`draw_ms` measure begins, so phases may exceed `draw_ms`.
//!
//! Actions are held until the panel's tick and written joined, after that
//! tick's frames, so `t` is not monotonic in the file: sort by it. Everything
//! is written on the writer's thread. Nothing listens or writes while off.
//!
//! Built and tested without `why-profiler`; only `input` (listeners, F9) needs it.

// The panel's listeners and F9: the only part that needs `why-profiler`.
#[cfg(feature = "why-profiler")]
#[path = "record/input.rs"]
pub mod input;
#[path = "record/join.rs"]
mod join;
#[cfg(test)]
#[path = "record/join_tests.rs"]
mod join_tests;
#[path = "record/parts.rs"]
mod parts;
#[cfg(test)]
#[path = "record/queue_tests.rs"]
mod queue_tests;
#[path = "sample.rs"]
pub mod sample;
#[path = "record/system.rs"]
mod system;
#[cfg(test)]
#[path = "record/tests.rs"]
mod tests;
#[cfg(all(test, feature = "why-profiler"))]
pub use tests::JOURNAL;
#[path = "record/writer.rs"]
mod writer;

use serde_json::{Value, json};
use std::{
    path::PathBuf,
    sync::atomic::Ordering,
    time::{Duration, Instant, SystemTime},
};

/// Bytes a session's parts may hold on disk (the `end` line aside).
const LIMIT: u64 = 256 << 20;
/// Pointer moves closer together than this are written as one.
const MOVE_EVERY: Duration = Duration::from_millis(50);
const FORMAT: u32 = 2;

pub struct Recorder {
    writer: writer::Writer,
    pub path: PathBuf,
    pub actions: u64,
    started: Instant,
    last_move: Option<Instant>,
    /// The node key under the pointer (hover in and out).
    under: Option<u64>,
    /// Actions waiting for their input dispatch and frame (`join`).
    pending: Vec<join::Pending>,
    /// The previous sample's input dispatches (a frame drawn after a tick
    /// was invalidated by an input of the sample before).
    inputs: Vec<sample::Input>,
    /// When the OS queued the event being handled now.
    os_time: fn() -> Option<Instant>,
    /// Set once the `end` line is written: the last part.
    closed: Option<PathBuf>,
}

/// Where sessions go: `records\` next to the exe (outside any checkout).
pub fn folder() -> PathBuf {
    let exe = std::env::current_exe().unwrap_or_default();
    exe.parent()
        .map_or_else(|| "records".into(), |d| d.join("records"))
}

impl Recorder {
    /// A new session file whose first line is `header`.
    pub fn start(header: Value) -> std::io::Result<Self> {
        let dir = folder();
        std::fs::create_dir_all(&dir)?;
        let unix =
            (SystemTime::now().duration_since(SystemTime::UNIX_EPOCH)).map_or(0, |d| d.as_secs());
        let path = dir.join(format!("session-{unix}.jsonl"));
        Self::create(path, unix, header, LIMIT, system::os_event_time)
    }

    fn create(
        path: PathBuf,
        unix: u64,
        header: Value,
        limit: u64,
        os_time: fn() -> Option<Instant>,
    ) -> std::io::Result<Self> {
        let mut line = json!({"t": 0.0, "kind": "header", "format": FORMAT, "unix": unix,
            "limit_bytes": limit, "engine_journal": true});
        merge(&mut line, header);
        let started = Instant::now();
        let writer = writer::Writer::start(path.clone(), line, limit, started)?;
        Ok(Self::with_writer(writer, path, started, os_time))
    }

    fn with_writer(
        writer: writer::Writer,
        path: PathBuf,
        started: Instant,
        os_time: fn() -> Option<Instant>,
    ) -> Self {
        Self {
            writer,
            path,
            actions: 0,
            started,
            last_move: None,
            under: None,
            pending: Vec::new(),
            inputs: Vec::new(),
            os_time,
            closed: None,
        }
    }

    /// Milliseconds of `at` since the session started; negative for an
    /// event the OS queued before the start and the UI thread handled after.
    pub fn ms(&self, at: Instant) -> f64 {
        match at.checked_duration_since(self.started) {
            Some(after) => ms(after),
            None => -ms(self.started - at),
        }
    }

    pub fn seconds(&self) -> u64 {
        self.started.elapsed().as_secs()
    }

    fn line(&self, line: Value) {
        self.writer.line(line);
    }

    /// One action of the owner handled at `at`, with its fields; the OS
    /// time of the event being handled is read now.
    pub fn action(&mut self, action: &str, at: Instant, fields: Value) {
        let os = (self.os_time)();
        self.action_at(action, at, os, fields);
    }

    fn action_at(&mut self, action: &str, at: Instant, os: Option<Instant>, fields: Value) {
        self.actions += 1;
        let mut line = json!({"action": action});
        merge(&mut line, fields);
        self.pending.push(join::Pending {
            at,
            os,
            draw: kamin_html::why::open_draw(),
            line,
            input: None,
            waited: 0,
        });
    }

    /// `true` when a pointer move at `at` is written (`MOVE_EVERY` apart).
    fn thin_move(&mut self, at: Instant) -> bool {
        let due = (self.last_move).is_none_or(|last| at.duration_since(last) >= MOVE_EVERY);
        if due {
            self.last_move = Some(at);
        }
        due
    }

    /// The process and GPU load sampled now; the panel's line about the session.
    pub fn load(&mut self, load: Value) -> String {
        let mut line = json!({"t": self.ms(Instant::now()), "kind": "load"});
        merge(&mut line, load);
        self.line(line);
        let mb = self.writer.bytes.load(Ordering::Relaxed) as f64 / (1024. * 1024.);
        let (s, n, at) = (self.seconds(), self.actions, self.path.display());
        let lost = match self.writer.queue_dropped.load(Ordering::Relaxed) {
            0 => String::new(),
            lost => format!("   {lost} lines LOST (disk behind)"),
        };
        format!("RECORD  {s} s   {n} actions   {mb:.1} MB{lost}   {at}")
    }

    /// Write the waiting actions and the `end` line once; the last part.
    fn close(&mut self, how: &str) -> PathBuf {
        if let Some(path) = &self.closed {
            return path.clone();
        }
        // The last actions are why the session stops (right after a
        // slowdown): they wait for room instead of being dropped, as the
        // `end` line does; the writer is joined next anyway.
        self.writer.wait_for_room();
        self.answer(&[], &[], true);
        let t = self.ms(Instant::now());
        let path =
            (self.writer).finish(json!({"t": t, "actions": self.actions, "stopped_by": how}));
        self.closed = Some(path.clone());
        path
    }

    /// Close the session (its last frames written by the caller first); the last part.
    pub fn stop(mut self) -> PathBuf {
        self.close("stop")
    }
}

/// A window or app closed without a stop: the session still ends.
impl Drop for Recorder {
    fn drop(&mut self) {
        self.close("drop");
    }
}

fn ms(d: Duration) -> f64 {
    (d.as_secs_f64() * 1e6).round() / 1000.
}

fn merge(line: &mut Value, fields: Value) {
    if let (Some(line), Value::Object(fields)) = (line.as_object_mut(), fields) {
        line.extend(fields);
    }
}

#[cfg(feature = "why-profiler")]
pub use system::header;
