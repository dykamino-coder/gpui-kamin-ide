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
        let _ = tx.try_send(ShellEvent::Workspace(Ok(None)));
        return;
    }
    let (data_dir, cache_dir) = data_dirs();
    let _ = std::fs::create_dir_all(&data_dir);
    let _ = std::fs::create_dir_all(&cache_dir);

    let state = crate::shutdown::host().clone();
    #[cfg(windows)]
    let state = {
        let mut state = state;
        state.hold_profile(crate::shutdown::owner().expect("profile before host"));
        state
    };
    let state_for_reconnect = state.clone();
    let tx_endpoint = tx.clone();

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
        move |reason| {
            let _ = tx.try_send(ShellEvent::Workspace(Err(reason)));
        },
    );
}

fn deliver(generation: u64, tx: &Sender<ShellEvent>, event: ShellEvent) -> bool {
    let slot = super::client_slot().lock().unwrap();
    slot.as_ref().is_some_and(|(id, _)| generation == *id) && tx.try_send(event).is_ok()
}
pub(super) fn broadcast(generation: u64, tx: &Sender<ShellEvent>, payload: &Value) {
    deliver(generation, tx, ShellEvent::Sessions(payload.clone()));
}
pub(super) fn hydrate(generation: u64, client: &WsClient, tx: &Sender<ShellEvent>) {
    if !deliver(generation, tx, ShellEvent::WsConnected) {
        return;
    }
    let event = match client.request("kamin:sessions:list", vec![]) {
        Ok(snap) => ShellEvent::InitialSessionList(snap),
        Err(error) => ShellEvent::SessionListFailed(error),
    };
    if !deliver(generation, tx, event) {
        return;
    }
    let workspace = client
        .request("kamin:workspace:get", vec![])
        .map(|ws_folder| {
            // Accept either a path string or an object with a nullable path.
            ws_folder
                .get("path")
                .and_then(Value::as_str)
                .or_else(|| ws_folder.as_str())
                .map(String::from)
        });
    if let Ok(path) = &workspace {
        crate::host::webview_owner::workspace(path.clone(), tx);
    }
    deliver(generation, tx, ShellEvent::Workspace(workspace));
}
