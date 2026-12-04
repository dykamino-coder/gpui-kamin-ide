//! Дисковые снимки изолированы по поставщику. HTML пишет worker;
//! холодное состояние читает фоновый запрос провайдера, вне потока UI.
use super::*;

impl HtmlCache {
    pub(super) fn publish_resident(
        &self,
        id: &str,
        stamp: &Stamp,
        tx: &Sender<ShellEvent>,
    ) -> bool {
        let latest = self.latest.lock().unwrap().get(id).cloned();
        let Some((provider, html)) = latest else {
            return false;
        };
        if provider != stamp.provider {
            return false;
        }
        let publication = prepare(id, &html);
        let current = self.current.lock().unwrap();
        if current.get(id) == Some(stamp) {
            publish(tx, id, publication);
        }
        true
    }

    pub(super) fn load(
        &self,
        id: &str,
        stamp: &Stamp,
        tx: &Sender<ShellEvent>,
    ) -> Result<(), String> {
        if self.current.lock().unwrap().get(id) != Some(stamp) {
            return Ok(());
        }
        if self.publish_resident(id, stamp, tx) {
            return Ok(());
        }
        super::super::webview_state::storage::restore(&self.root, id);
        let Some(html) = self.read_html(id, &stamp.provider)? else {
            return Ok(());
        };
        let publication = prepare(id, &html);
        let current = self.current.lock().unwrap();
        if current.get(id) == Some(stamp) {
            self.latest.lock().unwrap().insert(
                id.into(),
                (stamp.provider.clone(), Arc::from(html.as_str())),
            );
            publish(tx, id, publication);
        }
        Ok(())
    }

    #[cfg(test)]
    pub(super) fn save(&self, id: &str, stamp: &Stamp, html: &str) -> Result<(), String> {
        if self.current.lock().unwrap().get(id) != Some(stamp) {
            return Ok(());
        }
        self.save_latest(id, &stamp.provider, html)
    }

    pub(super) fn save_latest(&self, id: &str, provider: &str, html: &str) -> Result<(), String> {
        let path = self.path(id, provider);
        let tmp = path.with_extension(format!("{}.tmp", std::process::id()));
        let snapshot = serde_json::json!({ "html": html });
        let result = (|| {
            std::fs::create_dir_all(path.parent().unwrap())?;
            std::fs::write(&tmp, snapshot.to_string())?;
            // Один worker упорядочивает rename; приём HTML не ждёт диска.
            let still_current = self
                .latest
                .lock()
                .unwrap()
                .get(id)
                .is_some_and(|(owner, latest)| owner == provider && latest.as_ref() == html);
            if still_current {
                std::fs::rename(&tmp, &path)?;
            }
            Ok::<_, std::io::Error>(())
        })();
        if tmp.exists() {
            if let Err(error) = std::fs::remove_file(&tmp) {
                crate::web::startup_log(format!(
                    "[wv:html-temp-cleanup-failed] {}: {error}",
                    tmp.display()
                ));
            }
        }
        result.map_err(|e| format!("write {}: {e}", path.display()))
    }
}

pub(crate) fn restore_state(id: &str) {
    super::super::webview_state::storage::restore(&owner().0.root, id);
}
