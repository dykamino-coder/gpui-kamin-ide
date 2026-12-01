//! The writer of a session file. Lines go over a channel to the writer's
//! own thread, which serializes and writes them and flushes once a second:
//! the UI thread, whose frames the session measures, only sends. The file
//! stays within `limit` bytes as a ring of two parts: past half the limit a
//! new part starts with the header again and a `cut` line with the lines
//! and bytes of the older part it deleted, so the freshest half is never
//! lost (a session is stopped right after the slowdown it shows). The `end`
//! line is written whatever the limit, at `finish` or when dropped.

use serde_json::{Value, json};
use std::{
    fs::File,
    io::{BufWriter, Write},
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant},
};

const FLUSH_EVERY: Duration = Duration::from_secs(1);

enum Msg {
    Line(Value),
    End(Value),
}

pub struct Writer {
    tx: Option<mpsc::Sender<Msg>>,
    thread: Option<thread::JoinHandle<PathBuf>>,
    /// Bytes on disk now, all parts.
    pub bytes: Arc<AtomicU64>,
    /// The first part.
    pub path: PathBuf,
}

/// The parts on disk and their counts (the writer thread's own).
struct Parts {
    first: PathBuf,
    header: String,
    limit: u64,
    out: BufWriter<File>,
    part: (u32, PathBuf, u64, u64),
    /// The older part kept: its path, bytes and lines.
    older: Option<(PathBuf, u64, u64)>,
    lines: u64,
    dropped: (u64, u64),
    failed: u64,
    bytes: Arc<AtomicU64>,
}

impl Writer {
    /// A session file at `path` that starts with `header` and holds at
    /// most `limit` bytes (and its `end` line).
    pub fn start(path: PathBuf, header: Value, limit: u64) -> std::io::Result<Self> {
        let out = BufWriter::with_capacity(1 << 20, File::create(&path)?);
        let bytes = Arc::new(AtomicU64::new(0));
        let mut parts = Parts {
            first: path.clone(),
            header: header.to_string(),
            limit,
            out,
            part: (0, path.clone(), 0, 0),
            older: None,
            lines: 0,
            dropped: (0, 0),
            failed: 0,
            bytes: bytes.clone(),
        };
        let head = parts.header.clone();
        parts.write(&head);
        let (tx, rx) = mpsc::channel();
        let thread = thread::Builder::new()
            .name("session-writer".into())
            .spawn(move || parts.run(&rx))?;
        Ok(Self {
            tx: Some(tx),
            thread: Some(thread),
            bytes,
            path,
        })
    }

    pub fn line(&self, line: Value) {
        if let Some(tx) = &self.tx {
            let _ = tx.send(Msg::Line(line));
        }
    }

    /// Write the `end` line with `fields` and close; the last part's path.
    pub fn finish(&mut self, fields: Value) -> PathBuf {
        if let Some(tx) = self.tx.take() {
            let _ = tx.send(Msg::End(fields));
        }
        (self.thread.take())
            .and_then(|t| t.join().ok())
            .unwrap_or_else(|| self.path.clone())
    }
}

impl Drop for Writer {
    fn drop(&mut self) {
        self.finish(json!({"stopped_by": "drop"}));
    }
}

/// Part `n` of the session whose first part is `first`.
fn part_path(first: &Path, n: u32) -> PathBuf {
    match n {
        0 => first.to_owned(),
        n => first.with_extension(format!("part{n}.jsonl")),
    }
}

impl Parts {
    fn run(mut self, rx: &mpsc::Receiver<Msg>) -> PathBuf {
        let mut flushed = Instant::now();
        loop {
            let wait = FLUSH_EVERY.saturating_sub(flushed.elapsed());
            match rx.recv_timeout(wait) {
                Ok(Msg::Line(line)) => self.add(&line),
                Ok(Msg::End(fields)) => return self.end(fields),
                Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    return self.end(json!({"stopped_by": "lost"}));
                }
            }
            if flushed.elapsed() >= FLUSH_EVERY {
                let _ = self.out.flush();
                flushed = Instant::now();
            }
        }
    }

    fn write(&mut self, text: &str) {
        let n = text.len() as u64 + 1;
        if writeln!(self.out, "{text}").is_err() {
            self.failed += 1;
            return;
        }
        self.part.2 += n;
        self.part.3 += 1;
        self.lines += 1;
        let older = self.older.as_ref().map_or(0, |o| o.1);
        self.bytes.store(older + self.part.2, Ordering::Relaxed);
    }

    fn add(&mut self, line: &Value) {
        let text = line.to_string();
        // A part holds its header and at least one line.
        if self.part.2 + text.len() as u64 + 1 > self.limit / 2 && self.part.3 > 1 {
            self.rotate(&line["t"]);
        }
        self.write(&text);
    }

    /// Close the current part, delete the older one, start the next.
    fn rotate(&mut self, t: &Value) {
        let _ = self.out.flush();
        let next = self.part.0 + 1;
        let path = part_path(&self.first, next);
        let Ok(file) = File::create(&path) else {
            return;
        };
        if let Some((old, bytes, lines)) = self.older.take() {
            let _ = std::fs::remove_file(old);
            self.dropped.0 += lines;
            self.dropped.1 += bytes;
        }
        let (_, done, bytes, lines) = std::mem::replace(&mut self.part, (next, path, 0, 0));
        self.older = Some((done, bytes, lines));
        self.out = BufWriter::with_capacity(1 << 20, file);
        let head = self.header.clone();
        self.write(&head);
        let cut = json!({"t": t, "kind": "cut", "part": next,
            "dropped_lines": self.dropped.0, "dropped_bytes": self.dropped.1});
        self.write(&cut.to_string());
    }

    fn end(mut self, fields: Value) -> PathBuf {
        let mut line = json!({"kind": "end", "bytes": self.bytes.load(Ordering::Relaxed),
            "lines": self.lines, "dropped_lines": self.dropped.0,
            "dropped_bytes": self.dropped.1, "failed_lines": self.failed, "part": self.part.0});
        super::merge(&mut line, fields);
        self.write(&line.to_string());
        let _ = self.out.flush();
        self.part.1
    }
}
