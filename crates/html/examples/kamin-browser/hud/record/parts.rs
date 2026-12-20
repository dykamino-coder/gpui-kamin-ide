//! The writer thread's side of a session file (`writer`): it receives the
//! numbered lines, writes them into the ring of two parts, marks a gap in
//! their numbers with a `queue_dropped` line where it is, and writes `end`.

use serde_json::{Value, json};
use std::{
    fs::OpenOptions,
    io::{BufWriter, Write},
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
        mpsc,
    },
    time::{Duration, Instant},
};

const FLUSH_EVERY: Duration = Duration::from_secs(1);

pub(super) enum Msg {
    /// A line and its `seq`.
    Line(Value, u64),
    /// The `end` fields and the lines sent before it.
    End(Value, u64),
}

/// The parts on disk and their counts (the writer thread's own).
pub(super) struct Parts {
    first: PathBuf,
    header: String,
    limit: u64,
    pub(super) out: BufWriter<Box<dyn Write + Send>>,
    part: (u32, PathBuf, u64, u64),
    /// The older part kept: its path, bytes and lines.
    older: Option<(PathBuf, u64, u64)>,
    lines: u64,
    dropped: (u64, u64),
    bytes: Arc<AtomicU64>,
    /// The `seq` the next line received should carry.
    next: u64,
    /// Lines the sender dropped, as the gaps in `seq` showed them.
    queue_dropped: u64,
    /// The session's clock origin (`t` of the `queue_dropped` line).
    started: Instant,
}

/// Part `n` of the session whose first part is `first`.
fn part_path(first: &Path, n: u32) -> PathBuf {
    match n {
        0 => first.to_owned(),
        n => first.with_extension(format!("part{n}.jsonl")),
    }
}

impl Parts {
    /// The first part at `path`, its `header` written; `bytes` follows the
    /// size on disk.
    pub(super) fn open(
        path: PathBuf,
        header: &Value,
        limit: u64,
        started: Instant,
        bytes: Arc<AtomicU64>,
    ) -> std::io::Result<Self> {
        let file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)?;
        let out = BufWriter::with_capacity(1 << 20, Box::new(file) as Box<dyn Write + Send>);
        let mut parts = Self {
            first: path.clone(),
            header: header.to_string(),
            limit,
            out,
            part: (0, path, 0, 0),
            older: None,
            lines: 0,
            dropped: (0, 0),
            bytes,
            next: 1,
            queue_dropped: 0,
            started,
        };
        let head = parts.header.clone();
        parts.write(&head)?;
        Ok(parts)
    }

    pub(super) fn run(mut self, rx: &mpsc::Receiver<Msg>) -> std::io::Result<PathBuf> {
        let mut flushed = Instant::now();
        loop {
            let wait = FLUSH_EVERY.saturating_sub(flushed.elapsed());
            match rx.recv_timeout(wait) {
                Ok(Msg::Line(line, seq)) => {
                    self.gap(seq)?;
                    self.add(&line)?;
                }
                Ok(Msg::End(fields, sent)) => {
                    self.gap(sent + 1)?;
                    return self.end(fields);
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    return self.end(json!({"stopped_by": "lost"}));
                }
            }
            if flushed.elapsed() >= FLUSH_EVERY {
                self.out.flush()?;
                flushed = Instant::now();
            }
        }
    }

    fn write(&mut self, text: &str) -> std::io::Result<()> {
        let n = text.len() as u64 + 1;
        writeln!(self.out, "{text}")?;
        self.part.2 += n;
        self.part.3 += 1;
        self.lines += 1;
        let older = self.older.as_ref().map_or(0, |o| o.1);
        self.bytes.store(older + self.part.2, Ordering::Relaxed);
        Ok(())
    }

    fn add(&mut self, line: &Value) -> std::io::Result<()> {
        let text = line.to_string();
        // A part holds its header and at least one line.
        if self.part.2 + text.len() as u64 + 1 > self.limit / 2 && self.part.3 > 1 {
            self.rotate(&line["t"])?;
        }
        self.write(&text)
    }

    /// Close the current part, delete the older one, start the next.
    fn rotate(&mut self, t: &Value) -> std::io::Result<()> {
        self.out.flush()?;
        let next = self.part.0 + 1;
        let path = part_path(&self.first, next);
        let file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)?;
        if let Some((old, bytes, lines)) = self.older.take() {
            std::fs::remove_file(old)?;
            self.dropped.0 += lines;
            self.dropped.1 += bytes;
        }
        let (_, done, bytes, lines) = std::mem::replace(&mut self.part, (next, path, 0, 0));
        self.older = Some((done, bytes, lines));
        self.out = BufWriter::with_capacity(1 << 20, Box::new(file));
        let head = self.header.clone();
        self.write(&head)?;
        let cut = json!({"t": t, "kind": "cut", "part": next,
            "dropped_lines": self.dropped.0, "dropped_bytes": self.dropped.1});
        self.write(&cut.to_string())
    }

    /// Before the line numbered `seq`: a `queue_dropped` line for the lines
    /// the sender dropped since the last one received, with their numbers.
    fn gap(&mut self, seq: u64) -> std::io::Result<()> {
        let (first, lost) = (self.next, seq.saturating_sub(self.next));
        self.next = seq + 1;
        if lost == 0 {
            return Ok(());
        }
        self.queue_dropped += lost;
        let t = (self.started.elapsed().as_secs_f64() * 1e6).round() / 1000.;
        self.add(&json!({"t": t, "kind": "queue_dropped", "lines": lost,
            "first_seq": first, "last_seq": seq - 1, "total": self.queue_dropped}))
    }

    fn end(mut self, fields: Value) -> std::io::Result<PathBuf> {
        let mut line = json!({"kind": "end", "bytes": self.bytes.load(Ordering::Relaxed),
            "lines": self.lines, "dropped_lines": self.dropped.0,
            "dropped_bytes": self.dropped.1, "failed_lines": 0, "part": self.part.0,
            "queue_dropped": self.queue_dropped});
        super::merge(&mut line, fields);
        self.write(&line.to_string())?;
        self.out.flush()?;
        Ok(self.part.1)
    }
}
