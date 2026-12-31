//! Drain page snapshots before releasing the host. CEF owns browser lifetimes:
//! a logical view may be suspended, recreated or gone before OnBeforeClose.

use crate::web::{browsers, handoff, input, startup_log as log};
use std::collections::BTreeSet;
use std::sync::Mutex;
use std::time::{Duration, Instant};

mod barrier;
pub(crate) mod hurry;
pub(crate) mod limit;

static OPEN: Mutex<BTreeSet<i32>> = Mutex::new(BTreeSet::new());
const CLOSE_LIMIT: Duration = Duration::from_secs(2);
const RETRY: Duration = Duration::from_millis(350);

/// CEF can finish an asynchronous creation after the exit sweep.
pub(in crate::web) fn opened(browser: i32) -> bool {
    let mut live = OPEN.lock().unwrap();
    live.insert(browser);
    super::is_live()
}

pub(in crate::web) fn closed(browser: i32) {
    OPEN.lock().unwrap().remove(&browser);
}

fn count() -> usize {
    OPEN.lock().unwrap().len()
}

/// After the ordinary window loop stops, no tick drives handoff recovery.
/// Never send a browser with an outstanding close straight to CefShutdown.
pub(super) fn stop_cef(save_and_stop_host: impl FnOnce(bool) -> bool) {
    let started = Instant::now();
    let hurry = hurry::start();
    let ids = browsers::ids();
    let registered = ids.iter().filter(|id| browsers::exists(id)).count();
    log(format!(
        "[exit] window loop finished, closing {} browser(s), {registered} registered",
        count()
    ));
    for id in ids {
        browsers::close(&id);
    }
    let mut retried = 0;
    if wait(started + RETRY, count) > 0 {
        retried = handoff::retry_exit();
    }
    let mut left = wait(started + CLOSE_LIMIT, count);
    // A renderer may have disappeared before the deadline with its
    // handoff still pending. An empty browser list is not a receipt.
    let silent = handoff::release_exit();
    if left != 0 || silent != 0 {
        log(format!(
            "[exit] {left} still open, {silent} missing final snapshots"
        ));
        left = wait(Instant::now() + Duration::from_millis(100), count);
        if left != 0 {
            close_remaining();
            left = wait(Instant::now() + Duration::from_millis(500), count);
        }
    }
    log(format!(
        "[exit] browsers closed in {} ms, {left} left open, {retried} snapshots retried",
        started.elapsed().as_millis()
    ));
    barrier::finish(|| save_and_stop_host(silent == 0));
    drop(hurry);
}

// A browser retired by a renderer replacement has no logical slot. Only
// target CEF identifiers still owned by this process, on the CEF UI thread.
fn close_remaining() {
    input::run_on_cef(|| {
        use cef::{ImplBrowser, ImplBrowserHost};
        let ids = OPEN.lock().unwrap().clone();
        for id in ids {
            if let Some(host) =
                cef::browser_host_get_browser_by_identifier(id).and_then(|browser| browser.host())
            {
                host.close_browser(1);
            }
        }
    });
}

fn wait(deadline: Instant, remaining: impl Fn() -> usize) -> usize {
    loop {
        let open = remaining();
        if open == 0 || Instant::now() >= deadline {
            return open;
        }
        std::thread::sleep(Duration::from_millis(5));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    };

    #[test]
    fn waits_for_the_last_close_and_reports_what_stays_open() {
        let n = Arc::new(AtomicUsize::new(2));
        let closer = n.clone();
        let worker = std::thread::spawn(move || {
            for _ in 0..2 {
                std::thread::sleep(Duration::from_millis(20));
                closer.fetch_sub(1, Ordering::SeqCst);
            }
        });
        let remaining = || n.load(Ordering::SeqCst);
        assert_eq!(wait(Instant::now() + Duration::from_secs(5), remaining), 0);
        worker.join().unwrap();
        n.store(1, Ordering::SeqCst);
        assert_eq!(wait(Instant::now(), remaining), 1);
    }

    #[test]
    fn late_creations_are_refused_and_old_close_cannot_drop_new_browser() {
        assert!(!opened(97));
        assert!(!opened(98));
        closed(97);
        closed(97);
        assert_eq!(count(), 1);
        closed(98);
        assert_eq!(count(), 0);
    }
}
