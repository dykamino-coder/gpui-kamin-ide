//! "Check for updates" from the status bar version label.
//!
//! The UI thread only flips [`CHECKING`] and spawns a worker; the host
//! request and every HTTP call run on that worker, so a slow network can
//! never stall a frame. While a check runs the label reads "Checking for
//! updates…" and further clicks are ignored.
//!
//! Releases come from GitHub Releases of this repository (immutable tags
//! `kaminide-vX.Y.Z` carrying `KaminIDE_X.Y.Z_x64-setup.exe`). The Bridge
//! server feed is only a fallback: it offers the installer baked into the
//! Bridge image the user happens to run, so it lags behind published
//! releases and answered "up to date" while a newer release was public.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde_json::Value;
use smol::channel::Sender;

use crate::host::events::CzEvent;
use crate::host_link::ShellEvent;
use crate::updater::{UpdateInfo, version_newer};

const RELEASES_URL: &str =
    "https://api.github.com/repos/dykamino-coder/gpui-kamin-ide/releases?per_page=30";
const TAG_PREFIX: &str = "kaminide-v";
const INSTALLER_SUFFIX: &str = "_x64-setup.exe";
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

/// Newest published (not draft, not prerelease) `kaminide-vX.Y.Z` release
/// with a Windows installer that is newer than `current`.
pub(crate) fn newest_release(list: &Value, current: &str) -> Option<UpdateInfo> {
    let flag = |r: &Value, k: &str| r.get(k).and_then(Value::as_bool).unwrap_or(false);
    list.as_array()?
        .iter()
        .filter(|r| !flag(r, "draft") && !flag(r, "prerelease"))
        .filter_map(|r| {
            let version = r.get("tag_name")?.as_str()?.strip_prefix(TAG_PREFIX)?;
            let parts: Vec<&str> = version.split('.').collect();
            if parts.len() != 3
                || !parts
                    .iter()
                    .all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()))
            {
                return None;
            }
            let url = r
                .get("assets")?
                .as_array()?
                .iter()
                .find(|a| {
                    a.get("name")
                        .and_then(Value::as_str)
                        .is_some_and(|n| n.ends_with(INSTALLER_SUFFIX))
                })?
                .get("browser_download_url")?
                .as_str()?;
            Some(UpdateInfo {
                version: version.to_string(),
                url: url.to_string(),
            })
        })
        .filter(|i| version_newer(&i.version, current))
        .reduce(|a, b| {
            if version_newer(&b.version, &a.version) {
                b
            } else {
                a
            }
        })
}

fn check_blocking() -> Outcome {
    let current = env!("CARGO_PKG_VERSION");
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(HTTP_TIMEOUT))
        .build()
        .into();
    let github = agent
        .get(RELEASES_URL)
        .header("Accept", "application/vnd.github+json")
        .call()
        .map_err(|e| e.to_string())
        .and_then(|mut r| r.body_mut().read_to_string().map_err(|e| e.to_string()))
        .and_then(|t| serde_json::from_str::<Value>(&t).map_err(|e| e.to_string()));
    match github {
        Ok(list) => newest_release(&list, current).map_or(Outcome::UpToDate, Outcome::Newer),
        Err(gh) => bridge_feed(&agent, current)
            .unwrap_or_else(|b| Outcome::Failed(format!("GitHub: {gh}; Bridge: {b}"))),
    }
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
            ShellEvent::Cz(CzEvent::UpdateAvailable(info.version, info.url)),
        ],
        Outcome::UpToDate => vec![toast("info", "You are up to date".into())],
        Outcome::Failed(e) => vec![toast("warning", format!("Update check failed: {e}"))],
    }
}

#[cfg(test)]
#[path = "update_check_tests.rs"]
mod tests;
