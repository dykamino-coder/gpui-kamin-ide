//! Дисковые снимки изолированы по поставщику. I/O выполняет только HTML-worker.
use super::*;

impl HtmlCache {
    pub(super) fn path(&self, id: &str, provider: &str) -> std::path::PathBuf {
        // Однозначная кодировка без разделителей, компоненты короче лимита Windows.
        let key = format!("{}\0{provider}\0{id}", env!("CARGO_PKG_VERSION"));
        let key: String = key.bytes().map(|b| format!("{b:02x}")).collect();
        key.as_bytes()
            .chunks(100)
            .fold(self.root.join("webview-html-v2"), |path, part| {
                path.join(std::str::from_utf8(part).unwrap())
            })
            .join("snapshot.json")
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
        let latest = self.latest.lock().unwrap().get(id).cloned();
        if let Some((provider, html)) = latest {
            if provider == stamp.provider {
                let publication = prepare(id, &html);
                let current = self.current.lock().unwrap();
                if current.get(id) == Some(stamp) {
                    publish(tx, id, publication);
                }
                return Ok(());
            }
        }
        let path = self.path(id, &stamp.provider);
        let text = match std::fs::read_to_string(&path) {
            Ok(text) => text,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(error) => return Err(format!("read {}: {error}", path.display())),
        };
        let snapshot: Value =
            serde_json::from_str(&text).map_err(|e| format!("decode {}: {e}", path.display()))?;
        let html = snapshot
            .get("html")
            .and_then(Value::as_str)
            .ok_or("HTML snapshot has no document")?;
        let publication = prepare(id, html);
        let current = self.current.lock().unwrap();
        if current.get(id) == Some(stamp) {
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
            let _ = std::fs::remove_file(&tmp);
        }
        result.map_err(|e| format!("write {}: {e}", path.display()))
    }
}
