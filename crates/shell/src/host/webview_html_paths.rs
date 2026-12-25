//! Стабильный ключ владельца и перенос прежних форматов кеша при обновлении.
use super::HtmlCache;
use std::path::{Path, PathBuf};

// Historical migration fixtures only; executable snapshots use verified load().
#[cfg(test)]
fn legacy_document<'a>(id: &str, html: &'a str) -> &'a str {
    // Main сохранял уже подготовленный документ. Убираем только его shim:
    // иначе старый acquireVsCodeApi перекроет актуальный протокол снимков.
    let prefix = format!(
        "<script>(function(){{var s=window.__kaminInitialState;var V={};",
        serde_json::json!(id)
    );
    if html.starts_with(&prefix)
        && let Some((shim, document)) = html.split_once("})();</script>")
        && shim.contains("window.acquireVsCodeApi=function(){return api}")
        && shim.contains("window.__kaminDeliver=")
    {
        return document;
    }
    html
}

fn encoded_path(root: PathBuf, key: &str) -> PathBuf {
    let encoded: String = key.bytes().map(|b| format!("{b:02x}")).collect();
    encoded
        .as_bytes()
        .chunks(100)
        .fold(root, |path, part| {
            path.join(std::str::from_utf8(part).unwrap())
        })
        .join("snapshot.json")
}

pub(crate) fn state_path(root: &Path, id: &str) -> PathBuf {
    encoded_path(root.join("webview-state-v1"), id)
}

fn v2_files(root: &Path, provider: &str, id: &str) -> Result<Vec<PathBuf>, String> {
    Ok(super::scan::files(root)?
        .into_iter()
        .filter_map(|(key, path)| {
            let mut parts = key.splitn(3, '\0');
            let _version = parts.next();
            (parts.next() == Some(provider) && parts.next() == Some(id)).then_some(path)
        })
        .collect())
}

impl HtmlCache {
    fn legacy_path(&self, id: &str) -> Option<PathBuf> {
        let relative = Path::new(id);
        (!relative.as_os_str().is_empty()
            && relative
                .components()
                .all(|c| matches!(c, std::path::Component::Normal(_))))
        .then(|| self.root.join("webview-html").join(format!("{id}.html")))
    }

    pub(super) fn path(&self, id: &str, provider: &str) -> PathBuf {
        if crate::host::webview_owner::ViewOwnerKey::parse(id).is_some() {
            return encoded_path(self.root.join("webview-html-v4"), id);
        }
        encoded_path(
            self.root.join("webview-html-v3"),
            &format!("{provider}\0{id}"),
        )
    }

    #[cfg(test)]
    pub(super) fn read_html(&self, id: &str, provider: &str) -> Result<Option<String>, String> {
        let path = self.path(id, provider);
        if let Some(html) = candidate(&path, false, id) {
            return Ok(Some(html));
        }
        let owner = crate::host::webview_owner::ViewOwnerKey::parse(id);
        if owner
            .as_ref()
            .is_some_and(|key| !super::claim::permits(&self.root, &key.3))
        {
            return Ok(None);
        }
        let short = owner.as_ref().map_or(id, |key| key.2.as_str());
        let v3 = encoded_path(
            self.root.join("webview-html-v3"),
            &format!("{provider}\0{short}"),
        );
        let mut previous = v2_files(&self.root.join("webview-html-v2"), provider, short)
            .unwrap_or_else(|error| {
                crate::web::startup_log(format!("[wv:migration-scan] {error}"));
                Vec::new()
            });
        previous.sort_by_key(|p| {
            std::cmp::Reverse(std::fs::metadata(p).and_then(|m| m.modified()).ok())
        });
        let mut sources = vec![(v3, false)];
        sources.extend(previous.into_iter().map(|p| (p, false)));
        if owner
            .as_ref()
            .is_none_or(|key| super::claim::permits_view(&self.root, key))
        {
            sources.extend(self.legacy_path(short).map(|p| (p, true)));
        }
        let Some((source, html)) = sources
            .into_iter()
            .find_map(|(source, raw)| candidate(&source, raw, short).map(|html| (source, html)))
        else {
            return Ok(None);
        };
        // Читаемая страница не зависит от права записи нового формата.
        let tmp = path.with_extension("migration.tmp");
        let migrated = std::fs::create_dir_all(path.parent().unwrap())
            .and_then(|()| std::fs::write(&tmp, serde_json::json!({"html":html}).to_string()))
            .and_then(|()| std::fs::rename(&tmp, &path));
        match migrated {
            Ok(()) => {
                if let Err(error) = std::fs::remove_file(&source) {
                    crate::web::startup_log(format!(
                        "[wv:legacy-cleanup-failed] {}: {error}",
                        source.display()
                    ));
                }
            }
            Err(error) => {
                crate::web::startup_log(format!("[wv:migration-write] {}: {error}", path.display()))
            }
        }
        Ok(Some(html))
    }

    pub(super) fn delete_snapshot(&self, id: &str, provider: &str) -> Result<(), String> {
        let mut errors = Vec::new();
        let owner = crate::host::webview_owner::ViewOwnerKey::parse(id);
        let short = owner.as_ref().map_or(id, |key| key.2.as_str());
        let legacy_allowed = owner
            .as_ref()
            .is_none_or(|key| super::claim::permits(&self.root, &key.3));
        let mut files = if legacy_allowed {
            v2_files(&self.root.join("webview-html-v2"), provider, short).unwrap_or_else(|e| {
                errors.push(e);
                Vec::new()
            })
        } else {
            Vec::new()
        };
        files.push(self.path(id, provider));
        files.push(state_path(&self.root, id));
        if legacy_allowed {
            files.push(encoded_path(
                self.root.join("webview-html-v3"),
                &format!("{provider}\0{short}"),
            ));
            if owner
                .as_ref()
                .is_none_or(|key| super::claim::permits_view(&self.root, key))
            {
                files.extend(self.legacy_path(short));
            }
        }
        for path in files {
            match std::fs::remove_file(&path) {
                Ok(()) => {}
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
                Err(e) => {
                    errors.push(format!("forget {}: {e}", path.display()));
                    continue;
                }
            }
            let mut parent = path.parent();
            while let Some(dir) = parent {
                if dir == self.root || std::fs::remove_dir(dir).is_err() {
                    break;
                }
                parent = dir.parent();
            }
        }
        if errors.is_empty() {
            Ok(())
        } else {
            Err(errors.join("; "))
        }
    }
}

#[cfg(test)]
fn candidate(path: &Path, raw: bool, id: &str) -> Option<String> {
    let result = if raw {
        std::fs::read_to_string(path)
            .map_err(|error| error.to_string())
            .and_then(|html| {
                if html.starts_with("<style id=\"__kaminThemeVars\">") {
                    Err("legacy document contains a baked theme".into())
                } else {
                    Ok(legacy_document(id, &html).to_owned())
                }
            })
    } else {
        read_snapshot(path)
    };
    match result {
        Ok(html) => Some(html),
        Err(error) => {
            if path.exists() {
                crate::web::startup_log(format!("[wv:migration-read] {}: {error}", path.display()));
            }
            None
        }
    }
}

#[cfg(test)]
fn read_snapshot(path: &Path) -> Result<String, String> {
    let text = std::fs::read(path).map_err(|e| format!("read {}: {e}", path.display()))?;
    let snapshot: serde_json::Value =
        serde_json::from_slice(&text).map_err(|e| format!("decode {}: {e}", path.display()))?;
    snapshot
        .get("html")
        .and_then(serde_json::Value::as_str)
        .map(str::to_owned)
        .ok_or_else(|| "HTML snapshot has no document".into())
}
