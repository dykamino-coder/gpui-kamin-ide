//! Ограниченная очередь документа: смена владельца/навигация завершает старые сообщения отказом.
use serde_json::Value;
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};

const MAX_BYTES: usize = 16 * 1024 * 1024;
const VIEW_BYTES: usize = 4 * 1024 * 1024;
const MAX_COUNT: usize = 512;
struct Batch {
    owner: String,
    document: Option<u64>,
    json: String,
}
#[derive(Default)]
struct Pending {
    views: HashMap<String, Vec<Batch>>,
    bytes: usize,
}
static PENDING: LazyLock<Mutex<Pending>> = LazyLock::new(Default::default);

pub(crate) fn push(view_id: &str, json: String) -> bool {
    let owner = crate::host::webview_owner::key(view_id);
    let document = crate::host::webview_state::document(&owner);
    let mut pending = PENDING.lock().unwrap();
    let view = pending.views.get(view_id);
    let bytes = view.map_or(0, |b| b.iter().map(|b| b.json.len()).sum::<usize>());
    if json.len() > VIEW_BYTES
        || pending.bytes + json.len() > MAX_BYTES
        || bytes + json.len() > VIEW_BYTES
        || view.is_some_and(|b| b.len() >= MAX_COUNT)
    {
        drop(pending);
        reject(view_id, &json, "outbox-capacity");
        return false;
    }
    pending.bytes += json.len();
    pending
        .views
        .entry(view_id.into())
        .or_default()
        .push(Batch {
            owner,
            document,
            json,
        });
    super::diag_outbox::pushed(view_id);
    true
}

fn remove(id: &str) -> Vec<Batch> {
    let mut pending = PENDING.lock().unwrap();
    let batches = pending.views.remove(id).unwrap_or_default();
    pending.bytes -= batches.iter().map(|b| b.json.len()).sum::<usize>();
    batches
}

pub(crate) fn reject(id: &str, json: &str, reason: &str) {
    if let Ok(Value::Array(envelopes)) = serde_json::from_str(json) {
        for envelope in envelopes {
            crate::host::webview_page::reject(id, &envelope, reason);
        }
    }
}

pub(crate) fn forget(view_id: &str) {
    for batch in remove(view_id) {
        reject(view_id, &batch.json, "document-closed");
    }
}

pub(crate) fn take_all(view_id: &str) -> String {
    let owner = crate::host::webview_owner::key(view_id);
    let document = crate::host::webview_state::document(&owner);
    let mut accepted = Vec::new();
    for batch in remove(view_id) {
        if batch.owner == owner && batch.document == document {
            if let Ok(Value::Array(mut messages)) = serde_json::from_str(&batch.json) {
                accepted.append(&mut messages);
            }
        } else {
            reject(view_id, &batch.json, "document-replaced");
        }
    }
    super::diag_outbox::taken(view_id);
    serde_json::to_string(&accepted).unwrap()
}
