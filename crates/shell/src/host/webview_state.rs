//! JSON-снимок принадлежит логическому id. Новый документ получает снимок
//! до shim; старое поколение и запоздалая запись не могут его заменить.

use serde_json::Value;
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex, OnceLock, mpsc};

#[derive(Default)]
struct Snapshot {
    document: u64,
    sequence: u64,
    state: Option<Value>,
}
static STATES: LazyLock<Mutex<HashMap<String, Snapshot>>> = LazyLock::new(Default::default);
pub(crate) const MAX_SNAPSHOT_BYTES: usize = 1024 * 1024;

pub(crate) fn bootstrap(id: &str) -> String {
    let mut states = STATES.lock().unwrap();
    let snapshot = states.entry(id.into()).or_default();
    snapshot.document += 1;
    snapshot.sequence = 0;
    let state = snapshot
        .state
        .as_ref()
        .map_or("undefined".into(), Value::to_string);
    let state = state
        .replace('<', "\\u003c")
        .replace('\u{2028}', "\\u2028")
        .replace('\u{2029}', "\\u2029");
    format!(
        "<script>window.__kaminDocument={};window.__kaminInitialState={state};</script>",
        snapshot.document
    )
}

pub(crate) fn receive(message: &Value) {
    let Some(id) = message.get("__view").and_then(Value::as_str) else {
        return;
    };
    let Some(document) = message.get("document").and_then(Value::as_u64) else {
        return;
    };
    let Some(sequence) = message.get("sequence").and_then(Value::as_u64) else {
        return;
    };
    if message
        .get("state")
        .is_some_and(|state| state.to_string().len() > MAX_SNAPSHOT_BYTES)
    {
        crate::web::startup_log(format!(
            "[wv:state-rejected] view={} reason=snapshot-too-large limit={MAX_SNAPSHOT_BYTES}",
            serde_json::json!(id)
        ));
        return;
    }
    let mut states = STATES.lock().unwrap();
    let Some(snapshot) = states.get_mut(id) else {
        return;
    };
    if document != snapshot.document || sequence <= snapshot.sequence {
        return;
    }
    snapshot.sequence = sequence;
    snapshot.state = message.get("state").cloned();
    // Очередь создаётся один раз. Отправка в хост идёт в порядке принятых
    // снимков, вне CEF и вне блокировки STATES.
    static WRITER: OnceLock<mpsc::Sender<(String, Value)>> = OnceLock::new();
    let writer = WRITER.get_or_init(|| {
        let (tx, rx) = mpsc::channel::<(String, Value)>();
        std::thread::spawn(move || {
            while let Ok((id, state)) = rx.recv() {
                if let Some(client) = crate::host_link::client() {
                    client.send("kamin:webview:persistState", vec![Value::String(id), state]);
                }
            }
        });
        tx
    });
    let _ = writer.send((id.into(), snapshot.state.clone().unwrap_or(Value::Null)));
}
