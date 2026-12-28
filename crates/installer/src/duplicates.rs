//! Rescued files with the bytes of an installed one are copies, not somebody's work.
//! Versions up to 1.1.9 moved about 500 MB of them aside at an update.
use crate::{
    preserve::{remove, reserved, verified},
    retired::{Receipt, existing, metadata, ordinary},
};
use std::{fs, path::Path};

/// Removes from the rescue folders what `list` holds at the same place. Whatever differs
/// or cannot be read stays. An update never fails for it.
pub fn clear(list: &Receipt) -> usize {
    let mut removed = 0;
    for folder in folders(&list.root, |name| reserved(name)) {
        for generation in folders(&folder, |_| true) {
            removed += clear_generation(&generation, list);
            let _ = fs::remove_dir(&generation);
        }
        let _ = fs::remove_dir(&folder);
    }
    removed
}

fn folders(dir: &Path, wanted: impl Fn(&Path) -> bool) -> Vec<std::path::PathBuf> {
    let Ok(items) = fs::read_dir(dir) else {
        return Vec::new();
    };
    items
        .flatten()
        .filter(|item| wanted(Path::new(&item.file_name())))
        .map(|item| item.path())
        .filter(|path| matches!(metadata(path), Ok(Some(meta)) if ordinary(&meta) && meta.is_dir()))
        .collect()
}

fn clear_generation(dir: &Path, list: &Receipt) -> usize {
    let mut removed = 0;
    for (name, digest) in &list.files {
        let Ok(Some(copy)) = existing(dir, name) else {
            continue;
        };
        if let Some((file, _)) = verified(&copy, &[digest])
            && remove(file, &copy).is_ok()
        {
            removed += 1;
        }
    }
    // The set is sorted, so a folder comes after its parent.
    for name in list.dirs.iter().rev() {
        if let Ok(Some(empty)) = existing(dir, name) {
            let _ = fs::remove_dir(empty);
        }
    }
    removed
}
