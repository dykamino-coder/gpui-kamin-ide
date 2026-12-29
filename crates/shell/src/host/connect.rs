//! Sidecar, WS и ре-резолв вебвью.

mod documents;
mod requests;
use crate::events::CzEvent;
pub use crate::events::ShellEvent;

use crate::host::{deferred, rebind, status::request_status};
use crate::host_link::{client_slot, t0};
use kamin_sidecar::{HostEndpoint, HostState};
use kamin_ws::WsClient;
use serde_json::Value;
use smol::channel::Sender;
use std::sync::Arc;
use std::time::Duration;

pub(crate) use super::webview_resolve::request_view;
pub use super::webview_resolve::resolve_webview;

mod startup;
pub use startup::start;

/// Вебвью-id синхронны с картами root.rs.
pub const KNOWN_WEBVIEWS: &[&str] = &[
    "claudeBridgeChat",
    "claudeBridgePlanView",
    "claudeBridgeConsoleView",
];

// Registration permits routing. Only views requested by the UI or the
// activity bar should reconnect automatically after a host restart.
static DYNAMIC: std::sync::LazyLock<std::sync::Mutex<std::collections::HashMap<String, bool>>> =
    std::sync::LazyLock::new(Default::default);

pub fn register_dynamic_webview(id: &str) {
    DYNAMIC.lock().unwrap().entry(id.into()).or_default();
}

/// The view is gone: a new link must not ask for it. A view of the same name may
/// come later (the chat is opened again), and is asked for anew: what the host
/// says of it before it is known here is dropped.
pub(crate) fn forget_dynamic_webview(id: &str) {
    DYNAMIC.lock().unwrap().remove(id);
    let key = super::webview_owner::key(id);
    crate::host_link::view_resolution()
        .lock()
        .unwrap()
        .forget(&key);
    super::webview_editor::close(id);
}

pub fn webview_known(id: &str) -> bool {
    KNOWN_WEBVIEWS.contains(&id) || DYNAMIC.lock().unwrap().contains_key(id)
}

pub(super) fn mark_open(id: &str) {
    if !KNOWN_WEBVIEWS.contains(&id)
        && let Some(open) = DYNAMIC.lock().unwrap().get_mut(id)
    {
        *open = true;
    }
}

pub(super) fn open_views() -> Vec<String> {
    let views = DYNAMIC.lock().unwrap();
    KNOWN_WEBVIEWS
        .iter()
        .map(|id| (*id).to_owned())
        .chain(
            views
                .iter()
                .filter(|(_, open)| **open)
                .map(|(id, _)| id.clone()),
        )
        .collect()
}

/// Retry через RETRY_DELAY_MS только к тому же хосту; новый ведёт on_endpoint.
pub(crate) fn connect_ws(endpoint: HostEndpoint, tx: Sender<ShellEvent>, state: HostState) {
    std::thread::spawn(move || {
        // Поколение этой попытки: ответы на её запросы уходят только ей.
        static GENERATIONS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let generation = GENERATIONS.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
        let on_event_tx = tx.clone();
        let on_event: kamin_ws::EventListener = Arc::new(move |channel: &str, payload: &Value| {
            if channel == "kamin:sessions:changed" {
                startup::broadcast(generation, &on_event_tx, payload);
                return;
            }
            crate::host::ws_events::dispatch(&on_event_tx, channel, payload);
        });
        let on_host_request = requests::handler(tx.clone(), generation);

        let (disc_tx, disc_state, own) = (tx.clone(), state.clone(), endpoint.clone());
        let on_disconnect = Arc::new(move || {
            #[cfg(test)]
            trace(format_args!("disconnect generation={generation}"));
            {
                let mut slot = client_slot().lock().unwrap();
                if slot.as_ref().is_some_and(|(own, _)| *own == generation) {
                    *slot = None;
                    let _ = disc_tx.try_send(ShellEvent::WsDisconnected);
                }
            }
            super::webview_inbound::wake();
            deferred::forget(generation);
            std::thread::sleep(Duration::from_millis(kamin_ws::RETRY_DELAY_MS));
            if let Some(next) = rebind::retry_target(disc_state.snapshot(), &own) {
                connect_ws(next, disc_tx.clone(), disc_state.clone());
            }
        });

        match WsClient::connect(
            endpoint.port,
            &endpoint.token,
            on_event,
            on_host_request,
            on_disconnect,
        ) {
            Ok(client) => {
                let client = Arc::new(client);
                #[cfg(test)]
                trace(format_args!(
                    "connected generation={generation} client={:p}",
                    client.as_ref()
                ));
                *client_slot().lock().unwrap() = Some((generation, client.clone()));
                super::webview_inbound::wake();
                rebind::adopt_endpoint(&endpoint, &tx);
                super::webview_state::restore_panels(&client);
                startup::hydrate(generation, &client, &tx);
                // Contributed-вью: резолвить с РЕТРАЕМ — Bridge-VSIX может
                // зарегистрировать провайдер позже коннекта. Ошибка запроса
                // до регистрации оставляет вью доступным для повтора.
                eprintln!("[t+{:.1}s] ws connected", t0().elapsed().as_secs_f32());
                super::webview_resolve::retry(client, generation);
                request_status(tx.clone());
            }
            Err(e) => {
                eprintln!("ws connect failed: {e}");
                std::thread::sleep(Duration::from_millis(kamin_ws::RETRY_DELAY_MS));
                if let Some(next) = rebind::retry_target(state.snapshot(), &endpoint) {
                    connect_ws(next, tx, state);
                }
            }
        }
    });
}

#[cfg(test)]
fn trace(event: std::fmt::Arguments<'_>) {
    super::workspace_test_trace::record(event);
}
