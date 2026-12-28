//! The paths of a watch as its host wants to read them.

use std::collections::HashSet;
use std::ffi::OsString;
use std::os::windows::ffi::{OsStrExt as _, OsStringExt as _};
use std::path::{Path, PathBuf};
use windows::Win32::Storage::FileSystem::GetLongPathNameW;
use windows::core::PCWSTR;

/// A file opened by its 8.3 name is reported by it; the host knows the long one.
/// A lost file has none any more.
pub fn long_name(root: &Path, name: String) -> String {
    if !name.contains('~') {
        return name;
    }
    let whole = |path: &Path| std::path::absolute(path).ok().and_then(|p| long_path(&p));
    whole(&root.join(&name))
        .zip(whole(root))
        .and_then(|(file, root)| Some(file.strip_prefix(root).ok()?.to_str()?.to_owned()))
        .unwrap_or(name)
}

fn long_path(path: &Path) -> Option<PathBuf> {
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
    let mut long = vec![0; 32 * 1024];
    // SAFETY: `wide` ends with a zero and lives for the call, the slice carries its length.
    let length = unsafe { GetLongPathNameW(PCWSTR(wide.as_ptr()), Some(&mut long)) } as usize;
    let long = long.get(..length).filter(|text| !text.is_empty())?;
    Some(OsString::from_wide(long).into())
}

/// What the host reads of a file is its last state, so a change says nothing
/// new after another event of the same path.
pub fn without_repeats(changes: impl Iterator<Item = (String, bool)>) -> Vec<(String, bool)> {
    let mut seen = HashSet::new();
    changes
        .filter(|(name, moved)| seen.insert(name.clone()) || *moved)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_short_name_is_told_as_the_long_one() {
        let dir = std::env::temp_dir().join(format!("kamin-watch-short-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("a long name of a file.txt"), "x").unwrap();
        assert_eq!(long_name(&dir, "plain.txt".into()), "plain.txt");
        assert_eq!(long_name(&dir, "GONE~1.TXT".into()), "GONE~1.TXT");
        // A volume may keep no short names.
        if dir.join("ALONGN~1.TXT").exists() {
            assert_eq!(
                long_name(&dir, "ALONGN~1.TXT".into()),
                "a long name of a file.txt"
            );
        }
        std::fs::remove_dir_all(dir).unwrap();
    }
}
