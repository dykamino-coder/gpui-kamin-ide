//! Восстановление не блокирует hydration; снимок остаётся dirty до ACK версии.
use super::{Arc, AtomicU64, Ordering, STATES, Value};
use std::sync::{OnceLock, mpsc};
use std::time::Duration;

pub(crate) fn restore_panels(client: &Arc<kamin_ws::WsClient>) {
    static RESTORE: AtomicU64 = AtomicU64::new(0);
    let ticket = RESTORE.fetch_add(1, Ordering::Relaxed) + 1;
    // The first request goes out now, on the caller's thread: everything the
    // connection sends after this (hydration, view resolves) is queued behind
    // it, so a provider never resolves a view before it got the shell's
    // snapshots. Only the answer is awaited off this thread, so hydration is
    // not blocked by it. A spawned first attempt could be scheduled after the
    // resolves under load (rebind_tests, 1 in ~200 runs).
    let mut first = Some(client.request_pending("kamin:webview:restore", vec![]));
    let sent = std::time::Instant::now();
    let client = client.clone();
    std::thread::spawn(move || {
        let current = |client: &Arc<kamin_ws::WsClient>| {
            RESTORE.load(Ordering::Relaxed) == ticket
                && crate::host_link::client().is_some_and(|live| Arc::ptr_eq(&live, client))
        };
        while current(&client) {
            let result = match first.take() {
                Some(pending) => loop {
                    if let Some(result) = pending.poll() {
                        break result;
                    }
                    // As `WsClient::request`: an unanswered request is dropped.
                    if sent.elapsed() >= Duration::from_secs(60) {
                        break Err("request timeout: kamin:webview:restore".into());
                    }
                    if !current(&client) {
                        return;
                    }
                    std::thread::sleep(Duration::from_millis(10));
                },
                None => client.request("kamin:webview:restore", vec![]),
            };
            match result {
                Ok(_) => break,
                Err(error) => {
                    crate::web::startup_log(format!("[wv:restore-failed] retrying: {error}"))
                }
            }
            std::thread::sleep(Duration::from_millis(500));
        }
    });
}

pub(super) fn wake() {
    static WRITER: OnceLock<mpsc::SyncSender<()>> = OnceLock::new();
    let writer = WRITER.get_or_init(|| {
        let (tx, rx) = mpsc::sync_channel(1);
        std::thread::spawn(move || run_writer(rx, Duration::from_millis(500), persist_dirty));
        tx
    });
    if let Err(mpsc::TrySendError::Disconnected(_)) = writer.try_send(()) {
        crate::web::startup_log("[wv:state-writer-stopped] snapshot retained for resolve".into());
    }
}

fn run_writer(rx: mpsc::Receiver<()>, retry: Duration, mut persist: impl FnMut() -> bool) {
    let mut pending = false;
    loop {
        let event = if pending {
            rx.recv_timeout(retry)
        } else {
            rx.recv().map_err(|_| mpsc::RecvTimeoutError::Disconnected)
        };
        match event {
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
            Ok(()) | Err(mpsc::RecvTimeoutError::Timeout) => {
                pending = persist();
            }
        }
    }
}

/// Hand the last page states to the host before it stops; give up after `limit`.
pub(crate) fn flush(limit: Duration) {
    if !has_dirty() {
        return;
    }
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        persist_dirty();
        let _ = tx.send(());
    });
    if rx.recv_timeout(limit).is_err() {
        crate::web::startup_log(format!("[wv:state-flush] not finished in {limit:?}"));
    }
}

fn has_dirty() -> bool {
    STATES.lock().unwrap().values().any(|s| s.dirty)
}

fn persist_dirty() -> bool {
    let Some(client) = crate::host_link::client() else {
        return has_dirty();
    };
    let dirty: Vec<_> = STATES
        .lock()
        .unwrap()
        .iter()
        .filter(|(_, s)| s.dirty)
        .map(|(id, s)| {
            (
                id.clone(),
                s.provider.clone(),
                s.document,
                s.sequence,
                s.state.clone(),
                s.project.clone(),
            )
        })
        .collect();
    for (id, provider, document, sequence, state, project) in dirty {
        if !crate::host::webview_owner::active(&id) {
            continue;
        }
        let result = client.request(
            "kamin:webview:persistState",
            vec![
                Value::String(crate::host::webview_owner::view_id(&id)),
                state.as_deref().cloned().unwrap_or(Value::Null),
                Value::String(provider.clone()),
                Value::Bool(state.is_some()),
                project.clone(),
                Value::String(id.clone()),
            ],
        );
        match result {
            Ok(Value::Bool(true)) => {
                if let Some(s) = STATES.lock().unwrap().get_mut(&id)
                    && s.provider == provider
                    && s.document == document
                    && s.sequence == sequence
                    && s.project == project
                {
                    s.dirty = false;
                }
            }
            Ok(_) => crate::web::startup_log(format!(
                "[wv:state-not-accepted] view={id:?} snapshot retained; retrying"
            )),
            Err(error) => crate::web::startup_log(format!(
                "[wv:state-persist-failed] view={id:?} retrying: {error}"
            )),
        }
    }
    has_dirty()
}

#[cfg(test)]
#[path = "webview_state_writer_tests.rs"]
mod tests;
