//! Check each disk target off the UI thread and refuse every side of an alias.
use super::{Batch, Buffer, HashMap, Ordering, editor_file, mirror};

impl Buffer {
    fn verify_disk(&self) -> Result<(), String> {
        let path = &self.path;
        if !mirror::disk_writable(path) {
            return Err(format!("Cannot write {path}"));
        }
        let disk = editor_file::read(path).map_err(|err| format!("Cannot verify {path}: {err}"))?;
        if disk.base != Some(self.base) {
            return Err(format!("File changed on disk: {path}"));
        }
        Ok(())
    }
}

impl Batch {
    pub(super) fn verify_files(&mut self) -> Result<(), String> {
        if !self.all {
            return self.buffers[0].verify_disk();
        }
        // Include drafts without a loaded editor. No other owner may overwrite
        // their file, even if it was opened under another spelling.
        let mut paths = HashMap::new();
        for path in &self.skipped {
            if std::path::Path::new(path).is_absolute()
                && let Ok(key) = std::fs::canonicalize(path)
            {
                paths.insert(key, None);
            }
        }
        for i in 0..self.buffers.len() {
            self.progress.store(i, Ordering::Relaxed);
            let path = &self.buffers[i].path;
            let failure = match std::fs::canonicalize(path) {
                Err(err) => Some(format!("Cannot verify {path}: {err}")),
                Ok(key) => match paths.insert(key, Some(i)) {
                    Some(previous) => {
                        let error = format!("Multiple unsaved buffers for {path}");
                        if let Some(other) = previous {
                            self.buffers[other].failure = Some(error.clone());
                        }
                        Some(error)
                    }
                    None => self.buffers[i].verify_disk().err(),
                },
            };
            self.buffers[i].failure = failure;
        }
        Ok(())
    }
}
