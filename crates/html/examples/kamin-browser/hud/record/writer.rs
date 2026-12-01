//! The writer of a session file. Lines go over a channel to the writer's
//! own thread, which serializes and writes them and flushes once a second:
//! the UI thread, whose frames the session measures, only sends. The file
//! stays within `limit` bytes as a ring of two parts: past half the limit a
//! new part starts with the header again and a `cut` line with the lines
//! and bytes of the older part it deleted, so the freshest half is never
//! lost (a session is stopped right after the slowdown it shows). The `end`
//! line is written whatever the limit, at `finish` or when dropped.
//!
//! The channel holds at most `QUEUE` lines: when the disk stalls, a line
//! that finds it full is dropped and counted, never waited for, so neither
//! memory nor the UI thread grows with the stall. The writer writes the
//! count as a `queue_dropped` line once it catches up, and in `end`.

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
/// Lines the channel holds (about 1 KiB each).
const QUEUE: usize = 4096;

pub(super) enum Msg {
    Line(Value),
    End(Value),
}

pub struct Writer {
    tx: Option<mpsc::SyncSender<Msg>>,
    thread: Option<thread::JoinHandle<PathBuf>>,
    /// Bytes on disk now, all parts.
    pub bytes: Arc<AtomicU64>,
    /// Lines dropped because the channel was full (or the writer gone).
    pub queue_dropped: Arc<AtomicU64>,
    /// The first part.
    pub path: PathBuf,
}

/// The parts on disk and their counts (the writer thread's own).
pub(super) struct Parts {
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
    /// The sender's count of dropped lines, and how many are written.
    queue_dropped: (Arc<AtomicU64>, u64),
    /// The session's clock origin (`t` of the `queue_dropped` line).
    started: Instant,
}

impl Writer {
    /// A session file at `path` that starts with `header` and holds at
    /// most `limit` bytes (and its `end` line); `t` counts from `t0`.
    pub fn start(path: PathBuf, header: Value, limit: u64, t0: Instant) -> std::io::Result<Self> {
        let (mut writer, parts, rx) = Self::open(path, header, limit, t0, QUEUE)?;
        writer.spawn(parts, rx)?;
        Ok(writer)
    }

    /// Start the thread that drains the channel into the parts.
    pub(super) fn spawn(&mut self, parts: Parts, rx: mpsc::Receiver<Msg>) -> std::io::Result<()> {
        let thread = thread::Builder::new().name("session-writer".into());
        self.thread = Some(thread.spawn(move || parts.run(&rx))?);
        Ok(())
    }

    /// The writer, its file with the header written, and the channel's
    /// receiving end, before the thread that drains it starts.
    pub(super) fn open(
        path: PathBuf,
        header: Value,
        limit: u64,
        started: Instant,
        queue: usize,
    ) -> std::io::Result<(Self, Parts, mpsc::Receiver<Msg>)> {
        let out = BufWriter::with_capacity(1 << 20, File::create(&path)?);
        let bytes = Arc::new(AtomicU64::new(0));
        let queue_dropped = Arc::new(AtomicU64::new(0));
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
            queue_dropped: (queue_dropped.clone(), 0),
            started,
        };
        let head = parts.header.clone();
        parts.write(&head);
        let (tx, rx) = mpsc::sync_channel(queue);
        let writer = Self {
            tx: Some(tx),
            thread: None,
            bytes,
            queue_dropped,
            path,
        };
        Ok((writer, parts, rx))
    }

    /// Queue a line; dropped and counted when the channel is full.
    pub fn line(&self, line: Value) {
        if let Some(tx) = &self.tx
            && tx.try_send(Msg::Line(line)).is_err()
        {
            self.queue_dropped.fetch_add(1, Ordering::Relaxed);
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
            let got = rx.recv_timeout(wait);
            // Lines the sender dropped are counted where the writer catches up.
            self.queue_report();
            match got {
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

    /// A `queue_dropped` line when the sender dropped lines since the last.
    fn queue_report(&mut self) {
        let total = self.queue_dropped.0.load(Ordering::Relaxed);
        let new = total - self.queue_dropped.1;
        if new == 0 {
            return;
        }
        self.queue_dropped.1 = total;
        let t = (self.started.elapsed().as_secs_f64() * 1e6).round() / 1000.;
        self.add(&json!({"t": t, "kind": "queue_dropped", "lines": new, "total": total}));
    }

    fn end(mut self, fields: Value) -> PathBuf {
        self.queue_report();
        let mut line = json!({"kind": "end", "bytes": self.bytes.load(Ordering::Relaxed),
            "lines": self.lines, "dropped_lines": self.dropped.0,
            "dropped_bytes": self.dropped.1, "failed_lines": self.failed, "part": self.part.0,
            "queue_dropped": self.queue_dropped.1});
        super::merge(&mut line, fields);
        self.write(&line.to_string());
        let _ = self.out.flush();
        self.part.1
    }
}
