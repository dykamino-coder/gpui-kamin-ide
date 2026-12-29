//! Page→host frames. `ok` means the frame is in the journal (on disk): the page
//! drops it and sends the next one at once. The shell then delivers the frames
//! of a document to the host in order, one RPC in flight per document carrying
//! every frame queued by then, and marks each answered frame in the journal.
//! Frames the host never answered are delivered again on a new host link, and
//! after a restart once the view's page is ready again (`replay`).
use serde_json::{Value, json};
use std::collections::{HashMap, VecDeque};
use std::sync::{LazyLock, Mutex};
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
    loaded: bool,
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
static WAKE: LazyLock<(smol::channel::Sender<()>, smol::channel::Receiver<()>)> =
    LazyLock::new(|| smol::channel::bounded(1));
static QUEUE: LazyLock<Mutex<Queue>> = LazyLock::new(Default::default);

#[path = "webview_inbound_admission.rs"]
mod admission;
#[path = "webview_inbound_lifecycle.rs"]
mod lifecycle;
#[path = "webview_inbound_submit.rs"]
mod submission;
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

pub(crate) fn wake() {
    start_worker();
    let _ = WAKE.0.try_send(());
}

fn start_worker() {
    // Tests advance the same worker explicitly around actual RPC barriers.
    #[cfg(not(test))]
    {
        static WORKER: std::sync::Once = std::sync::Once::new();
        WORKER.call_once(|| {
            std::thread::spawn(|| {
                loop {
                    if WAKE.1.recv_blocking().is_err() {
                        return;
                    }
                    while WAKE.1.try_recv().is_ok() {}
                    tick();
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
        crate::web::page_head::repeat(id);
        replay(&super::webview_owner::key(id));
        return "ok";
    }
    if let Some(event) = super::webview_acks::canvas(&value) {
        return super::webview_acks::tell(event);
    }
    if value["__kaminTransportFailed"] == true {
        return lifecycle::notice(&value);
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
    submission::accept_frames(id, document, &frames, body.len())
}
