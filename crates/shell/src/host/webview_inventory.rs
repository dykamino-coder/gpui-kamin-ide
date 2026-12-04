//! До активации HTML читается только для установленных и включённых поставщиков.
use super::{events::ShellEvent, webview_html};
use kamin_sidecar::HostMode;
use serde_json::Value;
use smol::channel::Sender;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

pub(super) fn start(mode: &HostMode, data_dir: &Path, tx: Sender<ShellEvent>) {
    let builtin = match mode {
        HostMode::Runtime { runtime_dir } => runtime_dir.join("builtin-extensions"),
        HostMode::DevRepo { repo_root } => repo_root.join("builtin-extensions"),
    };
    let data_dir = data_dir.to_owned();
    std::thread::spawn(move || {
        for (id, provider) in owners(&[builtin, data_dir.join("extensions")], &data_dir) {
            webview_html::bootstrap(&id, &provider, &tx);
        }
    });
}

fn json(path: &Path) -> Option<Value> {
    serde_json::from_slice(&std::fs::read(path).ok()?).ok()
}

fn owners(roots: &[PathBuf], data_dir: &Path) -> HashMap<String, String> {
    let stored = json(&data_dir.join("global-state.json")).unwrap_or(Value::Null);
    let disabled: HashSet<_> = stored["byExt"]["kaminide.core"]["disabledExtensions"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect();
    let mut owners = HashMap::new();
    let mut ambiguous = HashSet::new();
    for root in roots {
        let Ok(entries) = std::fs::read_dir(root) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let Some(manifest) = json(&path.join("package.json")) else {
                continue;
            };
            let extension = format!(
                "{}.{}",
                manifest["publisher"].as_str().unwrap_or("unknown"),
                manifest["name"].as_str().unwrap_or("unnamed")
            );
            if disabled.contains(extension.as_str()) {
                continue;
            }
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
                // Два установленных поставщика одного id запрещают холодное чтение.
                if owners
                    .insert(id.to_owned(), path.to_string_lossy().into_owned())
                    .is_some()
                {
                    ambiguous.insert(id.to_owned());
                }
            }
        }
    }
    owners.retain(|id, _| !ambiguous.contains(id));
    owners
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
            owners(&[root.join("extensions")], &root),
            HashMap::from([(
                "form".into(),
                root.join("extensions")
                    .join("a")
                    .to_string_lossy()
                    .into_owned()
            )])
        );
    }
}
