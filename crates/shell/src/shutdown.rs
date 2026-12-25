//! The way out after the window is closed: save the layout and the pages, stop
//! CEF, then let the background host save and end.

use std::sync::OnceLock;
use std::time::Duration;

use kamin_sidecar::HostState;

/// The host saves its settings at once and ends half a second later.
const HOST_LIMIT: Duration = Duration::from_secs(2);
const STATE_LIMIT: Duration = Duration::from_secs(1);
const LOG_LIMIT: Duration = Duration::from_millis(500);

/// The background host of this process.
pub fn host() -> &'static HostState {
    static HOST: OnceLock<HostState> = OnceLock::new();
    HOST.get_or_init(HostState::default)
}

pub fn run() {
    crate::layout_store::flush_now();
    crate::host::webview_html::shutdown();
    // CEF first, so that its processes do not outlive the exit.
    crate::web::shutdown();
    // The pages hand over their last state while they close.
    crate::host::webview_state::flush(STATE_LIMIT);
    let ended = host().stop(HOST_LIMIT);
    crate::web::startup_log(format!("[exit] host ended: {ended}"));
    crate::web::flush_startup_log(LOG_LIMIT);
}
