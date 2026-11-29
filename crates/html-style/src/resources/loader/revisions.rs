//! Read related file revisions in one bounded directory enumeration on Windows.
//! DirEntry metadata comes from that enumeration, without another file query.

use super::{Locator, ResourceLoader, ResourceUrl, Revision, SyncLoader};
use std::collections::HashMap;
use std::ffi::OsStr;
use std::os::windows::fs::MetadataExt;
use std::path::Path;

pub(super) fn read(urls: &[&ResourceUrl]) -> Vec<Revision> {
    let mut result = vec![None; urls.len()];
    let mut directories: HashMap<&Path, Vec<usize>> = HashMap::new();
    for (index, url) in urls.iter().enumerate() {
        if let Locator::File(path) = &url.locator
            && let Some(parent) = path.parent()
            && path.file_name().is_some()
        {
            directories.entry(parent).or_default().push(index);
        }
    }
    for (parent, indices) in directories {
        if indices.len() < 2 {
            continue;
        }
        let Ok(entries) = std::fs::read_dir(parent) else {
            continue;
        };
        let mut wanted: HashMap<&OsStr, Vec<usize>> = HashMap::new();
        for index in &indices {
            let Locator::File(path) = &urls[*index].locator else {
                unreachable!();
            };
            wanted
                .entry(path.file_name().unwrap())
                .or_default()
                .push(*index);
        }
        // Large unrelated directories must not turn a small request into a full scan.
        let budget = indices.len().saturating_mul(32).clamp(256, 4096);
        for entry in entries.take(budget) {
            let Ok(entry) = entry else { break };
            let Some(indices) = wanted.remove(entry.file_name().as_os_str()) else {
                continue;
            };
            // Reparse points require the ordinary query to follow their target.
            if let Ok(metadata) = entry.metadata()
                && metadata.file_attributes() & 0x400 == 0
            {
                let revision = if metadata.is_file() {
                    Revision::File {
                        len: metadata.len(),
                        modified: metadata.modified().ok(),
                    }
                } else {
                    Revision::Absent
                };
                for index in indices {
                    result[index] = Some(revision.clone());
                }
            }
            if wanted.is_empty() {
                break;
            }
        }
    }
    result
        .into_iter()
        .zip(urls)
        .map(|(revision, url)| {
            // Missing entries, alternate case, enumeration errors and unsupported
            // locators preserve the single-file lookup's semantics.
            revision.unwrap_or_else(|| SyncLoader.revision(url))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn batches_observe_replacements_creation_deletion_and_request_order() {
        let directory =
            std::env::temp_dir().join(format!("kamin-revisions-{}", std::process::id()));
        std::fs::create_dir_all(&directory).unwrap();
        let paths = [
            directory.join("a"),
            directory.join("b"),
            directory.join("missing"),
        ];
        std::fs::write(&paths[0], b"first").unwrap();
        std::fs::write(&paths[1], b"second").unwrap();
        let mut urls: Vec<_> = paths
            .iter()
            .map(|path| ResourceUrl::resolve(path.to_str().unwrap(), None).0)
            .collect();
        urls.push(ResourceUrl::resolve("data:text/plain,immutable", None).0);
        urls.push(urls[0].clone());
        urls.push(ResourceUrl::resolve("https://example.com/missing", None).0);
        let urls: Vec<_> = urls.iter().collect();
        let check = || {
            let expected: Vec<_> = urls.iter().map(|url| SyncLoader.revision(url)).collect();
            let actual = SyncLoader.revisions(&urls);
            assert_eq!(actual, expected);
            actual
        };
        let before = check();
        std::fs::write(&paths[0], b"replaced with a different length").unwrap();
        std::fs::remove_file(&paths[1]).unwrap();
        std::fs::write(&paths[2], b"appeared").unwrap();
        let after = check();
        for index in 0..3 {
            assert_ne!(before[index], after[index]);
        }
        for path in &paths {
            if path.exists() {
                std::fs::remove_file(path).unwrap();
            }
        }
        std::fs::remove_dir(directory).unwrap();
    }
}
