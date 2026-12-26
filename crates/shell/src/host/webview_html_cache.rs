//! Поставщик и ревизия определяют право публикации и отмены документа.
use super::*;

impl Pages {
    pub(super) fn new(root: std::path::PathBuf) -> Self {
        Self {
            current: Mutex::default(),
            recent: Mutex::default(),
            root,
        }
    }

    /// `None`: this generation has registered the view already.
    pub(super) fn begin(&self, id: &str, provider: &str, generation: &str) -> Option<Stamp> {
        self.touch(id);
        let mut current = self.current.lock().unwrap();
        if current
            .get(id)
            .is_some_and(|old| old.provider == provider && old.generation == generation)
        {
            return None;
        }
        let stamp = Stamp {
            provider: provider.into(),
            generation: generation.into(),
            revision: 0,
        };
        crate::host::webview_state::bind(id, provider);
        current.insert(id.into(), stamp.clone());
        Some(stamp)
    }

    /// `false`: the view is known already.
    pub(super) fn expect(&self, id: &str, provider: &str) -> bool {
        let known = self.current.lock().unwrap().contains_key(id);
        !known && self.begin(id, provider, "inventory").is_some()
    }

    pub(super) fn forget(&self, id: &str, provider: &str, publish: impl FnOnce()) -> bool {
        let mut current = self.current.lock().unwrap();
        if current.get(id).is_some_and(|s| s.provider == provider) {
            current.remove(id);
            self.recent.lock().unwrap().retain(|key| key != id);
            crate::host::webview_state::forget(id);
            publish();
            return true;
        }
        false
    }

    pub(super) fn accept(&self, id: &str, stamp: &Stamp, publish: impl FnOnce()) -> bool {
        let mut current = self.current.lock().unwrap();
        let Some(old) = current.get_mut(id) else {
            return false;
        };
        if old.provider != stamp.provider
            || old.generation != stamp.generation
            || old.revision >= stamp.revision
        {
            return false;
        }
        *old = stamp.clone();
        publish();
        true
    }
}
