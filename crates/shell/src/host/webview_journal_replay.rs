//! The files earlier runs left: taken once, and only when their program is gone.
use super::{RUN, hash};
use serde_json::Value;
use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::{self, Read as _};
use std::path::{Path, PathBuf};

/// A frame of an earlier run that the host never answered.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Replay {
    pub id: String,
    pub owner: String,
    pub msg: Value,
}

/// Files of other runs whose names start with `prefix`.
fn files(dir: &Path, prefix: &str) -> Vec<PathBuf> {
    let own = format!("-{}-", *RUN);
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    entries
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| {
            let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
            name.starts_with(prefix) && name.ends_with(".jsonl") && !name.contains(&own)
        })
        .collect()
}

/// The file, if no program has it open. While it is held here, no other copy
/// of the program can read it.
fn alone(path: &Path) -> io::Result<File> {
    let mut options = File::options();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt as _;
        const FILE_SHARE_DELETE: u32 = 4;
        options.share_mode(FILE_SHARE_DELETE);
    }
    options.open(path)
}

/// Frames of `owner` that no answer is known for, in order per document, and
/// whether a program still holds a file of this owner. A file is removed
/// before its frames are given: a frame is replayed at most once. Other owners'
/// files stay until their own page is ready.
pub(super) fn take(dir: &Path, owner: &str) -> (Vec<Replay>, bool) {
    let mut out = Vec::new();
    let mut busy = false;
    for path in files(dir, &format!("{}-", hash(owner))) {
        let file = match alone(&path) {
            Ok(file) => file,
            Err(error) => {
                busy |= error.kind() != io::ErrorKind::NotFound;
                continue;
            }
        };
        let mut bytes = Vec::new();
        if let Err(error) = (&file).read_to_end(&mut bytes) {
            crate::web::startup_log(format!("[wv:journal] not read: {error}"));
            continue;
        }
        let text = String::from_utf8_lossy(&bytes);
        // Another owner with the same hash: its file waits for its page.
        let Some(frames) = unanswered(&text, owner) else {
            continue;
        };
        match crate::disk::remove(&path) {
            Ok(()) => out.extend(frames),
            Err(error) => {
                crate::web::startup_log(format!("[wv:journal] not replayed: {error}"));
            }
        }
    }
    (out, busy)
}

/// `None`: the file belongs to another owner.
fn unanswered(text: &str, owner: &str) -> Option<Vec<Replay>> {
    let mut frames = BTreeMap::new();
    for line in text.lines() {
        let Ok(mut value) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        if let Some(done) = value["done"].as_u64() {
            frames.remove(&done);
        } else if let (Some(seq), Some(id), Some(line_owner)) = (
            value["seq"].as_u64(),
            value["id"].as_str().map(str::to_owned),
            value["owner"].as_str(),
        ) {
            if line_owner != owner {
                return None;
            }
            let (owner, msg) = (owner.to_owned(), value["msg"].take());
            frames.insert(seq, Replay { id, owner, msg });
        }
    }
    Some(frames.into_values().collect())
}

/// A program that died leaves the empty files of its open documents.
pub(super) fn remove_empty(dir: &Path) {
    for path in files(dir, "") {
        let empty = fs::metadata(&path).is_ok_and(|meta| meta.len() == 0);
        if empty && let Ok(_held) = alone(&path) {
            let _ = crate::disk::remove(&path);
        }
    }
}
