//! Durable record of page→host frames the shell has answered `ok` for.
//!
//! The page drops a frame from its queue on `ok`; from then on the frame lives
//! here until the host has answered it. One file per document; a frame is one
//! JSON line, a host answer appends `{"done":n}`. Writes are group-committed:
//! the caller that finds no write running becomes the writer, writes every
//! queued line and flushes each touched file once, so frames that arrive during
//! a flush share the next one. A file whose frames are all answered is removed.
//! On start the files left by the previous run are taken for replay.
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap};
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Condvar, LazyLock, Mutex};

enum Op {
    Line(PathBuf, String),
    Remove(PathBuf),
}

#[derive(Default)]
struct State {
    dir: Option<PathBuf>,
    ops: Vec<Op>,
    queued: u64,
    written: u64,
    writing: bool,
    failed: Option<u64>,
    open: HashMap<PathBuf, usize>,
    files: HashMap<PathBuf, File>,
}

static STATE: LazyLock<Mutex<State>> = LazyLock::new(Default::default);
static FLUSHED: Condvar = Condvar::new();

/// A frame of the previous run that the host never answered.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Replay {
    pub id: String,
    pub owner: String,
    pub msg: Value,
}

fn directory(state: &mut State) -> PathBuf {
    #[cfg(not(test))]
    let default = || super::paths::data_dirs().1.join("webview-journal");
    #[cfg(test)]
    let default =
        || std::env::temp_dir().join(format!("kamin-journal-tests-{}", std::process::id()));
    state.dir.get_or_insert_with(default).clone()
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

/// This run's mark in file names: a later run replays only earlier runs' files.
static RUN: LazyLock<String> = LazyLock::new(|| {
    let at = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos());
    format!("{at:x}{:x}", std::process::id())
});

/// Record frames of one document (`(sequence, msg)` in order); returns once
/// they are on disk (or the write failed). All of them share one flush.
pub(crate) fn append(owner: &str, id: &str, document: u64, frames: &[(u64, &Value)]) -> bool {
    let mut state = STATE.lock().unwrap();
    let dir = directory(&mut state);
    let file = file_of(&dir, owner, document);
    *state.open.entry(file.clone()).or_default() += frames.len();
    for (sequence, msg) in frames {
        let line = json!({"seq":sequence,"id":id,"owner":owner,"msg":msg}).to_string();
        state.ops.push(Op::Line(file.clone(), line));
    }
    state.queued += 1;
    let ticket = state.queued;
    while state.written < ticket {
        if !state.writing {
            state = write_all(state);
            continue;
        }
        state = FLUSHED.wait(state).unwrap();
    }
    state.failed.is_none_or(|failed| failed < ticket)
}

/// The host answered this frame: it is not replayed again.
pub(crate) fn done(owner: &str, document: u64, sequence: u64) {
    let mut state = STATE.lock().unwrap();
    let dir = directory(&mut state);
    let file = file_of(&dir, owner, document);
    let Some(count) = state.open.get_mut(&file) else {
        return;
    };
    *count -= 1;
    let op = if *count == 0 {
        state.open.remove(&file);
        Op::Remove(file)
    } else {
        Op::Line(file, json!({ "done": sequence }).to_string())
    };
    state.ops.push(op);
    if !state.writing {
        drop(write_all(state));
    }
}

fn write_all(mut state: std::sync::MutexGuard<'_, State>) -> std::sync::MutexGuard<'_, State> {
    state.writing = true;
    while !state.ops.is_empty() {
        let ops = std::mem::take(&mut state.ops);
        let upto = state.queued;
        let mut files = std::mem::take(&mut state.files);
        drop(state);
        let ok = write_ops(&mut files, ops);
        state = STATE.lock().unwrap();
        state.files = files;
        if !ok {
            state.failed = Some(upto);
        }
        state.written = upto;
        FLUSHED.notify_all();
    }
    state.writing = false;
    state
}

fn write_ops(files: &mut HashMap<PathBuf, File>, ops: Vec<Op>) -> bool {
    let mut ok = true;
    let mut touched = Vec::new();
    for op in ops {
        match op {
            Op::Line(path, line) => {
                if !files.contains_key(&path) {
                    let opened = path
                        .parent()
                        .map_or(Ok(()), fs::create_dir_all)
                        .and_then(|()| OpenOptions::new().create(true).append(true).open(&path));
                    match opened {
                        Ok(file) => {
                            files.insert(path.clone(), file);
                        }
                        Err(_) => {
                            ok = false;
                            continue;
                        }
                    }
                }
                let file = files.get_mut(&path).unwrap();
                ok &= file.write_all(format!("{line}\n").as_bytes()).is_ok();
                if !touched.contains(&path) {
                    touched.push(path);
                }
            }
            Op::Remove(path) => {
                files.remove(&path);
                touched.retain(|p| p != &path);
                let _ = fs::remove_file(&path);
            }
        }
    }
    for path in touched {
        if let Some(file) = files.get(&path) {
            ok &= file.sync_data().is_ok();
        }
    }
    ok
}

/// Frames of `owner` that an earlier run never got answered, in order per
/// document. Their files are removed: a frame is replayed at most once. Other
/// owners' files stay until their own page is ready.
pub(crate) fn take_replay(owner: &str) -> Vec<Replay> {
    let dir = directory(&mut STATE.lock().unwrap());
    let mut out = Vec::new();
    let Ok(entries) = fs::read_dir(&dir) else {
        return out;
    };
    let own = format!("-{}-", *RUN);
    let prefix = format!("{}-", hash(owner));
    'files: for entry in entries.flatten() {
        let path = entry.path();
        let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
        if name.contains(&own) || !name.starts_with(&prefix) || !name.ends_with(".jsonl") {
            continue;
        }
        let text = fs::read_to_string(&path).unwrap_or_default();
        let mut frames = BTreeMap::new();
        for line in text.lines() {
            let Ok(value) = serde_json::from_str::<Value>(line) else {
                continue;
            };
            if let Some(done) = value["done"].as_u64() {
                frames.remove(&done);
            } else if let (Some(seq), Some(id), Some(line_owner)) = (
                value["seq"].as_u64(),
                value["id"].as_str(),
                value["owner"].as_str(),
            ) {
                // Another owner with the same hash: its file waits for its page.
                if line_owner != owner {
                    continue 'files;
                }
                frames.insert(
                    seq,
                    Replay {
                        id: id.into(),
                        owner: owner.into(),
                        msg: value["msg"].clone(),
                    },
                );
            }
        }
        let _ = fs::remove_file(&path);
        out.extend(frames.into_values());
    }
    out
}

#[cfg(test)]
pub(crate) fn use_dir_for_tests(dir: &Path) {
    let mut state = STATE.lock().unwrap();
    state.dir = Some(dir.to_path_buf());
    state.files.clear();
    state.open.clear();
}

/// Leave frames on disk as an earlier run that died would have.
#[cfg(test)]
pub(crate) fn write_earlier_run_for_tests(owner: &str, id: &str, msgs: &[Value]) {
    let dir = directory(&mut STATE.lock().unwrap());
    fs::create_dir_all(&dir).unwrap();
    let name = file_of(&dir, owner, 0)
        .file_name()
        .unwrap()
        .to_str()
        .unwrap()
        .replace(&*RUN, "earlier");
    let lines: String = msgs
        .iter()
        .enumerate()
        .map(|(n, msg)| format!("{}\n", json!({"seq":n + 1,"id":id,"owner":owner,"msg":msg})))
        .collect();
    fs::write(dir.join(name), lines).unwrap();
}

#[cfg(test)]
#[path = "webview_journal_tests.rs"]
mod tests;
