//! Адрес опубликованного документа и его разрешения принадлежат владельцу страницы.
//! IPC никогда не восстанавливает адресата из короткого id после принятия сообщения.
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};

#[derive(Clone, Default)]
struct Page {
    modal: bool,
    document: String,
    roots: Vec<String>,
}
#[cfg(feature = "probe")]
pub(crate) fn resource_counts() -> [Option<usize>; 3] {
    [
        PAGES.lock().ok().map(|m| m.len()),
        RETAINED.lock().ok().map(|m| m.len()),
        EDITORS.lock().ok().map(|m| m.len()),
    ]
}

static PAGES: LazyLock<Mutex<HashMap<String, Page>>> = LazyLock::new(Default::default);
static RETAINED: LazyLock<Mutex<std::collections::HashSet<String>>> =
    LazyLock::new(Default::default);
pub(crate) fn retain(id: &str, retained: bool) {
    let mut ids = RETAINED.lock().unwrap();
    if retained {
        ids.insert(id.into());
    } else {
        ids.remove(id);
    }
}
pub(crate) fn retained(id: &str) -> bool {
    RETAINED.lock().unwrap().contains(id)
}
static EDITORS: LazyLock<Mutex<HashMap<String, String>>> = LazyLock::new(Default::default);

pub(crate) fn editor_id(owner: &str) -> Option<String> {
    let (kind, _extension, _lifetime, id, _tag): (String, String, String, String, bool) =
        serde_json::from_str(owner).ok()?;
    (kind == "editor").then_some(id)
}

pub(crate) fn editor_owner(id: &str) -> Option<String> {
    EDITORS.lock().unwrap().get(id).cloned()
}
pub(crate) fn reset_editors() {
    let ids: Vec<_> = EDITORS.lock().unwrap().keys().cloned().collect();
    for id in ids {
        super::webview_editor::close(&id);
    }
}

pub(crate) fn register_editor(id: &str, owner: &str) -> bool {
    if editor_id(owner).as_deref() != Some(id) {
        return false;
    }
    EDITORS.lock().unwrap().insert(id.into(), owner.into());
    true
}

pub(crate) fn publish(owner: &str, document: &str, roots: Vec<String>) {
    let mut pages = PAGES.lock().unwrap();
    let page = pages.entry(owner.into()).or_default();
    page.document = document.to_owned();
    page.roots = roots;
}

pub(crate) fn is_modal(id: &str) -> bool {
    editor_owner(id).is_some_and(|owner| PAGES.lock().unwrap().get(&owner).is_some_and(|p| p.modal))
}

pub(crate) fn mark_modal(owner: &str) {
    PAGES.lock().unwrap().entry(owner.into()).or_default().modal = true;
}

pub(crate) fn grant(owner: &str, roots: Vec<String>) {
    PAGES.lock().unwrap().entry(owner.into()).or_default().roots = roots;
}

pub(crate) fn roots(owner: &str) -> Vec<String> {
    PAGES
        .lock()
        .unwrap()
        .get(owner)
        .map(|p| p.roots.clone())
        .unwrap_or_default()
}

/// The extension's address of the owner's published document.
pub(crate) fn document_of(owner: &str) -> Option<String> {
    PAGES.lock().unwrap().get(owner).map(|p| p.document.clone())
}

/// The view's page is about to close: the host hears it first, on the same
/// ordered link, so it stops posting to that document instead of learning
/// from refused deliveries.
pub(crate) fn closing(id: &str) {
    closing_for(id, &super::webview_owner::key(id));
}

pub(crate) fn closing_for(id: &str, owner: &str) {
    let (Some(client), Some(document)) = (crate::host_link::client(), document_of(owner)) else {
        return;
    };
    let notice = json!({"__kaminClosing":true,"document":document});
    client.send(
        "kamin:webview:inbound",
        vec![json!(id), notice, json!(owner)],
    );
}

pub(crate) fn accepts(owner: &str, document: &str) -> bool {
    super::webview_owner::active(owner)
        && PAGES
            .lock()
            .unwrap()
            .get(owner)
            .is_some_and(|p| p.document == document)
}

pub(crate) fn bootstrap(owner: &str) -> String {
    let pages = PAGES.lock().unwrap();
    let Some(page) = pages.get(owner) else {
        return String::new();
    };
    let target = json!({"owner": owner, "document": page.document,"modal":page.modal})
        .to_string()
        .replace('<', "\\u003c");
    format!("<script>window.__kaminTarget={target};</script>")
}

pub(crate) fn reject(id: &str, envelope: &Value, reason: &str) {
    crate::web::startup_log(format!(
        "[wv:delivery-rejected] view={id:?} reason={reason} sequence={}",
        envelope["sequence"]
    ));
    if let Some(client) = crate::host_link::client() {
        let ack = json!({"__kaminAck":true,"owner":envelope["owner"],"document":envelope["document"],"sequence":envelope["sequence"],"accepted":false});
        client.send(
            "kamin:webview:inbound",
            vec![json!(id), ack, envelope["owner"].clone()],
        );
    }
}

pub(crate) fn forget(owner: &str) {
    PAGES.lock().unwrap().remove(owner);
    if let Some(id) = editor_id(owner) {
        let mut editors = EDITORS.lock().unwrap();
        if editors.get(&id).is_some_and(|value| value == owner) {
            editors.remove(&id);
            retain(&id, false);
        }
    }
}
