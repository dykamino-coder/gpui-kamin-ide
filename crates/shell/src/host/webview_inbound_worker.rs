//! Poll all admitted reverse RPCs without blocking another document on one response.
use super::{Address, Job, QUEUE};
use serde_json::{Value, json};
use std::time::Duration;

fn progress(address: &Address, job: &mut Job) -> Option<&'static str> {
    if !crate::host::webview_owner::active(&address.0)
        || !crate::host::webview_state::accepts_document(&address.0, address.1)
    {
        return Some("cancelled");
    }
    // Expired, not rejected: the outcome is unknown, so the item is never
    // redispatched, but the document's later items may still be admitted.
    if !job.notice && job.started.elapsed() >= Duration::from_secs(25) {
        return Some("expired");
    }
    // A connection replacement cancels its unanswered request too. A retained notice
    // may then use the new link; an ordinary RPC never redispatches an uncertain action.
    let link = crate::host_link::current_link();
    if job.request.is_some() && link.as_ref().map(|(generation, _)| *generation) != job.link {
        job.request = None;
        if !job.notice {
            return Some("expired");
        }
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
    if let Some((generation, client)) = link {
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

pub(crate) fn tick() {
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
        let mut completed = false;
        let mut queue = QUEUE.lock().unwrap();
        if let Some(entry) = queue.entries.get_mut(&address)
            && entry.sequence == sequence
            && entry.notice == job.notice
            && entry.result == "pending"
        {
            if let Some(result) = result {
                completed = !job.notice;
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
                continue;
            }
        }
        drop(queue);
        if completed {
            crate::web::reverse_complete(&job.id, &address.0, address.1, sequence, result.unwrap());
        }
    }
}
