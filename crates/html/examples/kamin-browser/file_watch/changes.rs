//! Coalesce changed open-file state at receipt, before the GUI queue can delay it.

use crate::{origin::ActionStart, paths};
use std::{path::PathBuf, time::SystemTime};

pub(super) struct Changes {
    path: PathBuf,
    observed: Option<(SystemTime, u64)>,
    pending: Option<ActionStart>,
}

impl Changes {
    pub(super) fn new(path: PathBuf) -> Self {
        Self {
            observed: paths::stamp(&path),
            path,
            pending: None,
        }
    }

    pub(super) fn select(&mut self, path: PathBuf) {
        if self.path != path {
            *self = Self::new(path);
        }
    }

    /// Return true only when the consumer needs its single wake token.
    pub(super) fn observe(&mut self, start: ActionStart) -> bool {
        let stamp = paths::stamp(&self.path);
        if stamp == self.observed {
            return false;
        }
        self.observed = stamp;
        // Further changes retain the first unprocessed content-change time.
        if self.pending.is_some() {
            return false;
        }
        self.pending = Some(start);
        true
    }

    pub(super) fn take(&mut self) -> Option<(PathBuf, ActionStart)> {
        self.pending.take().map(|start| (self.path.clone(), start))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::origin::{Origin, Source};
    use futures::{StreamExt, channel::mpsc};
    use std::{
        sync::atomic::{AtomicUsize, Ordering},
        time::{Duration, Instant},
    };

    struct File(PathBuf);

    impl File {
        fn new() -> Self {
            static NEXT: AtomicUsize = AtomicUsize::new(0);
            let directory = std::env::current_dir()
                .unwrap()
                .join("target")
                .join(format!(
                    "watch-state-{}-{}",
                    std::process::id(),
                    NEXT.fetch_add(1, Ordering::Relaxed)
                ));
            std::fs::create_dir_all(&directory).unwrap();
            let path = directory.join("watched-long-name.html");
            std::fs::write(&path, "before").unwrap();
            Self(path)
        }

        fn write(&self, length: usize) {
            std::fs::write(&self.0, vec![b'x'; length]).unwrap();
        }
    }

    impl Drop for File {
        fn drop(&mut self) {
            std::fs::remove_file(&self.0).unwrap();
            std::fs::remove_dir(self.0.parent().unwrap()).unwrap();
        }
    }

    fn start(at: Instant) -> ActionStart {
        ActionStart::at(at, Origin::Autonomous(Source::FileWatcher))
    }

    #[test]
    fn state_is_observed_through_every_open_path_spelling() {
        let file = File::new();
        let mut aliases = vec![
            file.0.clone(),
            file.0
                .strip_prefix(std::env::current_dir().unwrap())
                .unwrap()
                .to_path_buf(),
        ];
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::ffi::OsStrExt;
            use windows::{Win32::Storage::FileSystem::GetShortPathNameW, core::PCWSTR};
            aliases.push(PathBuf::from(file.0.to_string_lossy().to_uppercase()));
            aliases.push(PathBuf::from(file.0.to_string_lossy().replace('\\', "/")));
            let wide: Vec<_> = file.0.as_os_str().encode_wide().chain(Some(0)).collect();
            let mut short = vec![0; 32768];
            let length =
                unsafe { GetShortPathNameW(PCWSTR(wide.as_ptr()), Some(&mut short)) } as usize;
            assert!(length > 0 && length < short.len());
            aliases.push(PathBuf::from(String::from_utf16(&short[..length]).unwrap()));
        }
        for (index, alias) in aliases.into_iter().enumerate() {
            let mut changes = Changes::new(alias.clone());
            assert!(changes.observed.is_some(), "{alias:?}");
            file.write(20 + index);
            let received = start(Instant::now());
            assert!(changes.observe(received), "{alias:?}");
            let (path, pending) = changes.take().unwrap();
            assert_eq!(path, alias);
            assert_eq!(pending.at, received.at);
        }
    }

    #[test]
    fn unchanged_notification_cannot_claim_the_next_save() {
        let file = File::new();
        let mut changes = Changes::new(file.0.clone());
        let before = Instant::now();
        assert!(!changes.observe(start(before)));
        file.write(40);
        let saved = before + Duration::from_millis(20);
        assert!(changes.observe(start(saved)));
        assert_eq!(changes.take().unwrap().1.at, saved);
    }

    #[test]
    fn stalled_consumer_keeps_one_wake_and_the_first_changed_state() {
        let file = File::new();
        let mut changes = Changes::new(file.0.clone());
        let (mut sender, mut receiver) = mpsc::channel(1);
        let first = Instant::now();
        for index in 0..1000 {
            file.write(20 + index);
            if changes.observe(start(first + Duration::from_millis(index as u64))) {
                sender.try_send(()).unwrap();
            }
        }
        drop(sender);
        assert_eq!(
            futures::executor::block_on(async { receiver.by_ref().count().await }),
            1
        );
        assert_eq!(changes.take().unwrap().1.at, first);
        assert!(changes.take().is_none());
        file.write(7);
        assert!(changes.observe(start(Instant::now())));
    }

    #[test]
    fn selecting_a_different_file_discards_the_previous_pending_change() {
        let old = File::new();
        let new = File::new();
        let mut changes = Changes::new(old.0.clone());
        old.write(40);
        assert!(changes.observe(start(Instant::now())));
        changes.select(new.0.clone());
        assert!(changes.take().is_none());
        new.write(20);
        assert!(changes.observe(start(Instant::now())));
        assert_eq!(changes.take().unwrap().0, new.0);
    }
}
