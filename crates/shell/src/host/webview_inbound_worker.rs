//! Deliver journaled frames to the host: per document in order, one RPC in
//! flight each, without one document waiting for another's answer.
use super::{Address, Job, QUEUE, REPLAY};
use serde_json::{Value, json};

/// `Some(answer)` once the host answered the job; `None` while it waits.
fn progress(address: &Address, job: &mut Job) -> Option<&'static str> {
    // A notice belongs to its document; a journaled frame is the user's and
    // goes to the owner whatever became of the page that sent it.
    if job.notice
        && (!crate::host::webview_owner::active(&address.0)
            || !crate::host::webview_state::accepts_document(&address.0, address.1))
    {
        return Some("cancelled");
    }
    // A connection replacement drops the request held by the dead host: the
    // frame goes again on the new link (the host and the extension
    // deduplicate a repeat by the frame's own ids).
    let link = crate::host_link::current_link();
    if job.request.is_some() && link.as_ref().map(|(generation, _)| *generation) != job.link {
        job.request = None;
    }
    if let Some(request) = &job.request {
        let result = request.poll()?;
        job.request = None;
        return match result {
            Ok(value) if value == true => Some("ok"),
            // A refused notice waits for the next host; it is never repeated on one link.
            Ok(_) => (!job.notice).then_some("rejected"),
            // No answer (the link went down, e.g. while KaminIDE closes): the host
            // may never have seen the frame. It stays in the journal and goes again
            // on the next link, or after a restart.
            Err(error) => {
                crate::web::startup_log(format!(
                    "[wv:reverse-unanswered] view={:?} document={} sequence={}: {error}",
                    job.id, address.1, job.sequence
                ));
                None
            }
        };
    }
    let (generation, client) = link?;
    // Sent once per link.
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
    None
}

pub(crate) fn tick() {
    // A document whose frame was answered sends its next one in the same tick.
    while step() {}
}

/// Progress each document's first frame; true when any frame was answered.
fn step() -> bool {
    let mut answered = false;
    // Take each document's first job out, progress it without the lock, put it back.
    let jobs: Vec<_> = QUEUE
        .lock()
        .unwrap()
        .entries
        .iter_mut()
        .filter_map(|(key, entry)| entry.jobs.pop_front().map(|job| (key.clone(), job)))
        .collect();
    for (address, mut job) in jobs {
        let result = progress(&address, &mut job);
        let mut queue = QUEUE.lock().unwrap();
        let Some(entry) = queue.entries.get_mut(&address) else {
            continue; // the owner was forgotten: the journal keeps the frame
        };
        let Some(result) = result else {
            entry.jobs.push_front(job);
            continue;
        };
        drop(queue);
        answered = true;
        if job.notice {
            continue;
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
    answered
}
