//! Ordered document lifecycle controls, separate from journaled business frames.
use super::{Address, Entry, Job, QUEUE, REPLAY, admission, wake};
use serde_json::{Value, json};
use std::collections::VecDeque;
use std::sync::Arc;
use std::time::Instant;

/// The child can die while the parent WS lives on. An unanswered flight
/// must then be allowed to move again even on the same link.
pub(in crate::host) fn resumed(owner: &str) {
    let Some(epoch) = super::super::webview_state::document(owner) else {
        return;
    };
    let mut queue = QUEUE.lock().unwrap();
    if let Some(entry) = queue.entries.get_mut(&(owner.into(), epoch)) {
        entry.sent_on = None;
        if let Some(flight) = entry.flight.as_mut() {
            flight.replaced = true;
        }
        if entry.jobs.front().is_some_and(|job| job.notice) {
            entry.flight = None;
            entry.jobs.pop_front();
        }
        entry.loaded = false;
    }
    drop(queue);
    wake();
}

/// An answered frame leaves the journal; a refused one ends its document.
pub(super) fn complete(address: &Address, job: Job, result: &'static str) {
    if job.notice {
        return;
    }
    if address.1 != REPLAY {
        crate::host::webview_journal::done(address, job.sequence);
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

/// Frames that neither the disk nor a host has: their page hears of it.
pub(super) fn refused(entry: &mut Entry) -> Vec<(Job, &'static str)> {
    let (lost, kept) = std::mem::take(&mut entry.jobs)
        .into_iter()
        .partition::<VecDeque<_>, _>(|job| job.unsaved);
    entry.jobs = kept;
    lost.into_iter().map(|job| (job, "rejected")).collect()
}

/// Announce a native load before its first accepted business frame.
pub(super) fn loaded(id: &str, owner: &str, epoch: u64) -> Option<Job> {
    let document = super::super::webview_page::document_of(owner)?;
    Some(Job {
        sequence: 0,
        id: id.into(),
        msg: Arc::new(json!({"__kaminLoaded":true,"document":document,"epoch":epoch})),
        bytes: 0,
        notice: true,
        unsaved: false,
        queued: Instant::now(),
    })
}

/// A page that got no answer asks whether the shell still takes its document.
pub(super) fn alive(value: &Value) -> &'static str {
    let (Some(id), Some(document)) = (value["__view"].as_str(), value["document"].as_u64()) else {
        return "rejected";
    };
    let owner = super::super::webview_owner::key(id);
    if super::super::webview_owner::active(&owner)
        && super::super::webview_state::accepts_document(&owner, document)
    {
        if let Some(target) = value["__kaminResumed"].as_str() {
            crate::web::confirm_resume(id, &owner, document, target);
        }
        "ok"
    } else {
        "cancelled"
    }
}

/// The page's transport failed: the host hears it out of band, once.
pub(super) fn notice(value: &Value) -> &'static str {
    let (Some(id), Some(document), Some(sequence)) = (
        value["__view"].as_str(),
        value["document"].as_u64(),
        value["transportSequence"].as_u64(),
    ) else {
        return "rejected";
    };
    let owner = super::super::webview_owner::key(id);
    if !super::super::webview_owner::active(&owner)
        || !super::super::webview_state::accepts_document(&owner, document)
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
    let msg = json!({"__kaminTransportFailed":true,
        "document":value["targetDocument"].as_str(),
        "epoch":document, "sequence":sequence, "reason":value["reason"].as_str().unwrap_or("delivery failed").chars().take(128).collect::<String>()});
    let entry = queue.entries.entry(address).or_default();
    entry.notice = true;
    entry.jobs.push_back(Job {
        sequence,
        id: id.into(),
        msg: Arc::new(msg),
        bytes: 0,
        notice: true,
        unsaved: false,
        queued: Instant::now(),
    });
    drop(queue);
    wake();
    "ok"
}
