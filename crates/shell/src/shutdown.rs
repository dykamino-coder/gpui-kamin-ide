//! The way out after the window is closed: save the layout and the pages, stop
//! CEF, then let the background host save and end.

use std::sync::OnceLock;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use kamin_sidecar::{HostState, Leaving};

// The host allows seven seconds to drain its writers. The child exit
// signal wakes HostState::stop early on a normal shutdown.
const HOST_LIMIT: Duration = Duration::from_secs(8);
mod relaunch;
pub(crate) use relaunch::{closing, forward, listening};
pub(crate) fn prepare_exit() {
    relaunch::prepare_exit();
}
const STATE_LIMIT: Duration = Duration::from_secs(1);
const FRAMES_LIMIT: Duration = Duration::from_millis(500);
const LOG_LIMIT: Duration = Duration::from_millis(500);

/// The background host of this process.
pub fn host() -> &'static HostState {
    static HOST: OnceLock<HostState> = OnceLock::new();
    HOST.get_or_init(HostState::default)
}

static UPDATING: AtomicBool = AtomicBool::new(false);
/// The window closes for the update that starts the app again.
pub(crate) fn for_update() {
    UPDATING.store(true, Ordering::Relaxed);
}

pub fn run() {
    closing();
    timed("layout", crate::file_writer::flush_now);
    timed("page worker", crate::host::webview_html::shutdown);
    timed("web runtime", crate::web::shutdown);
    timed("page state", || {
        crate::host::webview_state::flush(STATE_LIMIT)
    });
    timed("page frames", || {
        crate::host::webview_journal::finish(FRAMES_LIMIT)
    });
    let why = if UPDATING.load(Ordering::Relaxed) {
        Leaving::Update
    } else {
        Leaving::Closed
    };
    let ended = timed("host", || host().stop(HOST_LIMIT, why));
    crate::web::startup_log(format!("[exit] host ended: {ended}"));
    crate::web::flush_startup_log(LOG_LIMIT);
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
        assert!(host.stop(HOST_LIMIT, Leaving::Closed));
        assert!(start.elapsed() < Duration::from_secs(1));
    }
}
