//! Поставщик и ревизия определяют право публикации и отмены документа.
use super::*;

impl HtmlCache {
    #[cfg(test)]
    pub(super) fn begin(&self, id: &str, provider: &str, generation: &str) -> Option<Stamp> {
        let identity = installation::identity(std::path::Path::new(provider))
            .unwrap_or_else(|_| "test-fixture".into());
        self.begin_installation(id, provider, generation, Some(&identity))
    }

    pub(super) fn begin_installation(
        &self,
        id: &str,
        provider: &str,
        generation: &str,
        installation: Option<&str>,
    ) -> Option<Stamp> {
        self.touch(id);
        let mut current = self.current.lock().unwrap();
        let stamp = Stamp {
            provider: provider.into(),
            generation: generation.into(),
            installation: installation.map(str::to_owned),
            revision: 0,
        };
        if current.get(id).is_some_and(|old| {
            old.provider == provider
                && old.generation == generation
                && old.installation == stamp.installation
        }) {
            return None;
        }
        crate::host::webview_state::bind(id, provider);
        current.insert(id.into(), stamp.clone());
        self.latest.lock().unwrap().retain(|key, (owner, _)| {
            key != id
                || (owner.provider == provider
                    && owner.installation.is_some()
                    && owner.installation == stamp.installation)
        });
        Some(stamp)
    }

    pub(super) fn cold(&self, id: &str, provider: &str) -> Option<Stamp> {
        self.touch(id);
        let mut current = self.current.lock().unwrap();
        if current.contains_key(id) {
            return None;
        }
        let stamp = Stamp {
            provider: provider.into(),
            generation: "cold-inventory".into(),
            installation: None,
            revision: 0,
        };
        crate::host::webview_state::bind(id, provider);
        current.insert(id.into(), stamp.clone());
        Some(stamp)
    }

    pub(super) fn forget(&self, id: &str, provider: &str, publish: impl FnOnce()) -> bool {
        let mut current = self.current.lock().unwrap();
        if current.get(id).is_some_and(|s| s.provider == provider) {
            current.remove(id);
            self.latest.lock().unwrap().remove(id);
            self.recent.lock().unwrap().retain(|key| key != id);
            crate::host::webview_state::forget(id);
            publish();
            return true;
        }
        false
    }

    #[cfg(test)]
    pub(super) fn accept(
        &self,
        id: &str,
        stamp: &Stamp,
        html: &str,
        publish: impl FnOnce(),
    ) -> bool {
        self.accept_shared(id, stamp, Arc::from(html), publish)
    }

    pub(super) fn accept_shared(
        &self,
        id: &str,
        stamp: &Stamp,
        html: Arc<str>,
        publish: impl FnOnce(),
    ) -> bool {
        let mut current = self.current.lock().unwrap();
        let Some(old) = current.get_mut(id) else {
            return false;
        };
        if old.provider != stamp.provider
            || old.generation != stamp.generation
            || old.installation != stamp.installation
            || old.revision >= stamp.revision
        {
            return false;
        }
        *old = stamp.clone();
        self.latest
            .lock()
            .unwrap()
            .insert(id.into(), (stamp.clone(), html));
        publish();
        true
    }
}
