//! JSON-снимок принадлежит полному ключу владельца и проекта. Документ получает снимок
//! до shim; старое поколение и запоздалая запись не могут его заменить.

use serde_json::Value;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
#[path = "webview_feed_edges.rs"]
pub(crate) mod feed_edges;
#[path = "webview_state_storage.rs"]
pub(super) mod storage;
#[path = "webview_state_sync.rs"]
mod sync;
pub(crate) use sync::{flush, restore_panels};

#[derive(Clone, Default)]
pub(crate) struct Snapshot {
    provider: String,
    project: Value,
    document: u64,
    sequence: u64,
    state: Option<Arc<Value>>,
    edges: feed_edges::Edges,
    dirty: bool,
    /// The host has no such page now: asking again changes nothing until the
    /// page speaks or its view is named anew, and a resolve takes it along.
    refused: bool,
    /// How often the view was named: a refusal asked for before the last time
    /// says nothing about the page the host knows now.
    named: u64,
}

impl Snapshot {
    fn name(&mut self) {
        self.named += 1;
        if std::mem::take(&mut self.refused) {
            sync::wake();
        }
    }
}
#[cfg(feature = "probe")]
pub(crate) fn resource_counts() -> [Option<usize>; 1] {
    [STATES.lock().ok().map(|m| m.len())]
}

static STATES: LazyLock<Mutex<HashMap<String, Snapshot>>> = LazyLock::new(Default::default);
static DOCUMENTS: AtomicU64 = AtomicU64::new(1);
pub(crate) const MAX_SNAPSHOT_BYTES: usize = 1024 * 1024;

pub(crate) fn bind(id: &str, provider: &str) {
    let key = super::webview_owner::key(id);
    let id = key.as_str();
    let mut states = STATES.lock().unwrap();
    let snapshot = states.entry(id.into()).or_default();
    snapshot.name();
    if snapshot.provider != provider {
        *snapshot = Snapshot {
            provider: provider.into(),
            document: DOCUMENTS.fetch_add(1, Ordering::Relaxed),
            ..Snapshot::default()
        };
        super::webview_inbound::wake(); // a notice of the old document is dropped
    }
}

pub(crate) fn bind_project(id: &str, provider: &str, project: Value) {
    let key = super::webview_owner::key(id);
    let id = key.as_str();
    let mut states = STATES.lock().unwrap();
    let snapshot = states.entry(id.into()).or_default();
    snapshot.name();
    if snapshot.provider != provider || snapshot.project != project {
        *snapshot = Snapshot {
            provider: provider.into(),
            project,
            document: DOCUMENTS.fetch_add(1, Ordering::Relaxed),
            ..Snapshot::default()
        };
        super::webview_inbound::wake(); // a notice of the old document is dropped
    }
}

/// Только навигация главного документа меняет поколение; чтение ресурса — нет.
pub(crate) fn begin_document(id: &str) {
    let key = super::webview_owner::key(id);
    crate::web::forget_messages(id);
    super::webview_inbound::forget(&key);
    let id = key.as_str();
    let mut states = STATES.lock().unwrap();
    let snapshot = states.entry(id.into()).or_default();
    snapshot.document = DOCUMENTS.fetch_add(1, Ordering::Relaxed);
    snapshot.sequence = 0;
    snapshot.edges = Default::default();
}

pub(crate) fn bootstrap(id: &str) -> String {
    let key = super::webview_owner::key(id);
    let id = key.as_str();
    let (document, state) = {
        let states = STATES.lock().unwrap();
        let Some(snapshot) = states.get(id) else {
            return String::new();
        };
        (snapshot.document, snapshot.state.clone())
    };
    let state = state.as_ref().map_or("undefined".into(), |v| v.to_string());
    let state = state
        .replace('<', "\\u003c")
        .replace('\u{2028}', "\\u2028")
        .replace('\u{2029}', "\\u2029");
    format!(
        "<script>window.__kaminDocument={};window.__kaminInitialState={state};</script>",
        document
    )
}

pub(crate) fn for_provider(id: &str) -> Value {
    let key = super::webview_owner::key(id);
    let id = key.as_str();
    super::webview_html::restore_state(id);
    let states = STATES.lock().unwrap();
    states.get(id).map_or(Value::Null, |s| match &s.state {
        Some(state) => serde_json::json!({"key": id,"provider": s.provider, "project": s.project, "state": state.as_ref()}),
        None => serde_json::json!({"key": id,"provider": s.provider, "project": s.project, "state": null, "hasState": false}),
    })
}

pub(crate) fn forget(id: &str) {
    super::webview_inbound::forget(id);
    STATES.lock().unwrap().remove(id);
}

pub(crate) fn accepts_document(id: &str, document: u64) -> bool {
    STATES
        .lock()
        .unwrap()
        .get(&super::webview_owner::key(id))
        .is_some_and(|s| s.document == document)
}

pub(crate) fn document(id: &str) -> Option<u64> {
    STATES
        .lock()
        .unwrap()
        .get(&super::webview_owner::key(id))
        .map(|s| s.document)
}

pub(crate) fn receive(message: &Value) -> bool {
    let Some(id) = message.get("__view").and_then(Value::as_str) else {
        return false;
    };
    let key = super::webview_owner::key(id);
    receive_owned(&key, message)
}

/// Final handoff is authenticated by the old browser, even after workspace changes.
pub(crate) fn receive_owned(id: &str, message: &Value) -> bool {
    let Some(document) = message.get("document").and_then(Value::as_u64) else {
        return false;
    };
    let Some(sequence) = message.get("sequence").and_then(Value::as_u64) else {
        return false;
    };
    if message
        .get("state")
        .is_some_and(|state| state.to_string().len() > MAX_SNAPSHOT_BYTES)
    {
        crate::web::startup_log(format!(
            "[wv:state-rejected] view={} reason=snapshot-too-large limit={MAX_SNAPSHOT_BYTES}",
            serde_json::json!(id)
        ));
        return false;
    }
    let state = message.get("state").cloned().map(Arc::new);
    let mut states = STATES.lock().unwrap();
    let Some(snapshot) = states.get_mut(id) else {
        return false;
    };
    if document != snapshot.document || sequence <= snapshot.sequence {
        return false;
    }
    snapshot.sequence = sequence;
    snapshot.state = state;
    snapshot.dirty = true;
    snapshot.refused = false;
    drop(states);
    sync::wake();
    true
}

/// Serializer seeds the same snapshot used by every new renderer document.
pub(crate) fn seed(owner: &str, state: Option<Value>) {
    if let Some(snapshot) = STATES.lock().unwrap().get_mut(owner) {
        snapshot.state = state.map(Arc::new);
    }
}
