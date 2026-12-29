//! Admit a whole document batch before acknowledging the page.
use super::*;
use crate::host::{webview_journal, webview_owner, webview_state};

/// All of `frames` (consecutive sequences of one document) are queued and
/// journaled, or none is. Frames the page already got `ok` for are skipped.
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
    let frames: Vec<(u64, Arc<Value>)> = frames
        .iter()
        .map(|(sequence, item)| (*sequence, Arc::new(item["msg"].clone())))
        .collect();
    let mut queue = QUEUE.lock().unwrap();
    // A finished retired revision holds nothing; one with unsent frames keeps them.
    queue.entries.retain(|(owner, revision), entry| {
        owner != &address.0 || *revision == document || !entry.jobs.is_empty()
    });
    let last = queue
        .entries
        .get(&address)
        .map_or(0, |entry| entry.sequence);
    let fresh: Vec<_> = frames
        .into_iter()
        .filter(|(sequence, _)| *sequence > last)
        .collect();
    if fresh.is_empty() {
        // Every frame is a repeat: its earlier answer stands.
        return queue
            .entries
            .get(&address)
            .map_or("rejected", |entry| entry.result);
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
    // The request's size, shared by its new frames, is what they hold of the budget.
    let share = bytes / fresh.len();
    let entry = queue.entries.entry(address.clone()).or_default();
    entry.sequence = last + fresh.len() as u64;
    entry.result = "ok";
    if !entry.loaded
        && let Some(job) = lifecycle::loaded(id, &address.0, document)
    {
        entry.jobs.push_back(job);
        entry.loaded = true;
    }
    entry.jobs.extend(fresh.iter().map(|(sequence, msg)| Job {
        sequence: *sequence,
        id: id.into(),
        bytes: share,
        msg: msg.clone(),
        notice: false,
        unsaved: false,
        queued: Instant::now(),
    }));
    // The host first: the disk is only for a program that dies before the
    // answer. The queue is held, so no answer comes before its frame is known.
    wake();
    webview_journal::append(&address, id, fresh);
    "ok"
}
