//! The way out after the window is closed: save the layout and the pages, stop
//! the browsers, then the host, then the CEF runtime on its original thread.

use std::sync::OnceLock;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use kamin_sidecar::{HostState, Leaving, Stopped};

// The host allows seven seconds to drain its writers. The child exit
// signal wakes HostState::stop early on a normal shutdown.
const HOST_LIMIT: Duration = Duration::from_secs(8);
mod note;
mod relaunch;

/// A second query supersedes the previous snapshot. Cancellation restores
/// crash reporting without consuming the previous launch's notification.
#[cfg(windows)]
pub(crate) fn session_saved(confirmed: bool) {
    relaunch::ended(if confirmed {
        &[]
    } else {
        &[note::CHATS, note::LAYOUT]
    });
}
pub(crate) use note::tell_what_was_not_saved;
pub(crate) use relaunch::{closing, forward, listening, owner};
const KILL_LIMIT: Duration = Duration::from_secs(1);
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
    let layout = timed("layout", crate::file_writer::flush_now);
    timed("web runtime", || {
        crate::web::shutdown(|confirmed| save_and_stop_host(layout, confirmed))
    });
    crate::web::flush_startup_log(LOG_LIMIT);
    crate::web::exit::hurry::now();
}

/// Whether all is saved. What is not is named to the person by the next start.
fn save_and_stop_host(layout: bool, confirmed: bool) -> bool {
    let saved = timed("page state", || {
        crate::host::webview_state::flush(STATE_LIMIT)
    });
    // Archive the final renderer snapshots, including any that arrived on
    // the retry. Both the local writer and the host must still be available.
    let archived = timed("page worker", crate::host::webview_html::shutdown);
    let framed = timed("page frames", || {
        crate::host::webview_journal::finish(FRAMES_LIMIT)
    });
    let why = if UPDATING.load(Ordering::Relaxed) {
        Leaving::Update
    } else {
        Leaving::Closed
    };
    let ended = timed("host", || host().stop(HOST_LIMIT, why));
    crate::web::startup_log(format!("[exit] host ended: {ended:?}"));
    // The disk may have caught up while the host was ending.
    let framed = framed || crate::host::webview_journal::finish(Duration::ZERO);
    // A host that is stuck must not write beside the one of the next program.
    let gone = ended != Stopped::Running || host().kill(KILL_LIMIT);
    let persisted = saved && archived && framed && ended == Stopped::Clean;
    let missing = unconfirmed(confirmed, persisted, layout);
    if gone {
        relaunch::ended(&missing);
    }
    missing.is_empty()
}

fn unconfirmed(pages: bool, persisted: bool, layout: bool) -> Vec<&'static str> {
    let parts = [(pages && persisted, note::CHATS), (layout, note::LAYOUT)];
    parts
        .into_iter()
        .filter_map(|(saved, part)| (!saved).then_some(part))
        .collect()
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
    fn a_clean_archive_cannot_confirm_a_silent_renderer() {
        assert_eq!(unconfirmed(false, true, true), [note::CHATS]);
        assert_eq!(unconfirmed(true, false, true), [note::CHATS]);
        assert_eq!(unconfirmed(true, true, false), [note::LAYOUT]);
        assert!(unconfirmed(true, true, true).is_empty());
    }

    #[test]
    fn host_grace_covers_the_host_seven_second_deadline() {
        assert_eq!(HOST_LIMIT, Duration::from_secs(8));
    }
    #[test]
    fn host_grace_does_not_delay_an_idle_host() {
        let host = HostState::default();
        let start = std::time::Instant::now();
        assert_eq!(host.stop(HOST_LIMIT, Leaving::Closed), Stopped::Clean);
        assert!(start.elapsed() < Duration::from_secs(1));
    }
}
