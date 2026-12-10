//! Page→host frames. `ok` means the frame is in the journal (on disk): the page
//! drops it and sends the next one at once. The shell then delivers the frames
//! of a document to the host in order, one RPC in flight per document carrying
//! every frame queued by then, and marks each answered frame in the journal.
//! Frames the host never answered are delivered again on a new host link, and
//! after a restart once the view's page is ready again (`replay`).
use serde_json::{Value, json};
use std::collections::{HashMap, VecDeque};
#[cfg(not(test))]
use std::sync::Condvar;
use std::sync::{LazyLock, Mutex};
#[cfg(not(test))]
use std::time::Duration;
use std::time::Instant;

pub(crate) const MAX_BODY: usize = 32 * 1024 * 1024;
const MAX_PENDING: usize = 64 * 1024 * 1024;
type Address = (String, u64);
/// Frames of an earlier run live under this document number.
const REPLAY: u64 = u64::MAX;
struct Job {
    sequence: u64,
    id: String,
    value: Value,
    bytes: usize,
    notice: bool,
    /// When it was queued: the journal names a frame the host took long to answer.
    queued: Instant,
}
#[derive(Default)]
struct Entry {
    /// Last sequence the page was answered for, and that answer.
    sequence: u64,
    result: &'static str,
    notice: bool,
    /// A frame being written to the journal (its sequence).
    reserving: Option<u64>,
    jobs: VecDeque<Job>,
    /// The head jobs on their way to the host in one request.
    flight: Option<worker::Flight>,
    /// The link the head was sent on and left unanswered: it goes again only
    /// on the next link.
    sent_on: Option<u64>,
}
impl Entry {
    fn bytes(&self) -> usize {
        self.jobs.iter().map(|job| job.bytes).sum()
    }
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

/// The owner is gone: its unsent frames stay in the journal for the next run.
pub(crate) fn forget(owner: &str) {
    let mut queue = QUEUE.lock().unwrap();
    queue.entries.retain(|(key, _), _| key != owner);
    queue.waiting.retain(|((key, _), _, _)| key != owner);
}

fn wake() {
    start_worker();
    #[cfg(not(test))]
    WAKE.notify_one();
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
                    while !queue.entries.values().any(|entry| !entry.jobs.is_empty()) {
                        queue = WAKE.wait(queue).unwrap();
                    }
                    drop(WAKE.wait_timeout(queue, Duration::from_millis(10)).unwrap());
                }
            });
        });
    }
}

/// A page of `owner` is ready: frames an earlier run never delivered to this
/// owner go to the host now, once, marked `__kaminReplayed`.
fn replay(owner: &str) {
    let mine = super::webview_journal::take_replay(owner);
    if mine.is_empty() {
        return;
    }
    let mut queue = QUEUE.lock().unwrap();
    let entry = queue.entries.entry((owner.into(), REPLAY)).or_default();
    for frame in mine {
        crate::web::startup_log(replay_line(&frame.id, &frame.msg));
        let mut msg = frame.msg;
        if let Some(object) = msg.as_object_mut() {
            object.insert("__kaminReplayed".into(), json!(true));
        }
        entry.sequence += 1;
        entry.jobs.push_back(Job {
            sequence: entry.sequence,
            id: frame.id,
            value: json!({ "msg": msg }),
            bytes: 0,
            notice: false,
            queued: Instant::now(),
        });
    }
    drop(queue);
    wake();
}

/// The diagnostics line naming one replayed frame: its view, kind, channel and
/// request id — never its arguments (message text, drafts, paths).
fn replay_line(view: &str, msg: &Value) -> String {
    fn token(value: &Value) -> String {
        let raw = match value {
            Value::String(text) => text.clone(),
            Value::Number(number) => number.to_string(),
            _ => return "-".into(),
        };
        raw.chars()
            .filter(|c| c.is_ascii_alphanumeric() || matches!(c, ':' | '_' | '.' | '-'))
            .take(64)
            .collect()
    }
    format!(
        "[wv:replay] view={view:?} kind={} channel={} id={}",
        token(&msg["kind"]),
        token(&msg["channel"]),
        token(&msg["id"]),
    )
}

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
    if value["__kaminAcks"].is_array() {
        return super::webview_acks::forward(&value);
    }
    if value["__kaminReady"] == true {
        let (Some(id), Some(document), Some(incarnation)) = (
            value["__view"].as_str(),
            value["document"].as_u64(),
            value["incarnation"].as_u64(),
        ) else {
            return "rejected";
        };
        if !crate::web::document_ready(id, incarnation, document) {
            return "cancelled";
        }
        replay(&super::webview_owner::key(id));
        return "ok";
    }
    if value["__kaminTransportFailed"] == true {
        return notice(&value);
    }
    let (Some(id), Some(document)) = (value["__view"].as_str(), value["document"].as_u64()) else {
        return "rejected";
    };
    // One request carries every frame the page queued while the previous one
    // was being written, so a burst of keys costs one write, not one per key.
    let items = match value["__kaminFrames"].as_array() {
        Some(items) if !items.is_empty() => items.as_slice(),
        Some(_) => return "rejected",
        None => std::slice::from_ref(&value),
    };
    let mut frames = Vec::with_capacity(items.len());
    for item in items {
        let (true, Some(sequence), Some(item_id), Some(item_document)) = (
            item["__kaminWebview"] == true,
            item["transportSequence"].as_u64(),
            item["__view"].as_str(),
            item["document"].as_u64(),
        ) else {
            return "rejected";
        };
        if item_id != id || item_document != document {
            return "rejected";
        }
        frames.push((sequence, item));
    }
    accept_frames(id, document, &frames, body.len())
}

/// All of `frames` (consecutive sequences of one document) are journaled and
/// queued, or none is. Frames the page already got `ok` for are skipped.
fn accept_frames(id: &str, document: u64, frames: &[(u64, &Value)], bytes: usize) -> &'static str {
    let owner = super::webview_owner::key(id);
    if !super::webview_owner::active(&owner)
        || !super::webview_state::accepts_document(&owner, document)
    {
        return "cancelled";
    }
    let address = (owner, document);
    let mut queue = QUEUE.lock().unwrap();
    // A finished retired revision holds nothing; one with unsent frames keeps them.
    queue.entries.retain(|(owner, revision), entry| {
        owner != &address.0 || *revision == document || !entry.jobs.is_empty()
    });
    let (last, reserving) = queue
        .entries
        .get(&address)
        .map_or((0, None), |entry| (entry.sequence, entry.reserving));
    let fresh: Vec<_> = frames
        .iter()
        .filter(|(sequence, _)| *sequence > last)
        .collect();
    let Some(&&(first, _)) = fresh.first() else {
        // Every frame is a repeat: its earlier answer stands.
        return queue
            .entries
            .get(&address)
            .map_or("rejected", |entry| entry.result);
    };
    if reserving.is_some_and(|r| first <= r) {
        return "busy";
    }
    if fresh
        .iter()
        .enumerate()
        .any(|(n, (sequence, _))| *sequence != last + 1 + n as u64)
    {
        return "rejected";
    }
    if !admission::accept(&mut queue, &address, bytes, false) {
        return "busy";
    }
    let upto = last + fresh.len() as u64;
    // The request's size, shared by its new frames, is what they hold of the budget.
    let share = bytes / fresh.len();
    queue.entries.entry(address.clone()).or_default().reserving = Some(upto);
    drop(queue);
    // Durable before the page is answered; concurrent requests share one flush.
    let lines: Vec<(u64, &Value)> = fresh
        .iter()
        .map(|(sequence, item)| (*sequence, &item["msg"]))
        .collect();
    let written = super::webview_journal::append(&address.0, id, address.1, &lines);
    let mut queue = QUEUE.lock().unwrap();
    let entry = queue.entries.entry(address).or_default();
    entry.reserving = None;
    if !written {
        return "rejected";
    }
    entry.sequence = upto;
    entry.result = "ok";
    for (sequence, item) in fresh {
        let value = json!({ "msg": item["msg"] });
        entry.jobs.push_back(Job {
            sequence: *sequence,
            id: id.into(),
            bytes: share,
            value,
            notice: false,
            queued: Instant::now(),
        });
    }
    drop(queue);
    wake();
    "ok"
}

/// The page's transport failed: the host hears it out of band, once.
fn notice(value: &Value) -> &'static str {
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
    if queue
        .entries
        .get(&address)
        .is_some_and(|entry| entry.notice)
    {
        return "ok";
    }
    if !admission::accept(&mut queue, &address, 0, true) {
        return "busy";
    }
    let msg = json!({"msg":{"__kaminTransportFailed":true,
        "document":value["targetDocument"].as_str(),
        "sequence":sequence, "reason":value["reason"].as_str().unwrap_or("delivery failed").chars().take(128).collect::<String>()}});
    let entry = queue.entries.entry(address).or_default();
    entry.notice = true;
    entry.jobs.push_back(Job {
        sequence,
        id: id.into(),
        value: msg,
        bytes: 0,
        notice: true,
        queued: Instant::now(),
    });
    drop(queue);
    wake();
    "ok"
}
