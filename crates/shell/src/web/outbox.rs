//! Ограниченная очередь документа: смена владельца/навигация завершает старые сообщения отказом.
use serde_json::Value;
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};

const MAX_BYTES: usize = 16 * 1024 * 1024;
const VIEW_BYTES: usize = 4 * 1024 * 1024;
const MAX_COUNT: usize = 512;
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Address {
    pub owner: String,
    pub document: u64,
    pub incarnation: u64,
}
struct Batch {
    address: Address,
    json: String,
}
#[derive(Default)]
struct Pending {
    views: HashMap<String, Vec<Batch>>,
    bytes: usize,
}
// A drained HTTP response can still be lost. Keep just the latest address
// change until its renderer confirms it, never replay ordinary messages.
static RESUMES: LazyLock<Mutex<HashMap<String, (Address, Value)>>> =
    LazyLock::new(Default::default);

pub(crate) fn confirm_resume(id: &str, owner: &str, epoch: u64, document: &str) {
    let mut waiting = RESUMES.lock().unwrap();
    if waiting.get(id).is_some_and(|(at, marker)| {
        at.owner == owner && at.document == epoch && marker["document"] == document
    }) {
        waiting.remove(id);
    }
}

pub(super) fn unconfirmed() -> Vec<String> {
    RESUMES.lock().unwrap().keys().cloned().collect()
}

static PENDING: LazyLock<Mutex<Pending>> = LazyLock::new(Default::default);

impl Pending {
    fn insert(&mut self, view_id: &str, address: Address, json: String) -> Result<(), String> {
        let view = self.views.get(view_id);
        let bytes = view.map_or(0, |b| b.iter().map(|b| b.json.len()).sum::<usize>());
        if json.len() > VIEW_BYTES
            || self.bytes + json.len() > MAX_BYTES
            || bytes + json.len() > VIEW_BYTES
            || view.is_some_and(|b| b.len() >= MAX_COUNT)
        {
            return Err(json);
        }
        self.bytes += json.len();
        self.views
            .entry(view_id.into())
            .or_default()
            .push(Batch { address, json });
        Ok(())
    }
    fn remove(&mut self, id: &str) -> Vec<Batch> {
        let batches = self.views.remove(id).unwrap_or_default();
        self.bytes -= batches.iter().map(|b| b.json.len()).sum::<usize>();
        batches
    }
    fn drain_current(&mut self, id: &str, address: &Address) -> (Vec<Batch>, Vec<Batch>) {
        self.remove(id)
            .into_iter()
            .partition(|batch| &batch.address == address)
    }
}

pub(super) fn push(view_id: &str, address: Address, json: String) -> bool {
    let result = PENDING.lock().unwrap().insert(view_id, address, json);
    if let Err(json) = result {
        reject(view_id, &json, "outbox-capacity");
        return false;
    }
    super::diag_outbox::pushed(view_id);
    true
}

fn remove(id: &str) -> Vec<Batch> {
    PENDING.lock().unwrap().remove(id)
}

pub(crate) fn reject(id: &str, json: &str, reason: &str) {
    if let Ok(Value::Array(envelopes)) = serde_json::from_str(json) {
        for envelope in envelopes {
            crate::host::webview_page::reject(id, &envelope, reason);
        }
    }
}

pub(crate) fn forget(view_id: &str) {
    RESUMES.lock().unwrap().remove(view_id);
    for batch in remove(view_id) {
        reject(view_id, &batch.json, "document-closed");
    }
}

pub(super) fn waits(view_id: &str) -> bool {
    PENDING.lock().unwrap().views.contains_key(view_id)
        || RESUMES.lock().unwrap().contains_key(view_id)
}

pub(super) fn take_all(view_id: &str, address: &Address) -> String {
    let mut accepted = Vec::new();
    let (current, stale) = PENDING.lock().unwrap().drain_current(view_id, address);
    for batch in current {
        if let Ok(Value::Array(mut messages)) = serde_json::from_str(&batch.json) {
            accepted.append(&mut messages);
        }
    }
    for batch in stale {
        reject(view_id, &batch.json, "document-replaced");
    }
    {
        let mut waiting = RESUMES.lock().unwrap();
        if let Some(marker) = accepted.iter().rev().find(|m| m["resumeChat"] == true) {
            waiting.insert(view_id.into(), (address.clone(), marker.clone()));
        } else if let Some((at, marker)) = waiting.get(view_id) {
            if at == address {
                accepted.insert(0, marker.clone());
            } else {
                waiting.remove(view_id);
            }
        }
        if waiting.contains_key(view_id) {
            super::pull::watch_resume();
        }
    }
    super::diag_outbox::taken(view_id);
    serde_json::to_string(&accepted).unwrap()
}

#[cfg(test)]
#[path = "outbox_tests.rs"]
mod tests;
