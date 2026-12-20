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

    /// Один проход по истории: итоги считаются один раз и уменьшаются по мере
    /// вытеснения (прежде пересчитывались на каждый ключ — n² под mutex).
    pub(super) fn trim(&self) {
        #[cfg(test)]
        {
            *TRIMS.lock().unwrap().entry(self.root.clone()).or_default() += 1;
        }
        let mut count = self.current.lock().unwrap().len();
        let mut bytes: usize = self
            .latest
            .lock()
            .unwrap()
            .values()
            .map(|(_, html)| html.len())
            .sum();
        let recent = self.recent.lock().unwrap().clone();
        for id in recent {
            if count <= RECENT_PAGES && bytes <= HTML_BYTES {
                break;
            }
            if webview_owner::active(&id) {
                continue;
            }
            match self.evict(&id) {
                Ok(Some(freed)) => {
                    count -= 1;
                    bytes = bytes.saturating_sub(freed);
                }
                Ok(None) => {}
                Err(error) => crate::web::startup_log(format!("[wv:history-retained] {error}")),
            }
        }
    }

    /// Вытеснить страницу; `Some(байты HTML)` — запись ушла из памяти.
    fn evict(&self, id: &str) -> Result<Option<usize>, String> {
        let stamp = self.current.lock().unwrap().get(id).cloned();
        let Some(stamp) = stamp else { return Ok(None) };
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
            let freed = self.latest.lock().unwrap().remove(id);
            self.recent.lock().unwrap().retain(|key| key != id);
            return Ok(Some(freed.map_or(0, |(_, html)| html.len())));
        }
        Ok(None)
    }
}

/// Проходы `trim` по корню кеша: тест простоя работника.
#[cfg(test)]
pub(super) static TRIMS: std::sync::LazyLock<Mutex<HashMap<std::path::PathBuf, usize>>> =
    std::sync::LazyLock::new(Mutex::default);
