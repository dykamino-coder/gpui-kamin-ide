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
        let Some((saved, html)) = latest else {
            return false;
        };
        if saved.provider != stamp.provider
            || saved.installation.is_none()
            || saved.installation != stamp.installation
        {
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
        // Unknown legacy pages stay on disk without execution or migration.
        // A cold inventory verifies installed bytes on this worker, never UI.
        let path = self.path(id, &stamp.provider);
        let snapshot = match std::fs::read(&path) {
            Ok(bytes) => {
                serde_json::from_slice::<serde_json::Value>(&bytes).map_err(|e| e.to_string())?
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(error) => return Err(error.to_string()),
        };
        let Some(html) = snapshot.get("html").and_then(serde_json::Value::as_str) else {
            return Ok(());
        };
        if snapshot
            .get("installation")
            .and_then(serde_json::Value::as_str)
            .is_none()
        {
            return Ok(());
        }
        let expected = match &stamp.installation {
            Some(value) => value.clone(),
            None => installation::identity(std::path::Path::new(&stamp.provider))?,
        };
        if snapshot
            .get("installation")
            .and_then(serde_json::Value::as_str)
            != Some(expected.as_str())
        {
            return Ok(());
        }
        let publication = prepare(id, html);
        let current = self.current.lock().unwrap();
        if current.get(id) == Some(stamp) {
            self.latest.lock().unwrap().insert(
                id.into(),
                (
                    Stamp {
                        installation: Some(expected),
                        ..stamp.clone()
                    },
                    Arc::from(html),
                ),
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
        let Some((stamp, _)) = self
            .latest
            .lock()
            .unwrap()
            .get(id)
            .cloned()
            .filter(|(stamp, latest)| stamp.provider == provider && latest.as_ref() == html)
        else {
            return Ok(());
        };
        // Use activation's identity, never bytes replaced underneath running code.
        let Some(installation) = &stamp.installation else {
            return Ok(());
        };
        let path = self.path(id, provider);
        let tmp = path.with_extension(format!("{}.tmp", std::process::id()));
        let snapshot = serde_json::json!({ "html": html, "installation": installation });
        let result = (|| {
            std::fs::create_dir_all(path.parent().unwrap())?;
            std::fs::write(&tmp, snapshot.to_string())?;
            // Один worker упорядочивает rename; приём HTML не ждёт диска.
            let still_current = self
                .latest
                .lock()
                .unwrap()
                .get(id)
                .is_some_and(|(owner, latest)| owner == &stamp && latest.as_ref() == html);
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
