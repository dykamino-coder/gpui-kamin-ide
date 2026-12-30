//! Восстановление не блокирует hydration; снимок остаётся dirty до ACK версии.
use super::{Arc, STATES, Value};
use std::sync::{OnceLock, mpsc};
use std::time::{Duration, Instant};

pub(crate) fn restore_panels(client: &Arc<kamin_ws::WsClient>) {
    static CURRENT: std::sync::Mutex<Option<smol::channel::Sender<()>>> =
        std::sync::Mutex::new(None);
    let (cancel, cancelled) = smol::channel::bounded(1);
    // Dropping the previous sender interrupts its request or retry delay.
    *CURRENT.lock().unwrap() = Some(cancel);
    // Queue before hydration and view resolution, even when the worker starts late.
    let first = restore_request(client);
    let client = client.clone();
    std::thread::spawn(move || {
        let current = || {
            !cancelled.is_closed()
                && crate::host_link::client().is_some_and(|live| Arc::ptr_eq(&live, &client))
        };
        let mut attempt = first;
        let mut delay = Duration::from_millis(500);
        while current() {
            let (pending, ready, timeout) = attempt;
            restore_wait(&cancelled, Some(&ready), timeout);
            if !current() {
                return;
            }
            let result = pending
                .poll()
                .unwrap_or_else(|| Err("request timeout: kamin:webview:restore".into()));
            drop(pending);
            match result {
                Ok(_) => return,
                Err(error) => {
                    crate::web::startup_log(format!("[wv:restore-failed] retrying: {error}"))
                }
            }
            restore_wait(&cancelled, None, Instant::now() + delay);
            if !current() {
                return;
            }
            delay = (delay * 2).min(Duration::from_secs(8));
            attempt = restore_request(&client);
        }
    });
}

fn restore_request(
    client: &kamin_ws::WsClient,
) -> (
    kamin_ws::PendingRequest,
    smol::channel::Receiver<()>,
    Instant,
) {
    let (wake, ready) = smol::channel::bounded(1);
    let pending = client.request_pending_with_wake("kamin:webview:restore", vec![], wake);
    (pending, ready, Instant::now() + Duration::from_secs(60))
}

#[derive(Debug, PartialEq, Eq)]
enum Wake {
    Ready,
    Cancelled,
    Timeout,
}

// This runs only on the restore worker, outside the GPUI executor.
fn restore_wait(
    cancel: &smol::channel::Receiver<()>,
    ready: Option<&smol::channel::Receiver<()>>,
    deadline: Instant,
) -> Wake {
    smol::block_on(smol::future::or(
        async {
            let _ = cancel.recv().await;
            Wake::Cancelled
        },
        smol::future::or(
            async {
                if let Some(ready) = ready {
                    let _ = ready.recv().await;
                    Wake::Ready
                } else {
                    std::future::pending().await
                }
            },
            async {
                #[expect(
                    clippy::disallowed_methods,
                    reason = "Dedicated restore thread uses smol::block_on and never wakes a GPUI task"
                )]
                smol::Timer::at(deadline).await;
                Wake::Timeout
            },
        ),
    ))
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
pub(crate) fn flush(limit: Duration) -> bool {
    if !has_dirty() {
        return true;
    }
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let _ = tx.send(!persist_dirty());
    });
    if rx.recv_timeout(limit) == Ok(true) {
        return true;
    }
    crate::web::startup_log(format!("[wv:state-flush] not confirmed in {limit:?}"));
    false
}

fn has_dirty() -> bool {
    let states = STATES.lock().unwrap();
    states.values().any(|s| s.dirty && !s.refused)
}

fn persist_dirty() -> bool {
    let Some(client) = crate::host_link::client() else {
        return has_dirty();
    };
    let dirty: Vec<_> = STATES
        .lock()
        .unwrap()
        .iter()
        .filter(|(_, s)| s.dirty && !s.refused)
        .map(|(id, s)| {
            (
                id.clone(),
                s.provider.clone(),
                s.document,
                s.sequence,
                s.state.clone(),
                s.project.clone(),
                s.named,
            )
        })
        .collect();
    for (id, provider, document, sequence, state, project, named) in dirty {
        let settle = |taken: bool| {
            if let Some(s) = STATES.lock().unwrap().get_mut(&id)
                && s.provider == provider
                && s.document == document
                && s.sequence == sequence
                && s.project == project
            {
                s.dirty = !taken;
                s.refused = !taken && s.named == named;
            }
        };
        if !crate::host::webview_owner::active(&id) {
            // A page of another folder: it is named anew with its folder.
            settle(false);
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
            Ok(Value::Bool(true)) => settle(true),
            Ok(_) => {
                settle(false);
                crate::web::startup_log(format!(
                    "[wv:state-not-accepted] view={id:?} snapshot retained for resolve"
                ));
            }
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

#[cfg(test)]
#[test]
fn restore_response_before_wait_and_retry_cancellation_need_no_polling() {
    let (cancel, cancelled) = smol::channel::bounded(1);
    let (wake, ready) = smol::channel::bounded(1);
    let later = || Instant::now() + Duration::from_secs(60);
    wake.try_send(()).unwrap();
    assert_eq!(restore_wait(&cancelled, Some(&ready), later()), Wake::Ready);
    assert_eq!(
        restore_wait(&cancelled, Some(&ready), Instant::now()),
        Wake::Timeout
    );
    drop(cancel);
    assert_eq!(
        restore_wait(&cancelled, Some(&ready), later()),
        Wake::Cancelled
    );
    assert_eq!(restore_wait(&cancelled, None, later()), Wake::Cancelled);
}
