//! Архив формы при вытеснении: освобождение памяти разрешает только успешная запись.
use super::{STATES, Snapshot};
use std::path::{Path, PathBuf};

pub(crate) fn path(root: &Path, id: &str) -> PathBuf {
    crate::host::webview_html::state_path(root, id)
}

pub(crate) fn archive(root: &Path, id: &str) -> Result<Option<Snapshot>, String> {
    let snapshot = STATES.lock().unwrap().get(id).cloned();
    let Some(snapshot) = snapshot else {
        return Ok(None);
    };
    let path = path(root, id);
    let value = serde_json::json!({"key":id,"provider":snapshot.provider,
        "project":snapshot.project,"state":snapshot.state.as_deref(),
        "hasState":snapshot.state.is_some()});
    crate::atomic_file::replace_without_waiting(&path, value.to_string().as_bytes())
        .map_err(|error| format!("archive {}: {error}", path.display()))?;
    Ok(Some(snapshot))
}

pub(crate) fn flush(root: &Path) -> Result<(), String> {
    let keys: Vec<_> = STATES.lock().unwrap().keys().cloned().collect();
    let mut errors = Vec::new();
    for key in keys {
        if let Err(error) = archive(root, &key) {
            errors.push(error);
        }
    }
    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors.join("; "))
    }
}

pub(crate) fn evict(id: &str, archived: &Option<Snapshot>) -> bool {
    let mut states = STATES.lock().unwrap();
    match (states.get(id), archived) {
        (None, None) => true,
        (Some(current), Some(saved))
            if current.document == saved.document
                && current.sequence == saved.sequence
                && current.provider == saved.provider
                && current.project == saved.project =>
        {
            states.remove(id);
            true
        }
        _ => false,
    }
}

pub(crate) fn restore(root: &Path, id: &str) {
    let expected = {
        let states = STATES.lock().unwrap();
        let Some(snapshot) = states.get(id) else {
            return;
        };
        if snapshot.state.is_some() || snapshot.sequence != 0 {
            return;
        }
        (
            snapshot.provider.clone(),
            snapshot.project.clone(),
            snapshot.document,
        )
    };
    let path = path(root, id);
    let bytes = match std::fs::read(&path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return,
        Err(error) => {
            crate::web::startup_log(format!("[wv:state-restore] {}: {error}", path.display()));
            return;
        }
    };
    let saved: serde_json::Value = match serde_json::from_slice(&bytes) {
        Ok(saved) => saved,
        Err(error) => {
            crate::web::startup_log(format!("[wv:state-restore] {}: {error}", path.display()));
            return;
        }
    };
    if saved["key"] != id || saved["provider"] != expected.0 || saved["project"] != expected.1 {
        crate::web::startup_log(format!(
            "[wv:state-restore] owner mismatch: {}",
            path.display()
        ));
        return;
    }
    let mut states = STATES.lock().unwrap();
    if let Some(snapshot) = states.get_mut(id)
        && snapshot.document == expected.2
        && snapshot.sequence == 0
        && snapshot.state.is_none()
    {
        snapshot.state =
            (saved["hasState"] == true).then(|| std::sync::Arc::new(saved["state"].clone()));
        snapshot.dirty = true;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_state_that_could_not_be_saved_leaves_no_file_behind() {
        let root = crate::test_temp::dir("state-archive");
        let id = "archive-to-a-taken-place";
        STATES
            .lock()
            .unwrap()
            .insert(id.into(), Snapshot::default());
        let place = path(&root, id);
        std::fs::create_dir_all(place.join("taken")).unwrap();
        let saved = archive(&root, id);
        STATES.lock().unwrap().remove(id);
        assert!(saved.is_err());
        let folder = std::fs::read_dir(place.parent().unwrap()).unwrap();
        assert_eq!(folder.count(), 1, "only what was there");
    }
}
