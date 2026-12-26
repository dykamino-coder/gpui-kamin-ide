//! История ограничена числом; активные страницы и не записанные формы живы.
use super::*;
use crate::host::{webview_owner, webview_state::storage};

const RECENT_PAGES: usize = 8;

impl Pages {
    pub(super) fn touch(&self, id: &str) {
        let mut recent = self.recent.lock().unwrap();
        recent.retain(|key| key != id);
        recent.push_back(id.into());
    }

    pub(super) fn trim(&self) {
        #[cfg(test)]
        {
            *TRIMS.lock().unwrap().entry(self.root.clone()).or_default() += 1;
        }
        let mut count = self.current.lock().unwrap().len();
        let recent = self.recent.lock().unwrap().clone();
        for id in recent {
            if count <= RECENT_PAGES {
                break;
            }
            if webview_owner::active(&id) {
                continue;
            }
            match self.evict(&id) {
                Ok(true) => count -= 1,
                Ok(false) => {}
                Err(error) => crate::web::startup_log(format!("[wv:history-retained] {error}")),
            }
        }
    }

    /// Вытеснить страницу; `true` — запись ушла из памяти.
    fn evict(&self, id: &str) -> Result<bool, String> {
        let stamp = self.current.lock().unwrap().get(id).cloned();
        let Some(stamp) = stamp else {
            return Ok(false);
        };
        let archived = storage::archive(&self.root, id)?;
        let mut current = self.current.lock().unwrap();
        if current.get(id) == Some(&stamp)
            && !webview_owner::active(id)
            && storage::evict(id, &archived)
        {
            current.remove(id);
            self.recent.lock().unwrap().retain(|key| key != id);
            return Ok(true);
        }
        Ok(false)
    }
}

/// Проходы `trim` по корню: тест простоя работника.
#[cfg(test)]
pub(super) static TRIMS: std::sync::LazyLock<Mutex<HashMap<std::path::PathBuf, usize>>> =
    std::sync::LazyLock::new(Mutex::default);
