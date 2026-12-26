//! Files an earlier version installed and this one no longer ships.
//!
//! Unpacking only writes: a program, a module or a page that left the product
//! stayed on the disk of everyone who updates, and could still be loaded.

use std::collections::BTreeSet;
use std::path::{Component, Path, PathBuf};

/// Every file this version ships, by its path inside the install folder.
#[derive(Default)]
pub struct Shipped(BTreeSet<String>);

impl Shipped {
    pub fn add(&mut self, rel: &Path) {
        self.0.insert(key(rel));
    }

    fn has(&self, rel: &Path) -> bool {
        self.0.contains(&key(rel))
    }

    /// The folders that belong to the program. Beside them, in the install
    /// folder itself, a person may keep files of their own.
    fn folders(&self) -> BTreeSet<&str> {
        self.0
            .iter()
            .filter_map(|file| file.split_once('/').map(|(top, _)| top))
            .collect()
    }
}

/// Windows compares file names without case.
fn key(rel: &Path) -> String {
    rel.components()
        .filter_map(|part| match part {
            Component::Normal(name) => Some(name.to_string_lossy().to_lowercase()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("/")
}

/// Delete what `shipped` does not name in the program's folders; answers how
/// many files went. A file in use stays until the next update.
pub fn remove(dir: &Path, shipped: &Shipped) -> usize {
    shipped
        .folders()
        .into_iter()
        .map(|top| clean(dir, Path::new(top), shipped))
        .sum()
}

fn clean(dir: &Path, folder: &Path, shipped: &Shipped) -> usize {
    let Ok(entries) = std::fs::read_dir(dir.join(folder)) else {
        return 0;
    };
    let mut removed = 0;
    for entry in entries.flatten() {
        let rel: PathBuf = folder.join(entry.file_name());
        // A link is not followed: what it leads to is not the program's.
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        if kind.is_dir() {
            removed += clean(dir, &rel, shipped);
            // Only an empty folder goes.
            let _ = std::fs::remove_dir(entry.path());
        } else if kind.is_file() && !shipped.has(&rel) && std::fs::remove_file(entry.path()).is_ok()
        {
            removed += 1;
        }
    }
    removed
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_update_removes_what_the_new_version_no_longer_ships() {
        let dir = std::env::temp_dir().join(format!("kamin-retired-{}", std::process::id()));
        let put = |rel: &str| {
            let path = dir.join(rel);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, b"x").unwrap();
        };
        for rel in [
            "app.exe",
            "notes of the person.txt",
            "own folder/keep.txt",
            "locales/en-US.pak",
            "locales/af.pak",
            "runtime/Host.mjs",
            "runtime/node_modules/pty/bin/OpenConsole.exe",
            "runtime/node_modules/ws/index.js",
        ] {
            put(rel);
        }
        let mut shipped = Shipped::default();
        for rel in [
            "app.exe",
            "./locales/en-US.pak",
            "runtime/host.mjs",
            "runtime/node_modules/ws/index.js",
        ] {
            shipped.add(Path::new(rel));
        }

        assert_eq!(remove(&dir, &shipped), 2);

        for kept in [
            "app.exe",
            "notes of the person.txt",
            "own folder/keep.txt",
            "locales/en-US.pak",
            "runtime/Host.mjs",
            "runtime/node_modules/ws/index.js",
        ] {
            assert!(dir.join(kept).is_file(), "{kept} was removed");
        }
        assert!(!dir.join("locales/af.pak").exists());
        assert!(!dir.join("runtime/node_modules/pty").exists());
        std::fs::remove_dir_all(&dir).ok();
    }
}
