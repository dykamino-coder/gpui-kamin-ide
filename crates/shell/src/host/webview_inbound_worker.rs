//! Deliver journaled frames to the host: per document in order, one RPC in
//! flight each, without one document waiting for another's answer. The RPC
//! carries every frame the document queued by then, so a page's burst (its
//! start: invokes, their diagnostics, sends) costs one round trip, not one per
//! frame, and a user's frame never waits behind more than the request already
//! on its way.
use super::{Address, Entry, Job, QUEUE, REPLAY};
use serde_json::{Value, json};
use std::sync::Mutex;

/// Frames and bytes one request carries at most (always at least one frame).
const BATCH_FRAMES: usize = 256;
const BATCH_BYTES: usize = 8 * 1024 * 1024;
/// A frame answered this late is journaled (`[wv:inbound-slow]`).
const SLOW_MS: u128 = 100;
/// A host link that answered the batch method as unknown (an older host): its
/// frames go one per request.
static UNBATCHED_LINK: Mutex<Option<u64>> = Mutex::new(None);

pub(super) struct Flight {
    request: kamin_ws::PendingRequest,
    link: u64,
    /// How many head jobs it carries.
    count: usize,
    batch: bool,
}

pub(crate) fn tick() {
    // A document whose frames were answered sends its next ones in the same tick.
    while step() {}
}

/// Progress each document; true when any frame was answered.
fn step() -> bool {
    let link = crate::host_link::current_link();
    let addresses: Vec<Address> = QUEUE
        .lock()
        .unwrap()
        .entries
        .iter()
        .filter(|(_, entry)| !entry.jobs.is_empty())
        .map(|(address, _)| address.clone())
        .collect();
    let mut answered = false;
    for address in addresses {
        let finished = progress(&address, link.as_ref());
        answered |= !finished.is_empty();
        for (job, result) in finished {
            complete(&address, job, result);
        }
    }
    answered
}

/// The jobs the host answered (each with its answer); empty while it waits.
fn progress(
    address: &Address,
    link: Option<&(u64, std::sync::Arc<kamin_ws::WsClient>)>,
) -> Vec<(Job, &'static str)> {
    // A notice belongs to its document; a journaled frame is the user's and
    // goes to the owner whatever became of the page that sent it.
    let notice_first = QUEUE
        .lock()
        .unwrap()
        .entries
        .get(address)
        .is_some_and(|entry| entry.jobs.front().is_some_and(|job| job.notice));
    let cancel = notice_first
        && (!crate::host::webview_owner::active(&address.0)
            || !crate::host::webview_state::accepts_document(&address.0, address.1));
    let mut queue = QUEUE.lock().unwrap();
    let Some(entry) = queue.entries.get_mut(address) else {
        return Vec::new(); // the owner was forgotten: the journal keeps the frames
    };
    if cancel && entry.jobs.front().is_some_and(|job| job.notice) {
        entry.flight = None;
        return entry
            .jobs
            .pop_front()
            .map(|job| (job, "cancelled"))
            .into_iter()
            .collect();
    }
    // A connection replacement drops the request held by the dead host: the
    // frames go again on the new link (the host and the extension deduplicate
    // a repeat by the frame's own ids).
    let generation = link.map(|(generation, _)| *generation);
    if entry
        .flight
        .as_ref()
        .is_some_and(|flight| Some(flight.link) != generation)
    {
        entry.flight = None;
    }
    if let Some(flight) = &entry.flight {
        let Some(result) = flight.request.poll() else {
            return Vec::new();
        };
        let flight = entry.flight.take().unwrap();
        let done = answered(address, entry, flight, result);
        if !done.is_empty() || entry.jobs.is_empty() {
            return done;
        }
        // Nothing settled (an older host refused the batch method): the same
        // frames go again at once, unless this link already left them unanswered.
    }
    let Some((generation, client)) = link else {
        return Vec::new();
    };
    // Sent once per link.
    if entry.sent_on != Some(*generation) {
        send(address, entry, *generation, client);
    }
    Vec::new()
}

/// Sends the head of the document's queue in one request.
fn send(address: &Address, entry: &mut Entry, generation: u64, client: &kamin_ws::WsClient) {
    let single = entry.jobs.front().is_some_and(|job| job.notice)
        || *UNBATCHED_LINK.lock().unwrap() == Some(generation);
    let id = entry
        .jobs
        .front()
        .map(|job| job.id.clone())
        .unwrap_or_default();
    let mut count = 0;
    let mut bytes = 0;
    // The leading frames of one view; a notice always goes alone.
    for job in &entry.jobs {
        let full = count == BATCH_FRAMES || bytes + job.bytes > BATCH_BYTES;
        if count > 0 && (single || job.notice || job.id != id || full) {
            break;
        }
        bytes += job.bytes;
        count += 1;
    }
    let msgs: Vec<Value> = entry
        .jobs
        .iter()
        .take(count)
        .map(|job| {
            let msg = job.value.get("msg").cloned().unwrap_or(Value::Null);
            crate::host::webview_documents::inbound_activity(&address.0, &job.id, &msg);
            msg
        })
        .collect();
    let (method, msg) = if single {
        (
            "kamin:webview:inbound",
            msgs.into_iter().next().unwrap_or(Value::Null),
        )
    } else {
        ("kamin:webview:inboundBatch", Value::Array(msgs))
    };
    entry.flight = Some(Flight {
        request: client.request_pending(method, vec![json!(id), msg, json!(address.0)]),
        link: generation,
        count,
        batch: !single,
    });
}

/// The host's answer to a flight: the jobs it settled leave the queue.
fn answered(
    address: &Address,
    entry: &mut Entry,
    flight: Flight,
    result: kamin_ws::RequestResult,
) -> Vec<(Job, &'static str)> {
    let answers: Vec<&'static str> = match &result {
        Ok(Value::Array(items)) if flight.batch => items
            .iter()
            .take(flight.count)
            .map(|answer| if answer == true { "ok" } else { "rejected" })
            .collect(),
        Ok(value) if !flight.batch && value == true => vec!["ok"],
        // A refused notice waits for the next host; it is never repeated on one link.
        Ok(_) if !flight.batch && !entry.jobs.front().is_some_and(|job| job.notice) => {
            vec!["rejected"]
        }
        Ok(_) => Vec::new(),
        Err(error) if flight.batch && error.to_string().contains("unknown method") => {
            // An older host: the same frames go again, one per request.
            *UNBATCHED_LINK.lock().unwrap() = Some(flight.link);
            return Vec::new();
        }
        Err(_) => Vec::new(),
    };
    if answers.len() < flight.count {
        // No answer (the link went down, e.g. while KaminIDE closes): the host
        // may never have seen these frames. They stay in the journal and go
        // again on the next link, or after a restart.
        let detail = result
            .as_ref()
            .err()
            .map(ToString::to_string)
            .unwrap_or_default();
        crate::web::startup_log(format!(
            "[wv:reverse-unanswered] view={:?} document={} frames={}: {detail}",
            entry
                .jobs
                .front()
                .map(|job| job.id.as_str())
                .unwrap_or_default(),
            address.1,
            flight.count - answers.len()
        ));
        entry.sent_on = Some(flight.link);
    }
    // A frame the host answered late is named in the journal (page requests
    // wait for this): how long the oldest waited, and in how large a request.
    let waited = entry
        .jobs
        .front()
        .map_or(0, |job| job.queued.elapsed().as_millis());
    if !answers.is_empty() && waited >= SLOW_MS {
        crate::web::startup_log(format!(
            "[wv:inbound-slow] view={:?} document={} frames={} waited_ms={waited}",
            entry
                .jobs
                .front()
                .map(|job| job.id.as_str())
                .unwrap_or_default(),
            address.1,
            answers.len()
        ));
    }
    answers
        .into_iter()
        .filter_map(|answer| entry.jobs.pop_front().map(|job| (job, answer)))
        .collect()
}

/// An answered frame leaves the journal; a refused one ends its document.
fn complete(address: &Address, job: Job, result: &'static str) {
    if job.notice {
        return;
    }
    if address.1 != REPLAY {
        crate::host::webview_journal::done(&address.0, address.1, job.sequence);
    }
    if result != "ok" {
        crate::web::startup_log(format!(
            "[wv:reverse-{result}] view={:?} document={} sequence={}",
            job.id, address.1, job.sequence
        ));
        // The page already moved on; a refusal ends its document visibly.
        if address.1 != REPLAY {
            crate::web::reverse_complete(&job.id, &address.0, address.1, job.sequence, result);
        }
    }
}
