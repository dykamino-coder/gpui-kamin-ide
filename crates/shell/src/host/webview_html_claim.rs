//! Неизменяемая принадлежность прежнего, ещё не project-qualified кэша.
use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

static CLAIMS: LazyLock<Mutex<HashMap<PathBuf, Option<String>>>> = LazyLock::new(Default::default);
type ViewOwners = HashMap<String, (String, String)>;
static VIEWS: LazyLock<Mutex<HashMap<PathBuf, ViewOwners>>> = LazyLock::new(Default::default);

// Raw main pages have no provider field. Capture the unique installed owner,
// including disabled extensions, before allowing migration or owner deletion.
pub(super) fn capture_views(data: &Path, cache: &Path, views: HashMap<String, (String, String)>) {
    let path = data.join("webview-html-legacy-views.json");
    let existed = path.exists();
    if !existed {
        let result = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
            .and_then(|mut file| file.write_all(serde_json::to_string(&views).unwrap().as_bytes()));
        if let Err(error) = result {
            crate::web::startup_log(format!("[wv:legacy-views] {}: {error}", path.display()));
        }
    }
    let captured = std::fs::read(&path)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_else(|| if existed { HashMap::new() } else { views });
    VIEWS
        .lock()
        .unwrap()
        .entry(cache.into())
        .or_insert(captured);
}

pub(super) fn permits_view(cache: &Path, key: &crate::host::webview_owner::ViewOwnerKey) -> bool {
    VIEWS
        .lock()
        .unwrap()
        .get(cache)
        .and_then(|views| views.get(&key.2))
        == Some(&(key.0.clone(), key.1.clone()))
}

pub(super) fn project(cache: &Path) -> Option<Option<String>> {
    CLAIMS.lock().unwrap().get(cache).cloned()
}

pub(super) fn claim_legacy(data: &Path, cache: &Path) {
    let path = data.join("webview-html-legacy-owner.json");
    let existed = path.exists();
    let previous = if !existed {
        // До запуска sidecar: --open-folder ещё не перезаписал workspace.json.
        let project = std::fs::read(data.join("workspace.json"))
            .ok()
            .and_then(|text| serde_json::from_slice::<serde_json::Value>(&text).ok())
            .and_then(|value| value.get("path").cloned())
            .filter(|value| value.is_null() || value.is_string());
        if let Some(project) = &project {
            let result = std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&path)
                .and_then(|mut file| {
                    file.write_all(
                        serde_json::json!({"project":project})
                            .to_string()
                            .as_bytes(),
                    )
                });
            if let Err(error) = result {
                crate::web::startup_log(format!("[wv:legacy-claim] {}: {error}", path.display()));
            }
        }
        project
    } else {
        None
    };
    let project = std::fs::read(&path)
        .ok()
        .and_then(|text| serde_json::from_slice::<serde_json::Value>(&text).ok())
        .or(previous.map(|project| serde_json::json!({"project":project})))
        .and_then(|value| match value.get("project")? {
            serde_json::Value::Null => Some(None),
            serde_json::Value::String(root) => Some(Some(root.clone())),
            _ => None,
        });
    if let Some(project) = project {
        CLAIMS.lock().unwrap().insert(cache.into(), project);
    } else {
        crate::web::startup_log(
            "[wv:legacy-claim] previous project unknown; unowned HTML withheld".into(),
        );
    }
}

pub(super) fn permits(cache: &Path, project: &Option<String>) -> bool {
    CLAIMS.lock().unwrap().get(cache) == Some(project)
}
