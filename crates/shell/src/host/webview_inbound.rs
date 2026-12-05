//! POST подтверждается результатом RPC, а не местом в очереди. Один работник опрашивает все RPC.
use serde_json::{Value, json};
use std::collections::{HashMap, VecDeque};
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
    waiting: VecDeque<(Address, Instant)>,
}
static QUEUE: LazyLock<Mutex<Queue>> = LazyLock::new(Default::default);

pub(crate) fn forget(owner: &str) {
    let mut queue = QUEUE.lock().unwrap();
    queue.entries.retain(|(key, _), _| key != owner);
    queue.waiting.retain(|((key, _), _)| key != owner);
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
                    std::thread::sleep(Duration::from_millis(20));
                }
            });
        });
    }
}

fn progress(address: &Address, job: &mut Job) -> Option<&'static str> {
    if !super::webview_owner::active(&address.0)
        || !super::webview_state::accepts_document(&address.0, address.1)
    {
        return Some("cancelled");
    }
    // A terminal notice is retained (one per document) until a host connection accepts it.
    if !job.notice && job.started.elapsed() >= Duration::from_secs(25) {
        return Some("rejected");
    }
    if let Some(request) = &job.request {
        if let Some(result) = request.poll() {
            job.request = None;
            if result.is_ok_and(|value| value == true) {
                return Some("ok");
            }
            if !job.notice {
                return Some("rejected");
            }
        }
        return None;
    }
    if let Some((generation, client)) = crate::host_link::current_link() {
        // A failed notice is retried on reconnect, never in a hot loop on one connection.
        if job.link == Some(generation) {
            return None;
        }
        job.link = Some(generation);
        let msg = job.value.get("msg").cloned().unwrap_or(Value::Null);
        crate::ui::chat_webview::inbound_activity(&address.0, &job.id, &msg);
        job.request = Some(client.request_pending(
            "kamin:webview:inbound",
            vec![json!(job.id), msg, json!(address.0)],
        ));
    }
    None
}

pub(super) fn tick() {
    let jobs: Vec<_> = QUEUE
        .lock()
        .unwrap()
        .entries
        .iter_mut()
        .filter_map(|(key, entry)| {
            entry
                .job
                .take()
                .map(|job| (key.clone(), entry.sequence, job))
        })
        .collect();
    for (address, sequence, mut job) in jobs {
        let result = progress(&address, &mut job);
        let mut queue = QUEUE.lock().unwrap();
        if let Some(entry) = queue.entries.get_mut(&address)
            && entry.sequence == sequence
            && entry.notice == job.notice
            && entry.result == "pending"
        {
            if let Some(result) = result {
                entry.result = result;
                entry.bytes = 0;
                if result != "ok" {
                    crate::web::startup_log(format!(
                        "[wv:reverse-{result}] view={:?} document={} sequence={sequence}",
                        job.id, address.1
                    ));
                }
            } else {
                entry.job = Some(job);
            }
        }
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
    let notice = value["__kaminTransportFailed"] == true;
    if value["__kaminWebview"] != true && !notice {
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
    if let Some(entry) = queue.entries.get(&address) {
        if !notice {
            if sequence == entry.sequence {
                return entry.result;
            }
            if sequence < entry.sequence {
                return "ok";
            }
            if sequence != entry.sequence + 1 || entry.result != "ok" {
                return "rejected";
            }
        } else if entry.notice {
            return "ok";
        }
    } else if sequence != 1 && !notice {
        return "rejected";
    }
    // Tickets prevent a continuously publishing owner from stealing every freed slot.
    queue
        .waiting
        .retain(|(_, at)| at.elapsed() < Duration::from_secs(30));
    if !notice {
        if !queue.waiting.iter().any(|(key, _)| key == &address) {
            if queue.waiting.len() >= 512 {
                return "busy";
            }
            queue.waiting.push_back((address.clone(), Instant::now()));
        }
        let bytes: usize = queue.entries.values().map(|entry| entry.bytes).sum();
        let own: usize = queue
            .entries
            .iter()
            .filter(|(key, _)| key.0 == address.0)
            .map(|(_, entry)| entry.bytes)
            .sum();
        if queue
            .waiting
            .front()
            .is_some_and(|(key, _)| key != &address)
            || bytes + body.len() > MAX_PENDING
            || own + body.len() > MAX_BODY
            || (!queue.entries.contains_key(&address)
                && queue.entries.values().filter(|entry| !entry.notice).count() >= 512)
        {
            return "busy";
        }
    }
    queue.waiting.retain(|(key, _)| key != &address);
    // Normal controls and payload have the same bounded owner lifetime.
    queue
        .entries
        .retain(|(key, revision), _| key != &address.0 || *revision == document);
    // A notice reserves a small, separate control slot. Never retain its original body.
    if notice
        && !queue.entries.contains_key(&address)
        && queue.entries.values().filter(|entry| entry.notice).count() >= 512
    {
        return "busy";
    }
    let value = if notice {
        json!({"msg":{"__kaminTransportFailed":true,
        "document":value["targetDocument"].as_str().filter(|s| s.len() <= 128),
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
    if notice { "ok" } else { "pending" }
}

pub(crate) fn accept(body: String) -> bool {
    submit(body) == "ok"
}
