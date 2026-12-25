//! Admit a whole document batch durably before acknowledging the page.
use super::*;
use crate::host::{webview_journal, webview_owner, webview_state};

/// All of `frames` (consecutive sequences of one document) are journaled and
/// queued, or none is. Frames the page already got `ok` for are skipped.
pub(super) fn accept_frames(
    id: &str,
    document: u64,
    frames: &[(u64, &Value)],
    bytes: usize,
) -> &'static str {
    let owner = webview_owner::key(id);
    if !webview_owner::active(&owner) || !webview_state::accepts_document(&owner, document) {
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
    let written = webview_journal::append(&address.0, id, address.1, &lines);
    let mut queue = QUEUE.lock().unwrap();
    let entry = queue.entries.entry(address.clone()).or_default();
    entry.reserving = None;
    if !written {
        return "rejected";
    }
    entry.sequence = upto;
    entry.result = "ok";
    if !entry.loaded {
        if let Some(job) = lifecycle::loaded(id, &address.0, document) {
            entry.jobs.push_back(job);
            entry.loaded = true;
        }
    }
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
