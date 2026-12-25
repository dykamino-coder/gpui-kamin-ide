//! Reserve a session family for its lifetime, even after rotation deletes part zero.

use super::{LIMIT, Recorder, folder, system};
use serde_json::Value;
use std::{
    fs, io,
    path::{Path, PathBuf},
    time::SystemTime,
};

fn reserve(dir: &Path, unix: u64) -> io::Result<PathBuf> {
    fs::create_dir_all(dir)?;
    for n in 0..u64::MAX {
        let path = dir.join(format!("session-{unix}-{n}.jsonl"));
        // A permanent empty reservation directory protects the entire family,
        // including after the ring has deleted the initial JSONL file.
        match fs::create_dir(path.with_extension("reserved")) {
            Ok(()) => return Ok(path),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
    }
    Err(io::Error::other("session name space exhausted"))
}

impl Recorder {
    pub fn start(header: Value) -> io::Result<Self> {
        let unix = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .map_or(0, |d| d.as_secs());
        Self::create(
            reserve(&folder(), unix)?,
            unix,
            header,
            LIMIT,
            system::os_event_time,
        )
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn same_second_sessions_have_distinct_reserved_families() {
        let path = super::super::tests::temp("reserved");
        let dir = path.parent().unwrap();
        let first = super::reserve(dir, 1).unwrap();
        let second = super::reserve(dir, 1).unwrap();
        assert_ne!(first, second);
    }
}
