//! POST подтверждается результатом RPC, а не местом в очереди. Один работник опрашивает все RPC.
use serde_json::{Value, json};
use std::collections::{HashMap, VecDeque};
#[cfg(not(test))]
use std::sync::Condvar;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

pub(crate) const MAX_BODY: usize = 32 * 1024 * 1024;
const MAX_PENDING: usize = 64 * 1024 * 1024;
type Address = (String, u64);
struct Job {
    id: String,
    value: Value,
    started: Instant,
    request: Option<kamin_ws::PendingRequest>,
    link: Option<u64>,
    notice: bool,
}
struct Entry {
    sequence: u64,
    result: &'static str,
    bytes: usize,
    notice: bool,
    job: Option<Job>,
}
#[derive(Default)]
struct Queue {
    entries: HashMap<Address, Entry>,
    waiting: VecDeque<(Address, Instant, usize)>,
}
#[cfg(not(test))]
static WAKE: Condvar = Condvar::new();
static QUEUE: LazyLock<Mutex<Queue>> = LazyLock::new(Default::default);

#[path = "webview_inbound_admission.rs"]
mod admission;
#[path = "webview_inbound_worker.rs"]
mod worker;
pub(super) use worker::tick;
#[cfg(test)]
#[path = "webview_inbound_tests.rs"]
mod tests;

pub(crate) fn forget(owner: &str) {
    let mut queue = QUEUE.lock().unwrap();
    queue.entries.retain(|(key, _), _| key != owner);
    queue.waiting.retain(|((key, _), _, _)| key != owner);
}

fn start_worker() {
    // Tests advance the same worker explicitly around actual RPC barriers.
    #[cfg(not(test))]
    {
        static WORKER: std::sync::Once = std::sync::Once::new();
        WORKER.call_once(|| {
            std::thread::spawn(|| {
                loop {
                    tick();
                    let mut queue = QUEUE.lock().unwrap();
                    while !queue.entries.values().any(|entry| entry.job.is_some()) {
                        queue = WAKE.wait(queue).unwrap();
                    }
                    drop(WAKE.wait_timeout(queue, Duration::from_millis(10)).unwrap());
                }
            });
        });
    }
}

/// `pending` is not an ACK. Repeating the serial polls one RPC, without redispatch.
pub(crate) fn submit(body: String) -> &'static str {
    if body.len() > MAX_BODY {
        return "rejected";
    }
    let Ok(value) = serde_json::from_str::<Value>(&body) else {
        return "rejected";
    };
    if value["__kaminState"] == true {
        return if super::webview_state::receive(&value) {
            "ok"
        } else {
            "cancelled"
        };
    }
    if value["__kaminReady"] == true {
        let (Some(id), Some(document), Some(incarnation)) = (
            value["__view"].as_str(),
            value["document"].as_u64(),
            value["incarnation"].as_u64(),
        ) else {
            return "rejected";
        };
        return if crate::web::document_ready(id, incarnation, document) {
            "ok"
        } else {
            "cancelled"
        };
    }
    let status = value["__kaminStatus"] == true;
    let notice = value["__kaminTransportFailed"] == true;
    if value["__kaminWebview"] != true && !notice && !status {
        return "rejected";
    }
    let (Some(id), Some(document), Some(sequence)) = (
        value["__view"].as_str(),
        value["document"].as_u64(),
        value["transportSequence"].as_u64(),
    ) else {
        return "rejected";
    };
    let owner = super::webview_owner::key(id);
    if !super::webview_owner::active(&owner)
        || !super::webview_state::accepts_document(&owner, document)
    {
        return "cancelled";
    }
    let address = (owner, document);
    let mut queue = QUEUE.lock().unwrap();
    if status {
        return queue
            .entries
            .get(&address)
            .filter(|e| e.sequence == sequence)
            .map_or("rejected", |e| e.result);
    }
    // Retired revisions cannot consume admission capacity for their successor.
    queue
        .entries
        .retain(|(owner, revision), _| owner != &address.0 || *revision == document);
    if let Some(entry) = queue.entries.get(&address) {
        if !notice {
            if sequence == entry.sequence {
                return entry.result;
            }
            if sequence < entry.sequence {
                return "ok";
            }
            // A predecessor that expired is final: its request already went out on
            // the ordered link (or died with it), so admitting the successor cannot
            // overtake it. Only "ok"/"expired" let the FIFO continue.
            if sequence != entry.sequence + 1 || !matches!(entry.result, "ok" | "expired") {
                return "rejected";
            }
        } else if entry.notice {
            return "ok";
        }
    } else if sequence != 1 && !notice {
        return "rejected";
    }
    if !admission::accept(&mut queue, &address, body.len(), notice) {
        return "busy";
    }
    let value = if notice {
        json!({"msg":{"__kaminTransportFailed":true,
        "document":value["targetDocument"].as_str(),
        "sequence":sequence, "reason":value["reason"].as_str().unwrap_or("delivery failed").chars().take(128).collect::<String>()}})
    } else {
        value.clone()
    };
    queue.entries.insert(
        address,
        Entry {
            sequence,
            result: "pending",
            bytes: if notice { 0 } else { body.len() },
            notice,
            job: Some(Job {
                id: id.into(),
                value,
                started: Instant::now(),
                request: None,
                link: None,
                notice,
            }),
        },
    );
    drop(queue);
    start_worker();
    #[cfg(not(test))]
    WAKE.notify_one();
    if notice { "ok" } else { "pending" }
}
