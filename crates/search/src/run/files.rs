//! The files of an ordered search, in path order.
//!
//! A walk in order reads one folder after another, which takes most of the
//! time of a search. It gives the first files at once, enough for a common
//! word. When they are not, all cores list the same tree meanwhile, and once
//! that list is complete and sorted, the rest is taken from it.

use super::{Shared, haystack};
use ignore::{WalkBuilder, WalkState};
use std::path::PathBuf;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::{Receiver, SyncSender};

/// A path and whether it was asked for by itself.
pub(super) type File = (PathBuf, bool);

/// A longer list is not kept: the walk in order goes on alone.
const MOST_LISTED: usize = 300_000;

/// Lists the tree of `walker` and sends it sorted. Sends nothing when `over`,
/// or when the walk met an error: only the walk in order can tell it in place.
pub(super) fn list(
    walker: &WalkBuilder,
    shared: &Shared<'_>,
    over: &AtomicBool,
    to: &SyncSender<Vec<File>>,
) {
    let (parts, count, whole) = (
        Mutex::new(Vec::new()),
        AtomicUsize::new(0),
        AtomicBool::new(true),
    );
    walker.build_parallel().run(|| {
        let mut part = Part {
            files: Vec::new(),
            to: &parts,
        };
        let (count, whole) = (&count, &whole);
        Box::new(move |found| {
            let found = found.ok().filter(|dent| dent.error().is_none());
            let Some(dent) = found.filter(|_| !over.load(Ordering::Relaxed)) else {
                whole.store(false, Ordering::Relaxed);
                return WalkState::Quit;
            };
            if let Some(explicit) = haystack(&dent, shared) {
                part.files.push((dent.into_path(), explicit));
                if count.fetch_add(1, Ordering::Relaxed) >= MOST_LISTED {
                    whole.store(false, Ordering::Relaxed);
                    return WalkState::Quit;
                }
            }
            WalkState::Continue
        })
    });
    let mut all = parts.into_inner().unwrap_or_default();
    if whole.into_inner() && !over.load(Ordering::Relaxed) {
        all.sort_unstable();
        let _ = to.send(all);
    }
}

/// What one thread of the list found. The walk drops it when the thread is done.
struct Part<'a> {
    files: Vec<File>,
    to: &'a Mutex<Vec<File>>,
}

impl Drop for Part<'_> {
    fn drop(&mut self) {
        if let Ok(mut all) = self.to.lock() {
            all.append(&mut self.files);
        }
    }
}

/// Gives every file once, in path order.
pub(super) struct Files<I> {
    walk: I,
    listed: Receiver<Vec<File>>,
    /// What is left of the list, once it is here.
    rest: Option<std::vec::IntoIter<File>>,
    last: Option<PathBuf>,
    walked: usize,
}

impl<I: Iterator<Item = File>> Files<I> {
    pub(super) fn new(walk: I, listed: Receiver<Vec<File>>) -> Self {
        Self {
            walk,
            listed,
            rest: None,
            last: None,
            walked: 0,
        }
    }

    /// Files the walk in order gave.
    pub(super) fn walked(&self) -> usize {
        self.walked
    }

    /// The next files, at most `most` of them. The walk in order gives one: the next may take long.
    pub(super) fn next(&mut self, most: usize) -> Vec<File> {
        if self.rest.is_none()
            && let Ok(mut all) = self.listed.try_recv()
        {
            if let Some(last) = &self.last {
                all.drain(..all.partition_point(|(path, _)| path <= last));
            }
            self.rest = Some(all.into_iter());
        }
        if let Some(rest) = &mut self.rest {
            return rest.by_ref().take(most).collect();
        }
        let Some(file) = self.walk.next() else {
            // It gave them all: a list that comes now has nothing to add.
            self.rest = Some(Vec::new().into_iter());
            return Vec::new();
        };
        self.last = Some(file.0.clone());
        self.walked += 1;
        vec![file]
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc::sync_channel;

    #[test]
    fn the_list_goes_on_where_the_walk_was() {
        let file = |name: &str| (PathBuf::from(name), false);
        let all = ["a/b", "a/c", "a.txt", "b", "c"].map(file);
        let (send, listed) = sync_channel(1);
        let mut files = Files::new(all.clone().into_iter(), listed);
        assert_eq!(files.next(9), all[..1]);
        assert_eq!(files.next(9), all[1..2]);
        // Files made and removed since the walk passed do not disturb it.
        let mut list = all.to_vec();
        list.extend(["a/a", "b1"].map(file));
        list.retain(|(path, _)| path != "a/c");
        list.sort_unstable();
        send.send(list).unwrap();
        assert_eq!(files.next(2), ["a.txt", "b"].map(file));
        assert_eq!(files.next(9), ["b1", "c"].map(file));
        assert!(files.next(9).is_empty());
    }

    #[test]
    fn a_list_that_comes_after_the_walk_ended_adds_nothing() {
        let all = ["a", "b"].map(|name| (PathBuf::from(name), false));
        let (send, listed) = sync_channel(1);
        let mut files = Files::new(all.clone().into_iter(), listed);
        assert_eq!(files.next(9), all[..1]);
        assert_eq!(files.next(9), all[1..]);
        // Every reader asks once more after the last file.
        assert!(files.next(9).is_empty());
        send.send(all.to_vec()).unwrap();
        assert!(files.next(9).is_empty());
    }
}
