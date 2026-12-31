//! One small local file. Separate software and hardware, discard previous builds.
//! Read off the window thread and use the normal ordered writer on exit or clear.

use super::series::Book;
use crate::file_writer::{self, Change, Keep};
use serde::{Deserialize, Serialize};
use std::io::Read;
use std::path::PathBuf;
use std::time::UNIX_EPOCH;

const VERSION: &str = env!("CARGO_PKG_VERSION");
const MAX_BYTES: u64 = 128 * 1024;

#[derive(Serialize, Deserialize)]
pub(super) struct Archive {
    version: String,
    pub stamp: u64,
    // Require the native-opening schema. Never accept old next-frame times.
    #[serde(rename = "openings")]
    pub books: [Book; 2],
}

fn path() -> PathBuf {
    crate::host_link::data_dirs().1.join("action-times-v1.json")
}

fn decode(bytes: &[u8], stamp: u64) -> Option<Archive> {
    if stamp == 0 || bytes.len() as u64 > MAX_BYTES {
        return None;
    }
    let saved: Archive = serde_json::from_slice(bytes).ok()?;
    (saved.version == VERSION && saved.stamp == stamp && saved.books.iter().all(Book::valid))
        .then_some(saved)
}

pub(super) fn load() -> Archive {
    let stamp = std::env::current_exe()
        .and_then(|p| p.metadata())
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_secs());
    let mut bytes = Vec::new();
    if let Ok(file) = std::fs::File::open(path())
        && file.take(MAX_BYTES + 1).read_to_end(&mut bytes).is_ok()
        && let Some(a) = decode(&bytes, stamp)
    {
        return a;
    }
    Archive {
        version: VERSION.into(),
        stamp,
        books: Default::default(),
    }
}

pub(super) fn save(stamp: u64, books: [Book; 2]) {
    if stamp != 0
        && let Ok(body) = serde_json::to_vec(&Archive {
            version: VERSION.into(),
            stamp,
            books,
        })
        && body.len() as u64 <= MAX_BYTES
    {
        // Disposable cache. Never leave backup copies after Clear.
        file_writer::queue(path(), Change::ReplaceCache(body), Keep::Once);
    }
}

pub(super) fn clear() {
    file_writer::queue(path(), Change::Remove, Keep::RetryOnce);
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reject_stale_bad_or_unbounded_history() {
        let sample = Archive {
            version: VERSION.into(),
            stamp: 20,
            books: Default::default(),
        };
        let body = serde_json::to_vec(&sample).unwrap();
        assert!(decode(&body, 20).is_some());
        assert!(decode(&body, 21).is_none());
        let old =
            serde_json::json!({"version":VERSION,"stamp":20,"books":[{"Tools":[[1,12,0,1]]},{}]});
        assert!(decode(&serde_json::to_vec(&old).unwrap(), 20).is_none());
        assert!(decode(b"{}", 20).is_none());
        assert!(decode(&vec![b' '; MAX_BYTES as usize + 1], 20).is_none());
    }

    #[test]
    fn a_late_read_keeps_new_responses_separate_and_cannot_undo_clear() {
        use super::super::{Action, Session};
        use std::time::Instant;

        let archive = || {
            let body = serde_json::json!({
                "version": VERSION, "stamp": 20, "openings": [
                    {"Tools": [[1, 12, 0, 1]]}, {"Tools": [[1, 55, 0, 1]]}
                ]
            });
            decode(&serde_json::to_vec(&body).unwrap(), 20).unwrap()
        };
        for cleared in [false, true] {
            let mut s = Session {
                cleared,
                ..Session::default()
            };
            let t = Instant::now();
            s.series.begin(Action::Command, t, 2);
            let mark = s.series.marker("ov-palette").unwrap();
            s.series.submitted(mark, || Some(1.), || t);
            s.loaded(archive(), true);
            let local = s.series.book.report();
            assert!(local.iter().any(|r| r.kind == Action::Command));
            if cleared {
                assert_eq!(local.len(), 1);
                assert!(s.other.report().is_empty());
            } else {
                assert_eq!(local[0].usual, 55);
                assert_eq!(s.other.report()[0].usual, 12);
            }
        }
    }
}
