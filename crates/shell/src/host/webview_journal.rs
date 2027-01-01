//! Page→host frames the host has not answered yet, on disk.
//!
//! A page forgets a frame once the shell takes it; if the program dies before
//! the host answers, the frame is given again from here on the next start.
//! `append` and `done` change memory only, and the caller goes on: they run on
//! the thread that serves every page and on the one that delivers for every
//! document. One thread (`writer`) then writes what is still unanswered, at
//! once and in order, so a frame answered first never touches the disk.
//!
//! A write is enough against the death of the program. A flush is for a power
//! cut: another thread makes it when a frame stays unanswered (`FLUSH_AFTER`).
//! Each document has one file, open while the document lives, emptied when all
//! its frames are answered and removed with the document.
use serde_json::Value;
use std::collections::{BTreeSet, HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, LazyLock, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

#[path = "webview_journal_replay.rs"]
mod earlier;
#[path = "webview_journal_writer.rs"]
mod writer;
pub(crate) use earlier::Replay;

/// The owner of a page and the number of its document.
type Address = (String, u64);

struct Frame {
    sequence: u64,
    id: Arc<str>,
    msg: Arc<Value>,
}

/// The frames of one document and what its file says of them.
struct Document {
    file: PathBuf,
    /// Not written yet.
    fresh: VecDeque<Frame>,
    /// Unanswered, and in the file.
    held: BTreeSet<u64>,
    /// Answered, and still unanswered in the file.
    answered: Vec<u64>,
    /// The page is gone: the file goes with the last answer.
    gone: bool,
    /// Waits in `due`.
    queued: bool,
}

/// Frames of earlier runs, asked for by a page that is ready.
struct Ask {
    at: Instant,
    owner: String,
    give: fn(&str, Vec<Replay>),
    tries: u32,
}

#[derive(Default)]
struct State {
    dir: Option<PathBuf>,
    documents: HashMap<Address, Document>,
    /// Documents whose file does not say what is known, in order.
    due: VecDeque<Address>,
    asks: Vec<Ask>,
    /// The writer is at the disk.
    busy: bool,
    started: bool,
}

static STATE: LazyLock<Mutex<State>> = LazyLock::new(Default::default);
static WORK: Condvar = Condvar::new();
static IDLE: Condvar = Condvar::new();

/// This run's mark in file names: a later run replays only earlier runs' files.
static RUN: LazyLock<String> = LazyLock::new(|| {
    let at = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos());
    format!("{at:x}{:x}", std::process::id())
});

fn state() -> MutexGuard<'static, State> {
    STATE.lock().unwrap_or_else(PoisonError::into_inner)
}

impl State {
    fn directory(&mut self) -> PathBuf {
        #[cfg(not(test))]
        let default = || super::paths::data_dirs().1.join("webview-journal");
        #[cfg(test)]
        let default = || crate::test_temp::dir("kamin-journal-tests");
        self.dir.get_or_insert_with(default).clone()
    }

    fn call_writer(&mut self) {
        if !self.started {
            self.started = true;
            std::thread::Builder::new()
                .name("kamin-frame-journal".into())
                .spawn(writer::run)
                .expect("spawn the frame journal");
        }
        WORK.notify_one();
    }

    fn call_for(&mut self, address: &Address) {
        if let Some(document) = self.documents.get_mut(address)
            && !std::mem::replace(&mut document.queued, true)
        {
            self.due.push_back(address.clone());
        }
        self.call_writer();
    }
}

/// FNV-1a of the owner: a stable short file name; each line names its owner.
fn hash(owner: &str) -> String {
    let hash = owner.bytes().fold(0xcbf2_9ce4_8422_2325u64, |h, b| {
        (h ^ b as u64).wrapping_mul(0x100_0000_01b3)
    });
    format!("{hash:016x}")
}

fn file_of(dir: &Path, owner: &str, document: u64) -> PathBuf {
    dir.join(format!("{}-{}-{document}.jsonl", hash(owner), *RUN))
}

/// These frames of one document (in order) are the shell's from now on.
pub(super) fn append(address: &Address, id: &str, frames: Vec<(u64, Arc<Value>)>) {
    let mut state = state();
    let dir = state.directory();
    let document = state
        .documents
        .entry(address.clone())
        .or_insert_with(|| Document {
            file: file_of(&dir, &address.0, address.1),
            fresh: VecDeque::new(),
            held: BTreeSet::new(),
            answered: Vec::new(),
            gone: false,
            queued: false,
        });
    let id: Arc<str> = id.into();
    document
        .fresh
        .extend(frames.into_iter().map(|(sequence, msg)| Frame {
            sequence,
            id: id.clone(),
            msg,
        }));
    state.call_for(address);
}

/// The host answered this frame: it is not replayed again.
pub(super) fn done(address: &Address, sequence: u64) {
    let mut state = state();
    let Some(document) = state.documents.get_mut(address) else {
        return;
    };
    if document.held.remove(&sequence) {
        document.answered.push(sequence);
    } else {
        document.fresh.retain(|frame| frame.sequence != sequence);
        if !document.gone {
            return;
        }
    }
    state.call_for(address);
}

/// The pages of `owner` are gone: a file goes when its frames are answered.
pub(super) fn close(owner: &str) {
    leave(|address| address.0 == owner);
}

fn leave(which: impl Fn(&Address) -> bool) {
    let mut state = state();
    let gone: Vec<Address> = state
        .documents
        .iter_mut()
        .filter(|(address, _)| which(address))
        .map(|(address, document)| {
            document.gone = true;
            address.clone()
        })
        .collect();
    for address in &gone {
        state.call_for(address);
    }
}

/// `give` gets the frames of `owner` that earlier runs left unanswered, in
/// order per document and at most once; it is not called when there are none.
pub(super) fn replay(owner: &str, give: fn(&str, Vec<Replay>)) {
    let mut state = state();
    state.asks.push(Ask {
        at: Instant::now(),
        owner: owner.into(),
        give,
        tries: 0,
    });
    state.call_writer();
}

/// The program ends: no file stays without an unanswered frame.
pub(crate) fn finish(limit: Duration) -> bool {
    leave(|_| true);
    let done = settled(limit);
    if !done {
        crate::web::startup_log(format!("[wv:journal] not finished in {limit:?}"));
    }
    done
}

/// Everything asked for by now is on disk, unless `limit` passes first.
pub(crate) fn settled(limit: Duration) -> bool {
    let waits = |state: &mut State| {
        let now = Instant::now();
        state.busy || !state.due.is_empty() || state.asks.iter().any(|ask| ask.at <= now)
    };
    let waited = IDLE.wait_timeout_while(state(), limit, waits);
    !waited.unwrap_or_else(PoisonError::into_inner).1.timed_out()
}

#[cfg(test)]
#[path = "webview_journal_tests.rs"]
pub(crate) mod tests;
