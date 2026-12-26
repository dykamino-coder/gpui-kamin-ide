//! Enumeration decodes the same path key used for writes and owner cancellation.
use super::Pages;
use crate::host::webview_owner::ViewOwnerKey;
use std::path::{Path, PathBuf};

fn files(root: &Path) -> Result<Vec<(String, PathBuf)>, String> {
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
            if let Some(key) = bytes.and_then(|v| String::from_utf8(v).ok()) {
                found.push((key, path));
            }
        }
    }
    Ok(found)
}

impl Pages {
    pub(super) fn delete_owner(&self, owner: &ViewOwnerKey) -> Result<(), String> {
        let mut errors = Vec::new();
        for (key, _) in files(&self.root.join("webview-state-v1"))? {
            if ViewOwnerKey::parse(&key).is_some_and(|key| owner.same_owner(&key))
                && let Err(error) = self.delete_state(&key)
            {
                errors.push(error);
            }
        }
        if errors.is_empty() {
            Ok(())
        } else {
            Err(errors.join("; "))
        }
    }
}
