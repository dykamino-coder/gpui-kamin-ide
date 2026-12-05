//! Один адрес владения для RPC, памяти, документов и дисковой очереди.
//! Короткий id — только индекс активного проекта, никогда ключ снимка.
use super::events::{ShellEvent, TermEvent};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use smol::channel::Sender;
use std::collections::{HashMap, HashSet};
use std::sync::{LazyLock, Mutex};

/// Wire format совпадает с TS: [extensionId, providerPath, viewId, projectRoot].
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub(crate) struct ViewOwnerKey(pub String, pub String, pub String, pub Option<String>);

impl ViewOwnerKey {
    pub(crate) fn storage(&self) -> String {
        serde_json::to_string(self).unwrap()
    }

    pub(crate) fn parse(key: &str) -> Option<Self> {
        serde_json::from_str(key).ok()
    }

    pub(super) fn same_owner(&self, other: &Self) -> bool {
        self.0 == other.0 && self.1 == other.1 && self.2 == other.2
    }
}

#[derive(Default)]
#[cfg_attr(test, derive(Debug))]
struct Ownership {
    project: Option<Option<String>>,
    descriptors: HashMap<String, (String, String)>,
    runtime: HashMap<String, (String, String)>,
    revoked: HashSet<(String, String, String)>,
}
static OWNERS: LazyLock<Mutex<Ownership>> = LazyLock::new(Default::default);

pub(crate) fn key(id: &str) -> String {
    if ViewOwnerKey::parse(id).is_some() || super::webview_page::editor_id(id).is_some() {
        return id.into();
    }
    if let Some(owner) = super::webview_page::editor_owner(id) {
        return owner;
    }
    with_key(id, |key| key)
}

/// The callback may claim resolve state, but must not perform RPC or reacquire ownership.
pub(super) fn with_key<T>(id: &str, action: impl FnOnce(String) -> T) -> T {
    let owner = OWNERS.lock().unwrap();
    #[cfg(test)]
    trace(format_args!("with_key {id} registry={owner:?}"));
    let key = match (&owner.project, owner.descriptors.get(id)) {
        (Some(root), Some((extension, provider))) => {
            ViewOwnerKey(extension.clone(), provider.clone(), id.into(), root.clone()).storage()
        }
        _ => id.into(),
    };
    action(key)
}

pub(crate) fn view_id(key: &str) -> String {
    if let Some(id) = super::webview_page::editor_id(key) {
        return id;
    }
    ViewOwnerKey::parse(key).map_or_else(|| key.into(), |key| key.2)
}

pub(crate) fn active(key: &str) -> bool {
    if let Some(id) = super::webview_page::editor_id(key) {
        return super::webview_page::editor_owner(&id).as_deref() == Some(key);
    }
    let Some(owner) = ViewOwnerKey::parse(key) else {
        return true;
    };
    self::key(&owner.2) == key
}

/// Только доверенное событие host/inventory устанавливает владельца, не IPC страницы.
pub(super) fn identity(payload: &Value, registration: bool) -> Option<String> {
    let id = payload.get("id")?.as_str()?;
    let provider = payload.get("provider")?.as_str()?;
    let extension = payload.get("extensionId")?.as_str()?;
    let project = payload.get("project")?;
    let project = if project.is_null() {
        None
    } else {
        Some(project.as_str()?.to_owned())
    };
    let mut owner = OWNERS.lock().unwrap();
    #[cfg(test)]
    trace(format_args!(
        "identity registration={registration} payload={payload} registry={owner:?}"
    ));
    if owner.project.as_ref() != Some(&project) {
        #[cfg(test)]
        trace(format_args!("identity rejected: project mismatch"));
        return None;
    }
    if !registration && owner.descriptors.get(id) != Some(&(extension.into(), provider.into())) {
        #[cfg(test)]
        trace(format_args!("identity rejected: owner mismatch"));
        return None;
    }
    if registration {
        owner
            .revoked
            .remove(&(extension.into(), provider.into(), id.into()));
        owner
            .runtime
            .insert(id.into(), (extension.into(), provider.into()));
    }
    owner
        .descriptors
        .insert(id.into(), (extension.into(), provider.into()));
    #[cfg(test)]
    trace(format_args!("identity accepted registry={owner:?}"));
    Some(ViewOwnerKey(extension.into(), provider.into(), id.into(), project).storage())
}

pub(super) fn inventory(descriptors: HashMap<String, (String, String)>, tx: &Sender<ShellEvent>) {
    {
        let mut owner = OWNERS.lock().unwrap();
        #[cfg(test)]
        trace(format_args!(
            "inventory incoming={descriptors:?} registry={owner:?}"
        ));
        owner.descriptors = descriptors
            .into_iter()
            .filter(|(id, (extension, provider))| {
                !owner
                    .revoked
                    .contains(&(extension.clone(), provider.clone(), id.clone()))
            })
            .collect();
        let runtime = owner.runtime.clone();
        owner.descriptors.extend(runtime);
    }
    refresh(tx);
    request_active();
}

pub(super) fn revoke(extension: &str, provider: &str, id: &str) {
    let mut owner = OWNERS.lock().unwrap();
    owner
        .revoked
        .insert((extension.into(), provider.into(), id.into()));
    if owner.descriptors.get(id) == Some(&(extension.into(), provider.into())) {
        owner.descriptors.remove(id);
    }
    if owner.runtime.get(id) == Some(&(extension.into(), provider.into())) {
        owner.runtime.remove(id);
    }
}

pub(super) fn workspace(root: Option<String>, tx: &Sender<ShellEvent>) {
    {
        let mut owner = OWNERS.lock().unwrap();
        #[cfg(test)]
        trace(format_args!("workspace root={root:?} registry={owner:?}"));
        if owner.project.as_ref() == Some(&root) {
            return;
        }
        let old = owner
            .project
            .as_ref()
            .map(|project| {
                owner
                    .descriptors
                    .iter()
                    .map(|(id, (ext, path))| {
                        ViewOwnerKey(ext.clone(), path.clone(), id.clone(), project.clone())
                            .storage()
                    })
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        for key in old {
            crate::host_link::view_resolution()
                .lock()
                .unwrap()
                .forget(&key);
            // Событие несёт прежний key: поздний forget не удаляет страницу нового проекта.
            let _ = tx.try_send(ShellEvent::Term(TermEvent::WebviewForgotten(key)));
        }
        owner.project = Some(root);
    };
    refresh(tx);
    request_active();
}

fn request_active() {
    let ids: Vec<_> = {
        let owner = OWNERS.lock().unwrap();
        if owner.project.is_none() {
            return;
        }
        owner.descriptors.keys().cloned().collect()
    };
    std::thread::spawn(move || {
        if let Some(client) = crate::host_link::client() {
            for id in ids {
                super::connect::request_view(&client, &id);
            }
        }
    });
}

fn refresh(tx: &Sender<ShellEvent>) {
    let keys: Vec<_> = {
        let owner = OWNERS.lock().unwrap();
        let Some(project) = &owner.project else {
            return;
        };
        owner
            .descriptors
            .iter()
            .map(|(id, (ext, path))| {
                ViewOwnerKey(ext.clone(), path.clone(), id.clone(), project.clone())
            })
            .collect()
    };
    for key in keys {
        super::connect::register_dynamic_webview(&key.2);
        let storage = key.storage();
        super::webview_state::bind_project(&storage, &key.1, serde_json::json!(key.3));
        super::webview_html::bootstrap(&storage, &key.1, tx);
    }
}

pub(super) fn owned_keys(extension: &str, provider: &str, id: &str) -> Vec<String> {
    // Ключи всех уже посещённых проектов собираются из единственного владельца HTML.
    super::webview_html::keys()
        .into_iter()
        .filter(|key| {
            ViewOwnerKey::parse(key)
                .is_some_and(|key| key.0 == extension && key.1 == provider && key.2 == id)
        })
        .collect()
}

#[cfg(test)]
fn trace(event: std::fmt::Arguments<'_>) {
    super::workspace_test_trace::record(event);
}
