//! "Check for updates" from the status bar version label.
//!
//! The UI thread only flips [`CHECKING`] and spawns a worker; the host
//! request and every HTTP call run on that worker, so a slow network can
//! never stall a frame. While a check runs the label reads "Checking for
//! updates…" and further clicks are ignored.
//!
//! The source is the connected Bridge server's KaminIDE feed: each Bridge
//! container serves its own installer, and clients do not depend on GitHub.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde_json::Value;
use smol::channel::Sender;

use crate::events::CzEvent;
use crate::host_link::ShellEvent;
use crate::updater::UpdateInfo;

const HTTP_TIMEOUT: Duration = Duration::from_secs(15);

static CHECKING: AtomicBool = AtomicBool::new(false);

/// A check is in flight (the status bar shows "Checking for updates…").
pub(crate) fn is_checking() -> bool {
    CHECKING.load(Ordering::Acquire)
}

pub(crate) enum Outcome {
    Newer(UpdateInfo),
    UpToDate,
    Failed(String),
}

/// Start a check; returns false when one is already running.
pub(crate) fn start(tx: Sender<ShellEvent>) -> bool {
    start_with(tx, check_blocking)
}

/// The async boundary: `check` always runs on a worker thread.
pub(crate) fn start_with(
    tx: Sender<ShellEvent>,
    check: impl FnOnce() -> Outcome + Send + 'static,
) -> bool {
    if CHECKING.swap(true, Ordering::AcqRel) {
        return false;
    }
    let spawned = std::thread::Builder::new()
        .name("kamin-update-check".into())
        .spawn(move || {
            let outcome = check();
            CHECKING.store(false, Ordering::Release);
            for event in outcome_events(outcome) {
                let _ = tx.try_send(event);
            }
        });
    if spawned.is_err() {
        CHECKING.store(false, Ordering::Release);
        return false;
    }
    true
}

/// The client of every manifest request.
pub(crate) fn agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_global(Some(HTTP_TIMEOUT))
        .build()
        .into()
}

fn check_blocking() -> Outcome {
    let current = env!("CARGO_PKG_VERSION");
    bridge_feed(&agent(), current).unwrap_or_else(Outcome::Failed)
}

/// Tauri-protocol feed of the configured Bridge server (204 = nothing newer).
fn bridge_feed(agent: &ureq::Agent, current: &str) -> Result<Outcome, String> {
    let base = crate::host_link::client()
        .and_then(|c| c.request("kamin:bridge:serverUrl", vec![]).ok())
        .and_then(|v| v.as_str().map(|s| s.trim_end_matches('/').to_string()))
        .ok_or("Bridge server URL is not configured")?;
    // The config stores the WS address; the feed is plain HTTP on that host.
    let base = match (base.strip_prefix("ws://"), base.strip_prefix("wss://")) {
        (Some(r), _) => format!("http://{r}"),
        (_, Some(r)) => format!("https://{r}"),
        _ => base,
    };
    let url = format!("{base}/updates/kaminide/windows/x86_64/{current}");
    let mut resp = agent.get(&url).call().map_err(|e| format!("{url}: {e}"))?;
    let text = resp.body_mut().read_to_string().unwrap_or_default();
    Ok(serde_json::from_str::<Value>(&text)
        .ok()
        .and_then(|b| crate::updater::parse_latest(&b, current))
        .map_or(Outcome::UpToDate, Outcome::Newer))
}

fn outcome_events(outcome: Outcome) -> Vec<ShellEvent> {
    let toast = |severity: &str, message: String| {
        ShellEvent::Toast(crate::ui::toasts::Toast {
            id: "updater-check".into(),
            severity: severity.into(),
            title: None,
            message,
            actions: Vec::new(),
            duration_ms: None,
            sticky: false,
        })
    };
    match outcome {
        Outcome::Newer(info) => vec![
            toast(
                "info",
                format!("Update available: KaminIDE {}", info.version),
            ),
            ShellEvent::Cz(CzEvent::UpdateAvailable(info)),
        ],
        Outcome::UpToDate => vec![toast("info", "You are up to date".into())],
        Outcome::Failed(e) => vec![toast("warning", format!("Update check failed: {e}"))],
    }
}

#[cfg(test)]
#[path = "update_check_tests.rs"]
mod tests;
