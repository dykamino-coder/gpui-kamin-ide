//! Start the host and load the session and workspace snapshots after each connection.
use super::{Arc, Sender, ShellEvent, Value, WsClient, connect_ws};
use crate::host::paths::{data_dirs, dev_repo};
use crate::host_link::EVENT_TX;
use kamin_sidecar::{HostConfig, HostMode};

/// Start the sidecar once from main.
pub fn start(tx: Sender<ShellEvent>) {
    let _ = EVENT_TX.set(tx.clone());
    #[cfg(debug_assertions)]
    if crate::native_acceptance::config::Config::from_env().no_host {
        return;
    }
    let (data_dir, cache_dir) = data_dirs();
    let _ = std::fs::create_dir_all(&data_dir);
    let _ = std::fs::create_dir_all(&cache_dir);

    let state = crate::shutdown::host().clone();
    let state_for_reconnect = state.clone();
    let tx_endpoint = tx;

    // Prefer the packaged host beside the executable when present.
    let runtime_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.join("runtime")))
        .filter(|d| d.join("kamin-host.mjs").is_file());
    let mode = match runtime_dir {
        Some(runtime_dir) => HostMode::Runtime { runtime_dir },
        None => HostMode::DevRepo {
            repo_root: dev_repo(),
        },
    };
    crate::host::webview_inventory::start(&mode, &data_dir, &cache_dir);
    kamin_sidecar::start(
        HostConfig {
            mode,
            app_version: env!("CARGO_PKG_VERSION"),
            data_dir,
            cache_dir,
            // The host opens the requested folder on cold launch.
            open_folder: crate::win_integration::stored_launch_folder(),
        },
        state,
        Arc::new(move |endpoint| {
            let _ = tx_endpoint.try_send(ShellEvent::HostReady(endpoint.clone()));
            connect_ws(endpoint, tx_endpoint.clone(), state_for_reconnect.clone());
        }),
    );
}

pub(super) fn hydrate(client: &WsClient, tx: &Sender<ShellEvent>) {
    // Reconnects use the same initial requests.
    match client.request("kamin:sessions:list", vec![]) {
        Ok(snap) => {
            let _ = tx.try_send(ShellEvent::Sessions(snap));
        }
        Err(error) => {
            let _ = tx.try_send(ShellEvent::SessionListFailed(error));
        }
    }
    if let Ok(ws_folder) = client.request("kamin:workspace:get", vec![]) {
        // Accept either a path string or an object with a nullable path.
        let path = ws_folder
            .get("path")
            .and_then(Value::as_str)
            .or_else(|| ws_folder.as_str())
            .map(String::from);
        crate::host::webview_owner::workspace(path.clone(), tx);
        let _ = tx.try_send(ShellEvent::Workspace(path));
    }
}
