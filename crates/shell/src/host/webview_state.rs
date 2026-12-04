//! JSON-снимок принадлежит логическому id. Новый документ получает снимок
//! до shim; старое поколение и запоздалая запись не могут его заменить.

use serde_json::Value;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex, OnceLock, mpsc};

#[derive(Default)]
struct Snapshot {
    provider: String,
    document: u64,
    sequence: u64,
    state: Option<Arc<Value>>,
    dirty: bool,
}
static STATES: LazyLock<Mutex<HashMap<String, Snapshot>>> = LazyLock::new(Default::default);
static DOCUMENTS: AtomicU64 = AtomicU64::new(1);
pub(crate) const MAX_SNAPSHOT_BYTES: usize = 1024 * 1024;

pub(crate) fn bind(id: &str, provider: &str) {
    let mut states = STATES.lock().unwrap();
    let snapshot = states.entry(id.into()).or_default();
    if snapshot.provider != provider {
        *snapshot = Snapshot {
            provider: provider.into(),
            document: DOCUMENTS.fetch_add(1, Ordering::Relaxed),
            ..Snapshot::default()
        };
    }
}

/// Только навигация главного документа меняет поколение; чтение ресурса — нет.
pub(crate) fn begin_document(id: &str) {
    let mut states = STATES.lock().unwrap();
    let snapshot = states.entry(id.into()).or_default();
    snapshot.document = DOCUMENTS.fetch_add(1, Ordering::Relaxed);
    snapshot.sequence = 0;
}

pub(crate) fn bootstrap(id: &str) -> String {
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
    let saved = STATES
        .lock()
        .unwrap()
        .get(id)
        .and_then(|s| s.state.as_ref().map(|v| (s.provider.clone(), v.clone())));
    saved.map_or(
        Value::Null,
        |(provider, state)| serde_json::json!({"provider": provider, "state": state.as_ref()}),
    )
}

pub(crate) fn forget(id: &str) {
    STATES.lock().unwrap().remove(id);
}

pub(crate) fn restore_panels(client: &kamin_ws::WsClient) {
    if let Err(error) = client.request("kamin:webview:restore", vec![]) {
        crate::web::startup_log(format!("[wv:restore-failed] {error}"));
    }
}

pub(crate) fn receive(message: &Value) -> bool {
    let Some(id) = message.get("__view").and_then(Value::as_str) else {
        return false;
    };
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
    let state = Arc::new(message.get("state").cloned().unwrap_or(Value::Null));
    let mut states = STATES.lock().unwrap();
    let Some(snapshot) = states.get_mut(id) else {
        return false;
    };
    if document != snapshot.document || sequence <= snapshot.sequence {
        return false;
    }
    snapshot.sequence = sequence;
    snapshot.state = Some(state);
    snapshot.dirty = true;
    drop(states);
    // Очередь создаётся один раз. Отправка в хост идёт в порядке принятых
    // снимков, вне CEF и вне блокировки STATES.
    static WRITER: OnceLock<mpsc::SyncSender<()>> = OnceLock::new();
    let writer = WRITER.get_or_init(|| {
        let (tx, rx) = mpsc::sync_channel(1);
        std::thread::spawn(move || {
            while rx.recv().is_ok() {
                let dirty: Vec<_> = {
                    let mut states = STATES.lock().unwrap();
                    states
                        .iter_mut()
                        .filter_map(|(id, s)| {
                            if !std::mem::take(&mut s.dirty) {
                                return None;
                            }
                            Some((id.clone(), s.provider.clone(), s.state.clone()))
                        })
                        .collect()
                };
                if let Some(client) = crate::host_link::client() {
                    for (id, provider, state) in dirty {
                        client.send(
                            "kamin:webview:persistState",
                            vec![
                                Value::String(id),
                                state.as_deref().cloned().unwrap_or(Value::Null),
                                Value::String(provider),
                            ],
                        );
                    }
                }
            }
        });
        tx
    });
    if let Err(mpsc::TrySendError::Disconnected(_)) = writer.try_send(()) {
        crate::web::startup_log("[wv:state-writer-stopped] snapshot retained for resolve".into());
    }
    true
}
