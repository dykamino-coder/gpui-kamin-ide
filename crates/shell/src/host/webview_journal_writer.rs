//! The thread that brings the files up to what is known of their frames.
use super::{Address, Ask, Document, Frame, IDLE, State, WORK, earlier, state};
use serde_json::json;
use std::collections::{BTreeSet, HashMap};
use std::fs::File;
use std::io::{self, Seek as _, SeekFrom, Write as _};
use std::path::{Path, PathBuf};
use std::sync::{Arc, PoisonError, mpsc};
use std::time::{Duration, Instant};

/// A frame the host leaves unanswered this long is flushed to the disk.
const FLUSH_AFTER: Duration = Duration::from_millis(500);
/// A program that has just died lets go of its files a moment later.
const ASK_AGAIN: Duration = Duration::from_secs(1);
const ASKS: u32 = 5;

struct Open {
    file: Arc<File>,
    path: PathBuf,
    /// The end of the last whole line.
    end: u64,
    /// A failed write may have left something after it.
    torn: bool,
    flush_at: Option<Instant>,
}

/// What one visit to a file does, taken while the state is held.
struct Visit {
    path: PathBuf,
    fresh: Vec<Frame>,
    answered: Vec<u64>,
    /// No unanswered frame is left.
    empty: bool,
    gone: bool,
}

enum Task {
    Visit(Address, Visit),
    Ask(Ask),
    Flush,
}

pub(super) fn run() {
    let mut open: HashMap<Address, Open> = HashMap::new();
    let flusher = start_flusher();
    let dir = state().directory();
    earlier::remove_empty(&dir);
    loop {
        match next(&open) {
            Task::Visit(address, visit) => {
                let frames: Vec<u64> = visit.fresh.iter().map(|frame| frame.sequence).collect();
                if let Err(error) = bring(&mut open, &address, visit) {
                    crate::web::startup_log(format!("[wv:journal] not written: {error}"));
                    not_written(&address, &frames);
                }
            }
            Task::Ask(ask) => answer(ask),
            Task::Flush => {}
        }
        let now = Instant::now();
        for file in open.values_mut() {
            if file.flush_at.is_some_and(|at| at <= now) {
                file.flush_at = None;
                let _ = flusher.send((file.path.clone(), file.file.clone()));
            }
        }
    }
}

/// The next thing to do; waits without waking while there is none.
fn next(open: &HashMap<Address, Open>) -> Task {
    let mut state = state();
    state.busy = false;
    loop {
        let now = Instant::now();
        if let Some(address) = state.due.pop_front() {
            if let Some(visit) = plan(&mut state, &address) {
                state.busy = true;
                return Task::Visit(address, visit);
            }
            continue;
        }
        if let Some(at) = state.asks.iter().position(|ask| ask.at <= now) {
            state.busy = true;
            return Task::Ask(state.asks.remove(at));
        }
        IDLE.notify_all();
        let flush = open.values().filter_map(|file| file.flush_at).min();
        if flush.is_some_and(|at| at <= now) {
            return Task::Flush;
        }
        let until = flush
            .into_iter()
            .chain(state.asks.iter().map(|ask| ask.at))
            .min();
        state = match until {
            None => WORK.wait(state).unwrap_or_else(PoisonError::into_inner),
            Some(at) => {
                WORK.wait_timeout(state, at - now)
                    .unwrap_or_else(PoisonError::into_inner)
                    .0
            }
        };
    }
}

fn plan(state: &mut State, address: &Address) -> Option<Visit> {
    let document = state.documents.get_mut(address)?;
    document.queued = false;
    let fresh: Vec<Frame> = document.fresh.drain(..).collect();
    document
        .held
        .extend(fresh.iter().map(|frame| frame.sequence));
    let visit = Visit {
        path: document.file.clone(),
        fresh,
        answered: std::mem::take(&mut document.answered),
        empty: document.held.is_empty(),
        gone: document.gone,
    };
    if visit.empty && visit.gone {
        state.documents.remove(address);
    }
    Some(visit)
}

fn bring(open: &mut HashMap<Address, Open>, address: &Address, visit: Visit) -> io::Result<()> {
    if visit.empty {
        if visit.gone {
            // Without an open file nothing of this document was written.
            return match open.remove(address) {
                Some(_) => crate::disk::remove(&visit.path),
                None => Ok(()),
            };
        }
        let Some(file) = open.get_mut(address) else {
            return Ok(());
        };
        file.flush_at = None;
        if file.end == 0 || file.cut(0).is_ok() {
            return Ok(());
        }
    }
    let mut text = String::new();
    for frame in &visit.fresh {
        let (sequence, msg) = (frame.sequence, &frame.msg);
        let (id, owner) = (json!(&*frame.id), json!(address.0));
        text.push_str(&format!(
            r#"{{"seq":{sequence},"id":{id},"owner":{owner},"msg":{msg}}}"#
        ));
        text.push('\n');
    }
    for sequence in &visit.answered {
        text.push_str(&format!("{}\n", json!({ "done": sequence })));
    }
    if text.is_empty() {
        return Ok(());
    }
    let file = match open.entry(address.clone()) {
        std::collections::hash_map::Entry::Occupied(known) => known.into_mut(),
        std::collections::hash_map::Entry::Vacant(new) => new.insert(Open::at(visit.path)?),
    };
    file.write(&text)?;
    if !visit.empty {
        file.flush_at.get_or_insert(Instant::now() + FLUSH_AFTER);
    }
    Ok(())
}

impl Open {
    fn at(path: PathBuf) -> io::Result<Self> {
        let file = crate::disk::open(&path)?;
        let end = (&file).seek(SeekFrom::End(0))?;
        Ok(Self {
            file: Arc::new(file),
            path,
            end,
            torn: false,
            flush_at: None,
        })
    }

    fn write(&mut self, text: &str) -> io::Result<()> {
        if self.torn {
            self.cut(self.end)?;
        }
        self.torn = true;
        (&*self.file).write_all(text.as_bytes())?;
        self.torn = false;
        self.end += text.len() as u64;
        Ok(())
    }

    fn cut(&mut self, end: u64) -> io::Result<()> {
        self.file.set_len(end)?;
        (&*self.file).seek(SeekFrom::Start(end))?;
        self.end = end;
        self.torn = false;
        Ok(())
    }
}

/// These frames live in memory only: the program has them, no file does.
fn not_written(address: &Address, frames: &[u64]) {
    let mut kept = BTreeSet::new();
    if let Some(Document { held, .. }) = state().documents.get_mut(address) {
        kept.extend(frames.iter().filter(|frame| held.contains(*frame)));
    }
    if !kept.is_empty() {
        crate::host::webview_inbound::not_saved(address, &kept);
    }
}

fn answer(mut ask: Ask) {
    let dir = state().directory();
    let (frames, busy) = earlier::take(&dir, &ask.owner);
    if !frames.is_empty() {
        (ask.give)(&ask.owner, frames);
    }
    ask.tries += 1;
    if busy && ask.tries < ASKS {
        ask.at = Instant::now() + ASK_AGAIN;
        state().asks.push(ask);
    }
}

/// Flushes take seconds on a busy disk and hold no other file's write.
fn start_flusher() -> mpsc::Sender<(PathBuf, Arc<File>)> {
    let (tx, rx) = mpsc::channel::<(PathBuf, Arc<File>)>();
    let started = std::thread::Builder::new()
        .name("kamin-frame-flush".into())
        .spawn(move || {
            for (path, file) in rx {
                report(&path, &file);
            }
        });
    if let Err(error) = started {
        crate::web::startup_log(format!("[wv:journal] frames are not flushed: {error}"));
    }
    tx
}

fn report(path: &Path, file: &File) {
    if let Err(error) = crate::disk::flush(path, file) {
        crate::web::startup_log(format!("[wv:journal] not flushed: {error}"));
    }
}
