//! The one writer of the program's state files.
//!
//! The window thread says what a file is to hold and goes on: it never waits
//! for the disk, which takes seconds while another program writes. The last
//! change of a path wins, and changes of one path keep their order. Changes
//! are gathered for a moment; `flush_before` and `flush_now` end the gathering
//! and confirm that the files are written.
use kamin_model::merge_shallow;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::sync::{
    Mutex,
    mpsc::{self, Receiver, Sender},
};
use std::time::{Duration, Instant};
use std::{fs, io};

/// What becomes of a file.
pub(crate) enum Change {
    /// The JSON object in the file gets these keys; its other keys stay.
    Merge(Value),
    /// The file holds this. One that `readable` refuses is set aside first,
    /// so what the person had in it is not lost.
    Replace {
        body: Vec<u8>,
        readable: fn(&[u8]) -> bool,
    },
    /// Disposable data. Never read or retain the old file, regardless of its size.
    ReplaceCache(Vec<u8>),
    Remove,
}

/// What a failure means.
#[derive(Clone, Copy, PartialEq)]
pub(crate) enum Keep {
    /// The person's data: tried again with the next change, and a flush says
    /// that it is not saved.
    UntilWritten,
    /// Retry a requested cache deletion at the next write or flush without
    /// ever preventing the person from closing the program.
    RetryOnce,
    /// The program can make it again: the failure is only reported.
    Once,
}

struct Pending {
    path: PathBuf,
    change: Change,
    keep: Keep,
}

enum Command {
    Change(Pending),
    Flush(Sender<bool>),
}

static WRITER: Mutex<Option<Sender<Command>>> = Mutex::new(None);

pub(crate) fn queue(path: PathBuf, change: Change, keep: Keep) {
    let mut guard = WRITER.lock().unwrap_or_else(|e| e.into_inner());
    let tx = guard.get_or_insert_with(|| {
        let (tx, rx) = mpsc::channel();
        std::thread::Builder::new()
            .name("kamin-file-writer".into())
            .spawn(move || work(rx))
            .expect("spawn the file writer");
        tx
    });
    let _ = tx.send(Command::Change(Pending { path, change, keep }));
}

fn work(rx: Receiver<Command>) {
    let mut pending: Vec<Pending> = Vec::new();
    while let Ok(mut command) = rx.recv() {
        let deadline = Instant::now() + Duration::from_secs(1);
        let reply = loop {
            match command {
                Command::Flush(tx) => break Some(tx),
                Command::Change(next) => gather(&mut pending, next),
            }
            let wait = deadline
                .saturating_duration_since(Instant::now())
                .min(Duration::from_millis(250));
            if wait.is_zero() {
                break None;
            }
            let Ok(next) = rx.recv_timeout(wait) else {
                break None;
            };
            command = next;
        };
        pending.retain_mut(|item| match write(&item.path, &item.change) {
            Ok(()) => false,
            Err(error) => {
                let name = item.path.file_name().unwrap_or_default().display();
                crate::web::startup_log(format!("[files] {name} is not written: {error}"));
                match item.keep {
                    Keep::Once => false,
                    Keep::UntilWritten => true,
                    Keep::RetryOnce => {
                        item.keep = Keep::Once;
                        true
                    }
                }
            }
        });
        if let Some(tx) = reply {
            let _ = tx.send(!pending.iter().any(|item| item.keep == Keep::UntilWritten));
        }
    }
}

/// `next` after what waits already: whole contents and a removal replace the
/// earlier changes of their path, added keys join the last ones.
fn gather(pending: &mut Vec<Pending>, next: Pending) {
    if let Change::Merge(patch) = &next.change {
        let last = pending.iter_mut().rfind(|item| item.path == next.path);
        if let Some(Pending {
            change: Change::Merge(base),
            ..
        }) = last
        {
            merge_shallow(base, patch);
            return;
        }
    } else {
        pending.retain(|item| item.path != next.path);
    }
    pending.push(next);
}

fn write(path: &Path, change: &Change) -> io::Result<()> {
    match change {
        Change::Merge(patch) => write_merged(path, patch),
        Change::Replace { body, readable } => {
            if fs::read(path).is_ok_and(|old| !readable(&old)) {
                crate::atomic_file::set_aside(path)?;
            }
            crate::atomic_file::replace(path, body)
        }
        Change::ReplaceCache(body) => crate::atomic_file::replace(path, body),
        Change::Remove => crate::disk::remove(path),
    }
}

#[cfg(test)]
thread_local! {
    // Isolate one pending flush without delaying unrelated tests or changing WRITER.
    static NEXT_WRITER: std::cell::RefCell<Option<Sender<Command>>> = const { std::cell::RefCell::new(None) };
}

fn request_flush() -> Option<Receiver<bool>> {
    #[cfg(test)]
    if let Some(writer) = NEXT_WRITER.take() {
        return Some(ask_writer(&writer));
    }
    let guard = WRITER.lock().unwrap_or_else(|e| e.into_inner());
    Some(ask_writer(guard.as_ref()?))
}

fn ask_writer(writer: &Sender<Command>) -> Receiver<bool> {
    let (tx, rx) = mpsc::channel();
    let _ = writer.send(Command::Flush(tx));
    rx
}

/// `pause` is the caller's timer: a task of the window may be woken only by its own executor.
pub(crate) async fn flush_before(deadline: Instant, pause: &impl AsyncFn(Duration)) -> bool {
    let Some(rx) = request_flush() else {
        return true;
    };
    loop {
        match rx.try_recv() {
            Ok(saved) => return saved,
            Err(mpsc::TryRecvError::Disconnected) => return false,
            Err(_) if Instant::now() >= deadline => return false,
            Err(_) => {
                pause(Duration::from_millis(5)).await;
            }
        }
    }
}

/// Для probe и завершающего сброса после остановки цикла GPUI.
pub(crate) fn flush_now() -> bool {
    request_flush().is_none_or(|rx| rx.recv_timeout(Duration::from_millis(1500)) == Ok(true))
}

fn write_merged(path: &Path, patch: &Value) -> io::Result<()> {
    if !patch.is_object() {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let stored: Option<Value> = match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).ok(),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Some(json!({})),
        Err(e) => return Err(e),
    };
    let mut base = match stored.filter(Value::is_object) {
        Some(base) => base,
        // Повреждённый файл останавливал все следующие записи, и раскладка
        // молча терялась при каждом запуске.
        None => {
            crate::atomic_file::set_aside(path)?;
            json!({})
        }
    };
    merge_shallow(&mut base, patch);
    crate::atomic_file::replace(path, &serde_json::to_vec_pretty(&base)?)
}

#[cfg(test)]
#[path = "file_writer_tests.rs"]
mod tests;
