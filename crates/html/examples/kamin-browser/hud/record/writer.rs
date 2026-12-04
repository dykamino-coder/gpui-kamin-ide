//! The writer of a session file. Lines go over a channel to the writer's
//! own thread, which serializes and writes them and flushes once a second:
//! the UI thread, whose frames the session measures, only sends. The file
//! stays within `limit` bytes as a ring of two parts (`parts`): past half
//! the limit a new part starts with the header again and a `cut` line with
//! the lines and bytes of the older part it deleted, so the freshest half is
//! never lost (a session is stopped right after the slowdown it shows). The
//! `end` bypasses the limit at `finish`; write/flush failures propagate to UI.
//!
//! The channel holds at most `QUEUE` lines: when the disk stalls, a line
//! that finds it full is dropped and counted, never waited for, so neither
//! memory nor the UI thread grows with the stall. Each line is numbered
//! (`seq`) as it is sent, dropped or not, so the writer sees the gap where
//! lines are missing and writes a `queue_dropped` line exactly there, with
//! their numbers; the total goes in `end`. Once the session closes, lines
//! wait for room (`wait_for_room`): the writer is joined right after.

use super::parts::{Msg, Parts};
use serde_json::{Value, json};
use std::{
    cell::Cell,
    path::PathBuf,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
        mpsc,
    },
    thread,
    time::Instant,
};

/// Lines the channel holds (about 1 KiB each).
const QUEUE: usize = 4096;

pub struct Writer {
    tx: Option<mpsc::SyncSender<Msg>>,
    thread: Option<thread::JoinHandle<std::io::Result<PathBuf>>>,
    /// Bytes on disk now, all parts.
    pub bytes: Arc<AtomicU64>,
    /// Lines dropped because the channel was full (or the writer gone).
    pub queue_dropped: Arc<AtomicU64>,
    /// Lines sent, dropped ones too: the last `seq`.
    sent: Cell<u64>,
    /// Lines wait for room instead of being dropped (the session closes).
    wait: bool,
    #[cfg(test)]
    release_on_wait: Option<mpsc::Sender<()>>,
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

    /// Drain only when shutdown enters its blocking path, with no timing race.
    #[cfg(test)]
    pub(super) fn spawn_stalled(&mut self, parts: Parts, rx: mpsc::Receiver<Msg>) {
        let (release, gate) = mpsc::channel();
        self.release_on_wait = Some(release);
        self.thread = Some(thread::spawn(move || {
            gate.recv().unwrap();
            parts.run(&rx)
        }));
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
        let bytes = Arc::new(AtomicU64::new(0));
        let parts = Parts::open(path, &header, limit, started, bytes.clone())?;
        let (tx, rx) = mpsc::sync_channel(queue);
        let writer = Self {
            tx: Some(tx),
            thread: None,
            bytes,
            queue_dropped: Arc::new(AtomicU64::new(0)),
            sent: Cell::new(0),
            wait: false,
            #[cfg(test)]
            release_on_wait: None,
        };
        Ok((writer, parts, rx))
    }

    /// Queue a line numbered `seq`; dropped and counted when the channel is
    /// full, unless lines wait for room now.
    pub fn line(&self, mut line: Value) {
        let seq = self.sent.get() + 1;
        self.sent.set(seq);
        if let Some(fields) = line.as_object_mut() {
            fields.insert("seq".into(), seq.into());
        }
        let Some(tx) = &self.tx else {
            return;
        };
        let sent = match self.wait {
            true => tx.send(Msg::Line(line, seq)).is_ok(),
            false => tx.try_send(Msg::Line(line, seq)).is_ok(),
        };
        if !sent {
            self.queue_dropped.fetch_add(1, Ordering::Relaxed);
        }
    }

    /// From now on a line waits for room in the channel instead of being
    /// dropped (the session closes and the writer is joined next).
    pub fn wait_for_room(&mut self) {
        self.wait = true;
        #[cfg(test)]
        if let Some(release) = self.release_on_wait.take() {
            release.send(()).unwrap();
        }
    }

    /// Write the `end` line with `fields` and close; the last part's path.
    pub fn finish(&mut self, mut fields: Value) -> Result<PathBuf, String> {
        fields["last_seq"] = json!(self.sent.get());
        if let Some(tx) = self.tx.take() {
            let _ = tx.send(Msg::End(fields, self.sent.get()));
        }
        let thread = self
            .thread
            .take()
            .ok_or("session writer is already closed")?;
        thread
            .join()
            .map_err(|_| "session writer panicked".to_owned())?
            .map_err(|error| format!("session write/flush failed: {error}"))
    }
}

impl Drop for Writer {
    fn drop(&mut self) {
        let _ = self.finish(json!({"stopped_by": "drop"}));
    }
}
