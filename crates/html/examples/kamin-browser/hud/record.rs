//! Session recording of the test browser: the owner's actions with their
//! times and the element they reached, the engine's answer frame by frame
//! (presented frames, and what each frame rebuilt and why from the engine
//! journal) and the load once a second, as JSON lines in a bounded file in
//! `records\` next to the exe. Nothing is listened to or written while off.
//! `ab_tools.py session <file>` reads it.

#[path = "record/input.rs"]
pub mod input;
#[path = "record/system.rs"]
mod system;

use serde_json::{Value, json};
use std::{
    fs::File,
    io::{BufWriter, Write},
    path::PathBuf,
    time::{Duration, Instant, SystemTime},
};

/// Bytes a session file may hold; later lines are counted, not written.
const LIMIT: u64 = 256 << 20;
/// Pointer moves closer together than this are written as one.
const MOVE_EVERY: Duration = Duration::from_millis(50);

pub struct Recorder {
    out: BufWriter<File>,
    pub path: PathBuf,
    pub bytes: u64,
    /// Lines past `LIMIT` or that failed to write.
    pub dropped: u64,
    pub actions: u64,
    started: Instant,
    last_move: Option<Instant>,
    /// The node key under the pointer (hover in and out).
    under: Option<u64>,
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
        Self::create(dir.join(format!("session-{unix}.jsonl")), unix, header)
    }

    fn create(path: PathBuf, unix: u64, header: Value) -> std::io::Result<Self> {
        let mut this = Self {
            out: BufWriter::new(File::create(&path)?),
            path,
            bytes: 0,
            dropped: 0,
            actions: 0,
            started: Instant::now(),
            last_move: None,
            under: None,
        };
        let mut line = json!({"t": 0.0, "kind": "header", "unix": unix, "limit_bytes": LIMIT});
        merge(&mut line, header);
        this.line(line);
        Ok(this)
    }

    /// Milliseconds of `at` since the session started.
    pub fn ms(&self, at: Instant) -> f64 {
        let ms = at.saturating_duration_since(self.started).as_secs_f64() * 1000.;
        (ms * 1000.).round() / 1000.
    }

    pub fn seconds(&self) -> u64 {
        self.started.elapsed().as_secs()
    }

    pub fn line(&mut self, line: Value) {
        let text = line.to_string();
        let n = text.len() as u64 + 1;
        if self.bytes + n > LIMIT || writeln!(self.out, "{text}").is_err() {
            self.dropped += 1;
            return;
        }
        self.bytes += n;
    }

    /// One action of the owner at `at`, with its fields.
    pub fn action(&mut self, action: &str, at: Instant, fields: Value) {
        self.actions += 1;
        let mut line = json!({"t": self.ms(at), "kind": "action", "action": action});
        merge(&mut line, fields);
        self.line(line);
    }

    /// `true` when a pointer move at `at` is written (`MOVE_EVERY` apart).
    fn thin_move(&mut self, at: Instant) -> bool {
        let due = (self.last_move).is_none_or(|last| at.duration_since(last) >= MOVE_EVERY);
        if due {
            self.last_move = Some(at);
        }
        due
    }

    /// The frames the engine presented and the frames that did work since the last call.
    pub fn frames(&mut self, presented: &[super::frames::Row], skipped: u32, lost: u64) {
        for row in presented {
            let line = json!({"t": self.ms(row.end), "kind": "frame",
                "draw_ms": ms(row.draw), "present_ms": ms(row.present),
                "dirty_to_present_ms": row.dirty.map(ms)});
            self.line(line);
        }
        let (worked, more) = kamin_html::why::take_frame_summaries();
        for s in worked {
            let top = s.top.map(|((work, source, reason), nodes)| {
                json!({"work": work.name(), "source": source, "reason": reason, "nodes": nodes})
            });
            let nodes: serde_json::Map<String, Value> = (kamin_html::why::REBUILD_WORKS.iter())
                .zip(s.nodes)
                .map(|(k, n)| ((*k).to_owned(), json!(n)))
                .collect();
            let t = s.at.map_or(0., |at| self.ms(at));
            self.line(
                json!({"t": t, "kind": "rebuild", "draw": s.draw, "built": s.built,
                "miss": s.miss, "nodes": nodes, "top": top, "layout_calls": s.layout_calls}),
            );
        }
        if skipped > 0 || lost > 0 || more > 0 {
            let t = self.ms(Instant::now());
            self.line(json!({"t": t, "kind": "skipped", "frames": skipped,
                "lost_entries": lost, "rebuild_frames_past_bound": more}));
        }
    }

    /// The process and GPU load sampled now; the panel's line about the session.
    pub fn load(&mut self, load: Value) -> String {
        let mut line = json!({"t": self.ms(Instant::now()), "kind": "load"});
        merge(&mut line, load);
        self.line(line);
        let mb = self.bytes as f64 / (1024. * 1024.);
        let (s, n, at) = (self.seconds(), self.actions, self.path.display());
        format!("RECORD  {s} s   {n} actions   {mb:.1} MB   {at}")
    }

    /// Close the session; its path.
    pub fn stop(mut self) -> PathBuf {
        let t = self.ms(Instant::now());
        let (bytes, dropped, actions) = (self.bytes, self.dropped, self.actions);
        self.line(
            json!({"t": t, "kind": "end", "bytes": bytes, "dropped_lines": dropped,
            "actions": actions}),
        );
        let _ = self.out.flush();
        self.path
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

pub use system::header;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_session_is_json_lines_with_thinned_moves_and_an_end() {
        let path = std::env::temp_dir().join(format!("kamin-record-{}.jsonl", std::process::id()));
        let mut r = Recorder::create(path.clone(), 7, json!({"page": "probe.html"})).unwrap();
        let t0 = Instant::now();
        assert!(r.thin_move(t0));
        assert!(!r.thin_move(t0 + Duration::from_millis(10)));
        assert!(r.thin_move(t0 + MOVE_EVERY));
        r.action("press", t0, json!({"target": {"tag": "a"}}));
        r.load(json!({"cpu_core_pct": 1.5}));
        let saved = r.stop();
        let text = std::fs::read_to_string(&saved).unwrap();
        let _ = std::fs::remove_file(&saved);
        let lines: Vec<Value> = text
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        let kinds: Vec<&str> = lines.iter().map(|l| l["kind"].as_str().unwrap()).collect();
        assert_eq!(kinds, ["header", "action", "load", "end"]);
        assert_eq!(
            (lines[0]["page"].as_str(), lines[0]["unix"].as_u64()),
            (Some("probe.html"), Some(7))
        );
        assert_eq!(lines[1]["action"], "press");
        assert_eq!(lines[1]["target"]["tag"], "a");
        assert_eq!(lines[3]["actions"], 1);
        assert_eq!(lines[3]["bytes"].as_u64(), Some(r_bytes(&text, 3)));
    }

    /// Bytes of the first `n` lines with their line ends.
    fn r_bytes(text: &str, n: usize) -> u64 {
        text.lines().take(n).map(|l| l.len() as u64 + 1).sum()
    }
}
