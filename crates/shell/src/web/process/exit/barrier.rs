//! CefShutdown is synchronous and belongs on the thread that initialized
//! CEF. It is the last call, and it has a deadline: everything of the person is
//! saved before it, or was given up with a note for the next start.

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
    log(format!("[exit] entering CEF shutdown, all saved: {saved}"));
    let started = Instant::now();
    guarded(SHUTDOWN, cef::shutdown, || {
        log("[exit] CEF did not return, releasing the profile".into());
        crate::web::flush_startup_log(Duration::from_millis(100));
        super::hurry::now();
        std::process::exit(0);
    });
    log(format!(
        "[exit] CEF stopped in {} ms",
        started.elapsed().as_millis()
    ));
}

fn guarded(limit: Duration, shutdown: impl FnOnce(), expired: impl FnOnce() + Send + 'static) {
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
    fn a_stalled_final_call_reaches_the_deadline() {
        let (tx, rx) = mpsc::channel();
        guarded(
            Duration::from_millis(10),
            || assert!(rx.recv_timeout(Duration::from_secs(3)).is_ok()),
            move || {
                let _ = tx.send(());
            },
        );
    }

    #[test]
    fn a_finished_shutdown_disarms_the_deadline() {
        let (tx, rx) = mpsc::channel();
        guarded(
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
