//! До активации HTML читается только для установленных и включённых поставщиков.
use super::events::ShellEvent;
use kamin_sidecar::HostMode;
use serde_json::Value;
use smol::channel::Sender;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

pub(super) fn start(mode: &HostMode, data_dir: &Path, cache_dir: &Path, tx: Sender<ShellEvent>) {
    let builtin = match mode {
        HostMode::Runtime { runtime_dir } => runtime_dir.join("builtin-extensions"),
        HostMode::DevRepo { repo_root } => repo_root.join("builtin-extensions"),
    };
    let data_dir = data_dir.to_owned();
    let cache_dir = cache_dir.to_owned();
    std::thread::spawn(move || {
        let (active, legacy) = owners(&[builtin, data_dir.join("extensions")], &data_dir);
        if let Some(legacy) = legacy {
            super::webview_html::claim_legacy_views(&data_dir, &cache_dir, legacy);
        }
        super::webview_owner::window_views(window_scoped(&active));
        super::webview_owner::inventory(active, &tx);
    });
}

fn json(path: &Path) -> Result<Option<Value>, String> {
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("{}: {e}", path.display())),
    };
    serde_json::from_slice(&bytes)
        .map(Some)
        .map_err(|e| format!("{}: {e}", path.display()))
}

type Owners = HashMap<String, (String, String)>;

/// Views of the active owners that declare `"kaminScope": "window"`: their page
/// belongs to the window and survives a switch of the open folder.
fn window_scoped(active: &Owners) -> HashSet<String> {
    let mut manifests = HashMap::new();
    let mut window = HashSet::new();
    for (id, (_, path)) in active {
        let manifest = manifests
            .entry(path.clone())
            .or_insert_with(|| json(&Path::new(path).join("package.json")).ok().flatten());
        let declared = manifest
            .as_ref()
            .and_then(|m| m.pointer("/contributes/views")?.as_object())
            .into_iter()
            .flat_map(|views| views.values().filter_map(Value::as_array).flatten())
            .any(|view| view["id"] == id.as_str() && view["kaminScope"] == "window");
        if declared {
            window.insert(id.clone());
        }
    }
    window
}
/// Webview ids of a manifest; `None` when its shape is wrong anywhere on the
/// way, so the inventory stays incomplete and the next start reads it again.
/// A manifest that is not an object, or a view whose `type` is not a string,
/// used to look like "no webviews" and pinned the legacy inventory without
/// them (panel privacy recheck 7, Б4).
fn view_ids(manifest: &Value) -> Option<Vec<&str>> {
    let manifest = manifest.as_object()?;
    let Some(contributes) = manifest.get("contributes") else {
        return Some(Vec::new());
    };
    let contributes = contributes.as_object()?;
    let Some(views) = contributes.get("views") else {
        return Some(Vec::new());
    };
    let mut ids = Vec::new();
    for container in views.as_object()?.values() {
        for view in container.as_array()? {
            let view = view.as_object()?;
            let kind = match view.get("type") {
                None => None,
                Some(kind) => Some(kind.as_str()?),
            };
            if kind == Some("webview") {
                ids.push(view.get("id")?.as_str()?);
            }
        }
    }
    Some(ids)
}
fn owners(roots: &[PathBuf], data_dir: &Path) -> (Owners, Option<Owners>) {
    let stored = match json(&data_dir.join("global-state.json")) {
        Ok(Some(value)) if value.is_object() => value,
        Ok(None) => serde_json::json!({}),
        Err(error) => {
            crate::web::startup_log(format!(
                "[wv:inventory-untrusted] {error}; cold HTML skipped"
            ));
            return Default::default();
        }
        _ => {
            crate::web::startup_log(
                "[wv:inventory-untrusted] invalid state object; cold HTML skipped".to_owned(),
            );
            return Default::default();
        }
    };
    if [
        stored.get("byExt"),
        stored.get("byExt").and_then(|v| v.get("kaminide.core")),
    ]
    .iter()
    .any(|value| value.is_some_and(|v| !v.is_object()))
    {
        crate::web::startup_log(
            "[wv:inventory-untrusted] invalid state namespace; cold HTML skipped".to_owned(),
        );
        return Default::default();
    }
    let disabled = stored
        .get("byExt")
        .and_then(|v| v.get("kaminide.core"))
        .and_then(|v| v.get("disabledExtensions"));
    let disabled: HashSet<_> = match disabled {
        None => HashSet::new(),
        Some(Value::Array(values)) if values.iter().all(Value::is_string) => {
            values.iter().filter_map(Value::as_str).collect()
        }
        _ => {
            crate::web::startup_log(
                "[wv:inventory-untrusted] invalid disabledExtensions; cold HTML skipped".to_owned(),
            );
            return Default::default();
        }
    };
    let mut owners = HashMap::new();
    let mut ambiguous = HashSet::new();
    let mut legacy = HashMap::new();
    let mut legacy_ambiguous = HashSet::new();
    let mut complete = true;
    for root in roots {
        let entries = match std::fs::read_dir(root) {
            Ok(entries) => entries,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(e) => {
                complete = false;
                crate::web::startup_log(format!(
                    "[wv:inventory-read-failed] {}: {e}",
                    root.display()
                ));
                continue;
            }
        };
        for entry in entries {
            let entry = match entry {
                Ok(entry) => entry,
                Err(e) => {
                    complete = false;
                    crate::web::startup_log(format!("[wv:inventory-read-failed] {e}"));
                    continue;
                }
            };
            let path = entry.path();
            let manifest = match json(&path.join("package.json")) {
                Ok(Some(manifest)) => manifest,
                Ok(None) => continue,
                Err(e) => {
                    complete = false;
                    crate::web::startup_log(format!("[wv:inventory-read-failed] {e}"));
                    continue;
                }
            };
            let extension = format!(
                "{}.{}",
                manifest["publisher"].as_str().unwrap_or("unknown"),
                manifest["name"].as_str().unwrap_or("unnamed")
            );
            let Some(ids) = view_ids(&manifest) else {
                complete = false;
                crate::web::startup_log(format!(
                    "[wv:inventory-untrusted] {}: invalid contributes.views",
                    path.display()
                ));
                continue;
            };
            for id in ids {
                if legacy
                    .insert(
                        id.to_owned(),
                        (extension.clone(), path.to_string_lossy().into_owned()),
                    )
                    .is_some()
                {
                    legacy_ambiguous.insert(id.to_owned());
                }
                if disabled.contains(extension.as_str()) {
                    continue;
                }
                // Два установленных поставщика одного id запрещают холодное чтение.
                if owners
                    .insert(
                        id.to_owned(),
                        (extension.clone(), path.to_string_lossy().into_owned()),
                    )
                    .is_some()
                {
                    ambiguous.insert(id.to_owned());
                }
            }
        }
    }
    owners.retain(|id, _| !ambiguous.contains(id));
    legacy.retain(|id, _| !legacy_ambiguous.contains(id));
    (owners, complete.then_some(legacy))
}

#[cfg(test)]
#[path = "webview_inventory_tests.rs"]
mod tests;
