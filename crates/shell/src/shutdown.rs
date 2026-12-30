//! The way out after the window is closed: save the layout and the pages, stop
//! the browsers, then the host, then the CEF runtime on its original thread.

use std::sync::OnceLock;
use std::time::Duration;

use kamin_sidecar::HostState;

// The host allows seven seconds to drain its writers. The child exit
// signal wakes HostState::stop early on a normal shutdown.
const HOST_LIMIT: Duration = Duration::from_secs(8);
mod relaunch;
pub(crate) use relaunch::{closing, forward, listening};
pub(crate) fn prepare_exit() {
    relaunch::prepare_exit();
}
const STATE_LIMIT: Duration = Duration::from_secs(1);
const LOG_LIMIT: Duration = Duration::from_millis(500);

/// The background host of this process.
pub fn host() -> &'static HostState {
    static HOST: OnceLock<HostState> = OnceLock::new();
    HOST.get_or_init(HostState::default)
}

pub fn run() {
    closing();
    let layout = timed("layout", crate::layout_store::flush_now);
    timed("web runtime", || {
        crate::web::shutdown(|| save_and_stop_host() && layout)
    });
    crate::web::flush_startup_log(LOG_LIMIT);
}

fn save_and_stop_host() -> bool {
    let saved = timed("page state", || {
        crate::host::webview_state::flush(STATE_LIMIT)
    });
    // Archive the final renderer snapshots, including any that arrived on
    // the retry. Both the local writer and the host must still be available.
    let archived = timed("page worker", crate::host::webview_html::shutdown);
    let ended = timed("host", || host().stop(HOST_LIMIT));
    crate::web::startup_log(format!("[exit] host ended: {ended}"));
    ended && saved && archived
}

fn timed<T>(label: &str, action: impl FnOnce() -> T) -> T {
    let started = std::time::Instant::now();
    let result = action();
    crate::web::startup_log(format!(
        "[exit] {label} took {} ms",
        started.elapsed().as_millis()
    ));
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn host_grace_covers_the_host_seven_second_deadline() {
        assert_eq!(HOST_LIMIT, Duration::from_secs(8));
    }
    #[test]
    fn host_grace_does_not_delay_an_idle_host() {
        let host = HostState::default();
        let start = std::time::Instant::now();
        assert!(host.stop(HOST_LIMIT));
        assert!(start.elapsed() < Duration::from_secs(1));
    }
}
