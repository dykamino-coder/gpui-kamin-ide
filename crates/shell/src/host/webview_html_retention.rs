//! История ограничена числом и байтами; активные страницы и не записанные формы живы.
use super::*;
use crate::host::{webview_owner, webview_state::storage};

const RECENT_PAGES: usize = 8;
const HTML_BYTES: usize = 32 * 1024 * 1024;

impl HtmlCache {
    pub(super) fn touch(&self, id: &str) {
        let mut recent = self.recent.lock().unwrap();
        recent.retain(|key| key != id);
        recent.push_back(id.into());
    }

    pub(super) fn trim(&self) {
        let recent = self.recent.lock().unwrap().clone();
        for id in recent {
            let count = self.current.lock().unwrap().len();
            let bytes: usize = self
                .latest
                .lock()
                .unwrap()
                .values()
                .map(|(_, html)| html.len())
                .sum();
            if count <= RECENT_PAGES && bytes <= HTML_BYTES {
                break;
            }
            if webview_owner::active(&id) {
                continue;
            }
            if let Err(error) = self.evict(&id) {
                crate::web::startup_log(format!("[wv:history-retained] {error}"));
            }
        }
    }

    fn evict(&self, id: &str) -> Result<(), String> {
        let stamp = self.current.lock().unwrap().get(id).cloned();
        let Some(stamp) = stamp else { return Ok(()) };
        let latest = self.latest.lock().unwrap().get(id).cloned();
        if let Some((stamp, html)) = latest {
            self.save_latest(id, &stamp.provider, &html)?;
        }
        let archived = storage::archive(&self.root, id)?;
        let mut current = self.current.lock().unwrap();
        if current.get(id) == Some(&stamp)
            && !webview_owner::active(id)
            && storage::evict(id, &archived)
        {
            current.remove(id);
            self.latest.lock().unwrap().remove(id);
            self.recent.lock().unwrap().retain(|key| key != id);
        }
        Ok(())
    }
}
