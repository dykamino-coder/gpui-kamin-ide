//! Стабильный ключ владельца и миграция только снимков с доказуемым владельцем.
use super::HtmlCache;
use std::path::{Path, PathBuf};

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

fn v2_files(root: &Path, provider: &str, id: &str) -> Result<Vec<PathBuf>, String> {
    let mut pending = vec![root.to_path_buf()];
    let mut found = Vec::new();
    while let Some(dir) = pending.pop() {
        let entries = match std::fs::read_dir(&dir) {
            Ok(entries) => entries,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(e) => return Err(format!("scan {}: {e}", dir.display())),
        };
        for entry in entries {
            let entry = entry.map_err(|e| e.to_string())?;
            let kind = entry.file_type().map_err(|e| e.to_string())?;
            let path = entry.path();
            if kind.is_dir() {
                pending.push(path);
                continue;
            }
            if !kind.is_file() || entry.file_name() != "snapshot.json" {
                continue;
            }
            let hex: String = path
                .parent()
                .unwrap()
                .strip_prefix(root)
                .unwrap()
                .components()
                .map(|p| p.as_os_str().to_string_lossy())
                .collect();
            if !hex.is_ascii() || !hex.len().is_multiple_of(2) {
                continue;
            }
            let bytes: Option<Vec<_>> = (0..hex.len())
                .step_by(2)
                .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).ok())
                .collect();
            let Some(key) = bytes.and_then(|v| String::from_utf8(v).ok()) else {
                continue;
            };
            let mut parts = key.splitn(3, '\0');
            let _version = parts.next();
            if parts.next() == Some(provider) && parts.next() == Some(id) {
                found.push(path);
            }
        }
    }
    Ok(found)
}

impl HtmlCache {
    pub(super) fn path(&self, id: &str, provider: &str) -> PathBuf {
        encoded_path(
            self.root.join("webview-html-v3"),
            &format!("{provider}\0{id}"),
        )
    }

    pub(super) fn read_path(&self, id: &str, provider: &str) -> Result<Option<PathBuf>, String> {
        let path = self.path(id, provider);
        if path.exists() {
            return Ok(Some(path));
        }
        let previous = v2_files(&self.root.join("webview-html-v2"), provider, id)?
            .into_iter()
            .max_by_key(|p| std::fs::metadata(p).and_then(|m| m.modified()).ok());
        if let Some(previous) = previous {
            std::fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
            std::fs::rename(&previous, &path)
                .map_err(|e| format!("migrate {}: {e}", previous.display()))?;
            return Ok(Some(path));
        }
        Ok(None)
    }

    pub(super) fn delete_snapshot(&self, id: &str, provider: &str) -> Result<(), String> {
        let mut files = v2_files(&self.root.join("webview-html-v2"), provider, id)?;
        files.push(self.path(id, provider));
        for path in files {
            match std::fs::remove_file(&path) {
                Ok(()) => {}
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
                Err(e) => return Err(format!("forget {}: {e}", path.display())),
            }
            let mut parent = path.parent();
            while let Some(dir) = parent {
                if dir == self.root || std::fs::remove_dir(dir).is_err() {
                    break;
                }
                parent = dir.parent();
            }
        }
        Ok(())
    }
}
