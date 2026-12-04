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
            let Some(containers) = manifest["contributes"]["views"].as_object() else {
                continue;
            };
            for view in containers.values().filter_map(Value::as_array).flatten() {
                if view["type"] != "webview" {
                    continue;
                }
                let Some(id) = view["id"].as_str() else {
                    continue;
                };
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
mod tests {
    use super::*;

    #[test]
    fn host_audit_cold_inventory_excludes_disabled_and_ambiguous_owners() {
        let root = std::env::temp_dir().join(format!("kamin-inventory-{}", std::process::id()));
        for (dir, name, view) in [
            ("a", "enabled", "form"),
            ("b", "disabled", "disabled"),
            ("c", "duplicate", "ambiguous"),
            ("d", "duplicate2", "ambiguous"),
        ] {
            let path = root.join("extensions").join(dir);
            std::fs::create_dir_all(&path).unwrap();
            std::fs::write(path.join("package.json"), serde_json::json!({"publisher":"test","name":name,"contributes":{"views":{"sidebar":[{"id":view,"type":"webview"}]}}}).to_string()).unwrap();
        }
        std::fs::write(
            root.join("global-state.json"),
            r#"{"byExt":{"kaminide.core":{"disabledExtensions":["test.disabled"]}}}"#,
        )
        .unwrap();
        assert_eq!(
            owners(&[root.join("extensions")], &root).0,
            HashMap::from([(
                "form".into(),
                (
                    "test.enabled".into(),
                    root.join("extensions")
                        .join("a")
                        .to_string_lossy()
                        .into_owned()
                )
            )])
        );
        for invalid in [
            "{",
            r#"{"byExt":null}"#,
            r#"{"byExt":{"kaminide.core":null}}"#,
            r#"{"byExt":{"kaminide.core":{"disabledExtensions":null}}}"#,
            r#"{"byExt":"invalid"}"#,
            r#"{"byExt":{"kaminide.core":{"disabledExtensions":"unknown"}}}"#,
        ] {
            std::fs::write(root.join("global-state.json"), invalid).unwrap();
            assert!(
                owners(&[root.join("extensions")], &root).0.is_empty(),
                "untrusted disabled inventory enabled cold HTML"
            );
        }
    }
}
