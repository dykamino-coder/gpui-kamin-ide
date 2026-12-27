//! Проверяемый ввод-вывод PTY; размер grid меняется только после успеха backend.

use super::{Dims, Proxy};
use alacritty_terminal::term::Term;
use portable_pty::{MasterPty, PtySize};
use std::io::{self, Write};
use std::sync::{Arc, Mutex};

use crate::events::TermEvent;
use crate::host_link::ShellEvent;
use smol::channel::Sender;
use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};
use std::sync::mpsc::{self, Receiver, SyncSender};

#[derive(Clone)]
pub(super) struct Events {
    pub id: u64,
    pub tx: Sender<ShellEvent>,
}

impl Events {
    pub fn send(&self, event: TermEvent) {
        let _ = self.tx.try_send(ShellEvent::Term(event));
    }

    pub fn error(&self, op: &'static str, error: impl std::fmt::Display) {
        self.send(TermEvent::TermError {
            id: self.id,
            op,
            message: error.to_string(),
        });
    }
}

const MAX_BYTES: usize = 16 * 1024 * 1024;

#[derive(Clone)]
pub(super) struct Input {
    queue: SyncSender<Packet>,
    bytes: Arc<AtomicUsize>,
    pub events: Events,
}

pub(super) struct Packet(Vec<u8>, Arc<AtomicUsize>);

impl Drop for Packet {
    fn drop(&mut self) {
        self.1.fetch_sub(self.0.len(), Relaxed);
    }
}

impl Input {
    pub fn channel(events: Events) -> (Self, Receiver<Packet>) {
        let (queue, rx) = mpsc::sync_channel(8192);
        (
            Self {
                queue,
                bytes: Default::default(),
                events,
            },
            rx,
        )
    }

    // An idle writer can be asleep in recv while the exited tab stays visible.
    // A full queue already guarantees a wake. The pump checks exited first.
    pub fn finish(&self) {
        let _ = self.queue.try_send(Packet(Vec::new(), self.bytes.clone()));
    }

    pub fn send(&self, data: &[u8], shared: &super::Shared) {
        let reserved = self.bytes.try_update(Relaxed, Relaxed, |used| {
            used.checked_add(data.len()).filter(|n| *n <= MAX_BYTES)
        });
        if reserved.is_err() {
            self.events
                .error("write", "input rejected: byte limit reached");
        } else if let Err(error) = self
            .queue
            .try_send(Packet(data.to_vec(), self.bytes.clone()))
            && !shared.exited.load(std::sync::atomic::Ordering::Acquire)
        {
            self.events
                .error("write", format!("input rejected: {error}"));
        }
    }
}

pub(super) fn pump(
    mut writer: impl Write,
    rx: Receiver<Packet>,
    events: Events,
    shared: &super::Shared,
) {
    for packet in rx {
        if shared.exited.load(std::sync::atomic::Ordering::Acquire) {
            break;
        }
        if let Err(error) = write(&mut writer, &packet.0) {
            if (error.kind() == io::ErrorKind::BrokenPipe
                || cfg!(windows) && matches!(error.raw_os_error(), Some(109 | 232 | 233)))
                && shared.exited.load(std::sync::atomic::Ordering::Acquire)
            {
                break;
            }
            events.error("write", error);
        }
    }
}

fn write(writer: &mut dyn Write, bytes: &[u8]) -> io::Result<()> {
    writer.write_all(bytes)?;
    writer.flush()
}

pub(super) fn resize(
    master: &dyn MasterPty,
    term: &Arc<Mutex<Term<Proxy>>>,
    cols: u16,
    rows: u16,
) -> io::Result<()> {
    master
        .resize(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| io::Error::other(e.to_string()))?;
    let mut term = term.lock().map_err(|e| io::Error::other(e.to_string()))?;
    term.resize(Dims {
        cols: cols as usize,
        rows: rows as usize,
    });
    Ok(())
}

#[cfg(test)]
#[path = "io_tests.rs"]
mod tests;
