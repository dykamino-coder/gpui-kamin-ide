//! What changed in the project between two looks at it.

use crate::file_names::norm_path;
use std::collections::HashMap;

/// A build fills one folder with thousands of names. Past this many the folder
/// counts as changed whole: nothing there is likely to be open.
const NAMES_KEPT: usize = 64;

#[derive(Clone, Copy, Default)]
struct Seen {
    /// The name came, went or was renamed: the list of its folder changed.
    moved: bool,
    /// Heard just before the look that comes next: it may be half written.
    recent: bool,
}

#[derive(Clone, Default)]
struct Folder {
    names: HashMap<Box<str>, Seen>,
    /// Stands for every name, once there were too many of them.
    any: Option<Seen>,
}

impl Folder {
    fn seen(&self, name: &str) -> Option<Seen> {
        self.names.get(name).copied().or(self.any)
    }

    fn moved(&self) -> bool {
        let mut all = self.any.iter().chain(self.names.values());
        all.any(|seen| seen.moved)
    }

    fn is_empty(&self) -> bool {
        self.any.is_none() && self.names.is_empty()
    }
}

/// Folders and names are kept as `norm_path` folds them, relative to the root.
#[derive(Clone, Default)]
pub struct DiskChanges {
    root: String,
    folders: HashMap<Box<str>, Folder>,
    /// Events were lost: anything may have changed.
    all: bool,
}

fn split(path: &str) -> (&str, &str) {
    path.rsplit_once('\\').unwrap_or(("", path))
}

impl DiskChanges {
    pub fn new(root: &str) -> Self {
        Self {
            root: norm_path(root).trim_end_matches('\\').to_owned(),
            ..Self::default()
        }
    }

    #[cfg(test)]
    pub fn from_list(root: &str, list: &[(&str, bool)]) -> Self {
        let mut changes = Self::new(root);
        for (path, moved) in list {
            changes.record(path, *moved, false);
        }
        changes
    }

    pub fn is_empty(&self) -> bool {
        !self.all && self.folders.is_empty()
    }

    pub fn everything(&mut self) {
        self.all = true;
    }

    /// `path` is relative to the root.
    pub fn record(&mut self, path: &str, moved: bool, recent: bool) {
        let path = norm_path(path);
        let (dir, name) = split(&path);
        let folder = self.folders.entry(dir.into()).or_default();
        if folder.any.is_none()
            && folder.names.len() == NAMES_KEPT
            && !folder.names.contains_key(name)
        {
            let moved = folder.moved();
            folder.names.clear();
            folder.any = Some(Seen { moved, recent });
        }
        let seen = match &mut folder.any {
            Some(any) => any,
            None => folder.names.entry(name.into()).or_default(),
        };
        // Any event tells whether it moved, the last one whether it is quiet.
        seen.moved |= moved;
        seen.recent = recent;
    }

    /// Takes what may be read now. A file that only just changed waits for the
    /// next look, unless it changes again; the list of its folder does not wait.
    pub fn take_quiet(&mut self) -> Self {
        let mut now = Self {
            root: self.root.clone(),
            all: std::mem::take(&mut self.all),
            ..Self::default()
        };
        self.folders.retain(|dir, folder| {
            let mut out = Folder {
                any: folder.any,
                ..Folder::default()
            };
            folder.any = folder.any.filter(|any| any.recent).map(|_| Seen::default());
            folder.names.retain(|name, seen| {
                let waits = seen.recent;
                if !waits || seen.moved {
                    out.names.insert(name.clone(), *seen);
                }
                *seen = Seen::default();
                waits
            });
            if !out.is_empty() {
                now.folders.insert(dir.clone(), out);
            }
            !folder.is_empty()
        });
        now
    }

    /// Are these the changes of this project?
    pub fn of(&self, root: &str) -> bool {
        self.inside(root).is_some_and(|rest| rest.is_empty())
    }

    /// `path` in the root, or none when it lies elsewhere.
    fn inside(&self, path: &str) -> Option<String> {
        let path = norm_path(path);
        let rest = path.trim_end_matches('\\').strip_prefix(&self.root)?;
        if rest.is_empty() {
            return Some(String::new());
        }
        Some(rest.strip_prefix('\\')?.to_owned())
    }

    fn seen(&self, path: &str) -> Option<Seen> {
        let (dir, name) = split(path);
        self.folders.get(dir)?.seen(name)
    }

    /// A folder that is renamed or moved is named alone, without what is in it.
    fn came_with_a_folder(&self, path: &str) -> bool {
        let mut above = split(path).0;
        while !above.is_empty() {
            if self.seen(above).is_some_and(|seen| seen.moved) {
                return true;
            }
            above = split(above).0;
        }
        false
    }

    /// May the file hold something else now?
    pub fn file(&self, path: &str) -> bool {
        self.inside(path).is_some_and(|path| {
            self.all || self.seen(&path).is_some() || self.came_with_a_folder(&path)
        })
    }

    /// May the folder hold other names now?
    pub fn listing(&self, dir: &str) -> bool {
        self.inside(dir).is_some_and(|dir| {
            self.all
                || self.folders.get(dir.as_str()).is_some_and(Folder::moved)
                || self.seen(&dir).is_some_and(|seen| seen.moved)
                || self.came_with_a_folder(&dir)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ROOT: &str = r"D:\Project";

    fn changes(list: &[(&str, bool)]) -> DiskChanges {
        DiskChanges::from_list(ROOT, list)
    }

    #[test]
    fn names_only_what_changed_whatever_the_spelling() {
        let c = changes(&[("src/Файл.rs", false), ("New.txt", true)]);
        assert!(c.file(r"d:\project\SRC\файл.rs") && c.file("D:/Project/new.txt"));
        assert!(!c.file(r"D:\Project\src\other.rs") && !c.file(r"D:\Project 2\new.txt"));
        assert!(c.listing(ROOT) && c.listing(r"D:\Project\"));
        assert!(!c.listing(r"D:\Project\src"), "an edit keeps the list");
        assert!(c.of(r"d:/project") && !c.of(r"D:\Project\src") && !c.of(r"D:\Project 2"));
        assert!(DiskChanges::from_list(r"C:\", &[("a", true)]).listing(r"C:\"));
    }

    #[test]
    fn a_moved_folder_stands_for_all_that_is_in_it() {
        let c = changes(&[(r"a\b", true)]);
        assert!(c.listing(r"D:\Project\a") && c.listing(r"D:\Project\a\b\c"));
        assert!(c.file(r"D:\Project\a\b\c\d.rs") && !c.file(r"D:\Project\a\e.rs"));
        assert!(!c.listing(ROOT) && !c.listing(r"D:\Project\ab"));
    }

    #[test]
    fn a_flood_in_one_folder_stays_small_and_misses_nothing() {
        let mut c = DiskChanges::new(ROOT);
        for i in 0..5000 {
            c.record(&format!(r"out\{i}.o"), i == 3, false);
        }
        assert_eq!((c.folders.len(), c.folders["out"].names.len()), (1, 0));
        assert!(c.file(r"D:\Project\out\4999.o") && c.listing(r"D:\Project\out"));
        assert!(!c.file(r"D:\Project\src\a.rs") && !c.listing(ROOT));
    }

    #[test]
    fn a_busy_file_waits_and_its_folder_does_not() {
        let mut c = changes(&[("quiet.txt", false)]);
        c.record("busy.log", false, true);
        c.record("fresh.txt", true, true);
        let first = c.take_quiet();
        assert!(first.file(r"D:\Project\quiet.txt") && !first.file(r"D:\Project\busy.log"));
        assert!(first.listing(ROOT));
        let second = c.take_quiet();
        assert!(second.file(r"D:\Project\busy.log") && second.file(r"D:\Project\fresh.txt"));
        assert!(!second.file(r"D:\Project\quiet.txt") && !second.listing(ROOT));
        assert!(c.is_empty() && c.take_quiet().is_empty());
    }

    #[test]
    fn after_a_loss_everything_may_have_changed_once() {
        let mut c = DiskChanges::new(ROOT);
        c.everything();
        let now = c.take_quiet();
        assert!(now.file(r"D:\Project\a") && now.listing(r"D:\Project\b") && !now.file(r"D:\a"));
        assert!(c.is_empty());
    }
}
