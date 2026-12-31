//! Один адрес владения для RPC, памяти, документов и дисковой очереди.
//! Короткий id — только индекс активного проекта, никогда ключ снимка.
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::sync::{LazyLock, Mutex};

#[path = "webview_owner_switch.rs"]
mod switch;
pub(super) use switch::workspace;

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
    /// Views declared `"kaminScope": "window"`: their page belongs to the window,
    /// not to the open folder, so their key never carries a project and a folder
    /// switch neither forgets nor re-resolves them.
    window: HashSet<String>,
    /// The scope a view came with: the extension host decides it (`viewScope`),
    /// also for the pages no manifest names, and it outlives a new inventory.
    stated: HashMap<String, bool>,
}
static OWNERS: LazyLock<Mutex<Ownership>> = LazyLock::new(Default::default);

impl Ownership {
    fn of_window(&self, id: &str) -> bool {
        let stated = self.stated.get(id).copied();
        stated.unwrap_or_else(|| self.window.contains(id))
    }

    /// The project part of `id`'s key: `None` for a window view, else the folder.
    fn project_of(&self, id: &str) -> Option<Option<String>> {
        let root = self.project.as_ref()?;
        Some(if self.of_window(id) {
            None
        } else {
            root.clone()
        })
    }
}

/// The trusted manifest inventory names the window-scoped views.
pub(super) fn window_views(ids: HashSet<String>) {
    OWNERS.lock().unwrap().window = ids;
}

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
    let key = match (owner.project_of(id), owner.descriptors.get(id)) {
        (Some(root), Some((extension, provider))) => {
            ViewOwnerKey(extension.clone(), provider.clone(), id.into(), root).storage()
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
    // A registration (trusted exthost event) states the view's scope; later
    // events of the view are checked against what it registered.
    if registration {
        let window = payload.get("scope").and_then(Value::as_str) == Some("window");
        owner.stated.insert(id.into(), window);
    }
    if owner.project_of(id) != Some(project.clone()) {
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

pub(super) fn inventory(descriptors: HashMap<String, (String, String)>) {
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
    switch::refresh(true);
    switch::request_active(true);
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
        owner.stated.remove(id);
    }
}

pub(super) fn owned_keys(extension: &str, provider: &str, id: &str) -> Vec<String> {
    // Ключи всех уже посещённых проектов собираются из единственного владельца страниц.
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
