//! CefShutdown is synchronous and belongs on the thread that initialized
//! CEF. Only the last library call has an emergency deadline, after the
//! browser profile, page state and host have finished saving.

use crate::web::{input, startup_log as log};
use std::sync::mpsc;
use std::time::{Duration, Instant};

const COOKIES: Duration = Duration::from_secs(1);
const SHUTDOWN: Duration = Duration::from_secs(4);

/// The views all use the global request context. Wait for Chromium's
/// acknowledgement, not just acceptance of the asynchronous flush request.
fn flush_cookies() -> bool {
    use cef::rc::*;
    use cef::{
        CompletionCallback, ImplCompletionCallback, ImplCookieManager, WrapCompletionCallback,
    };
    cef::wrap_completion_callback! {
        struct Flushed { tx: mpsc::Sender<()>, }
        impl CompletionCallback {
            fn on_complete(&self) { let _ = self.tx.send(()); }
        }
    }
    let (tx, rx) = mpsc::channel();
    input::run_on_cef(move || {
        if let Some(store) = cef::cookie_manager_get_global_manager(None) {
            store.flush_store(Some(&mut Flushed::new(tx)));
        }
    });
    rx.recv_timeout(COOKIES).is_ok()
}

pub(super) fn finish(save_and_stop_host: impl FnOnce() -> bool) {
    let started = Instant::now();
    let cookies = flush_cookies();
    log(format!(
        "[exit] cookies flushed: {cookies} in {} ms",
        started.elapsed().as_millis()
    ));
    let saved = save_and_stop_host();
    if saved {
        // What is left holds the browser profile only, and the next program waits
        // for that with its window open.
        crate::shutdown::saved();
    }
    let armed = cookies && saved;
    log(format!(
        "[exit] entering CEF shutdown, deadline armed: {armed}"
    ));
    let started = Instant::now();
    guarded(armed, SHUTDOWN, cef::shutdown, || {
        log("[exit] CEF did not return after persistence, releasing the profile".into());
        crate::web::flush_startup_log(Duration::from_millis(100));
        super::hurry::now();
        std::process::exit(0);
    });
    log(format!(
        "[exit] CEF stopped in {} ms",
        started.elapsed().as_millis()
    ));
}

fn guarded(
    armed: bool,
    limit: Duration,
    shutdown: impl FnOnce(),
    expired: impl FnOnce() + Send + 'static,
) {
    if !armed {
        shutdown();
        return;
    }
    let (finished, wait) = mpsc::channel::<()>();
    // Dropping the sender cancels the timer, including during unwinding.
    if let Err(error) = std::thread::Builder::new()
        .name("cef-exit-deadline".into())
        .spawn(move || {
            if wait.recv_timeout(limit) == Err(mpsc::RecvTimeoutError::Timeout) {
                expired();
            }
        })
    {
        log(format!("[exit] no CEF deadline thread: {error}"));
    }
    shutdown();
    drop(finished);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_stalled_final_call_reaches_the_deadline_only_after_persistence() {
        for armed in [false, true] {
            let (tx, rx) = mpsc::channel();
            guarded(
                armed,
                Duration::from_millis(10),
                || {
                    assert_eq!(
                        rx.recv_timeout(Duration::from_millis(if armed { 3000 } else { 40 }))
                            .is_ok(),
                        armed
                    );
                },
                move || {
                    let _ = tx.send(());
                },
            );
        }
    }

    #[test]
    fn a_finished_shutdown_disarms_the_deadline() {
        let (tx, rx) = mpsc::channel();
        guarded(
            true,
            Duration::from_secs(1),
            || {},
            move || {
                let _ = tx.send(());
            },
        );
        assert_eq!(
            rx.recv_timeout(Duration::from_secs(3)),
            Err(mpsc::RecvTimeoutError::Disconnected)
        );
    }
}
