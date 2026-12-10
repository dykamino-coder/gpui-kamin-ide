//! Temporary directories of the unit tests: one fresh root per test process.
//!
//! A root named by the process id alone is reused when Windows hands the same
//! id to a later test run; that run then finds the files, blocking files and
//! caches an earlier run left there. The root also carries the process start
//! time, so no run sees another's state.
use std::path::PathBuf;
use std::sync::OnceLock;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const PARENT: &str = "kamin-unit-tests";
/// Roots of finished runs older than this are removed by the next run.
const STALE: Duration = Duration::from_secs(24 * 60 * 60);

fn root() -> &'static PathBuf {
    static ROOT: OnceLock<PathBuf> = OnceLock::new();
    ROOT.get_or_init(|| {
        let parent = std::env::temp_dir().join(PARENT);
        sweep(&parent);
        let started = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        parent.join(format!("{}-{started}", std::process::id()))
    })
}

fn sweep(parent: &std::path::Path) {
    let Ok(entries) = std::fs::read_dir(parent) else {
        return;
    };
    for entry in entries.flatten() {
        let old = entry
            .metadata()
            .and_then(|meta| meta.modified())
            .ok()
            .and_then(|modified| modified.elapsed().ok())
            .is_some_and(|age| age > STALE);
        if old {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
}

/// `name` under this process's own root (not created).
pub(crate) fn dir(name: &str) -> PathBuf {
    root().join(name)
}

#[cfg(test)]
mod tests {
    #[test]
    fn each_process_gets_its_own_root_under_one_parent() {
        let a = super::dir("a");
        assert_eq!(a.parent(), super::dir("b").parent());
        let root = a.parent().unwrap().file_name().unwrap().to_string_lossy();
        assert!(root.starts_with(&format!("{}-", std::process::id())));
        assert_eq!(
            a.parent().unwrap().parent().unwrap(),
            std::env::temp_dir().join(super::PARENT)
        );
    }
}
