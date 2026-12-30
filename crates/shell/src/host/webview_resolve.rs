//! Resolve claims belong to the current WS connection, including delayed retries.
use crate::host_link::{client, client_slot, current_link, view_resolution};
use kamin_ws::WsClient;
use std::sync::Arc;
use std::time::Duration;

/// Ленивый resolve contributed-вью (по клику страницы Customize).
pub fn resolve_webview(id: String) {
    #[cfg(debug_assertions)]
    if id == crate::native_acceptance::VIEW {
        return;
    }
    super::connect::mark_open(&id);
    std::thread::spawn(move || {
        if let Some(client) = client() {
            request_view(&client, &id);
        }
    });
}

pub(super) fn request_open_views(client: &WsClient) {
    for id in super::connect::open_views() {
        request_view(client, &id);
    }
}

pub(crate) fn request_view(client: &WsClient, id: &str) {
    let request = {
        // Replacement and claim creation must be atomic. A retired retry must
        // never reserve the new workspace's key and block its current host.
        // Lock order: connection -> ownership -> resolution. No RPC under locks.
        let link = client_slot().lock().unwrap();
        let active = link
            .as_ref()
            .is_some_and(|(_, active)| std::ptr::eq(client, active.as_ref()));
        #[cfg(test)]
        trace(format_args!(
            "request_view id={id} client={client:p} generation={:?} active={active}",
            link.as_ref().map(|(generation, _)| generation)
        ));
        if !active {
            return;
        }
        super::view_resolution::PreparedRequest::new(id)
    };
    let key = request.key.clone();
    // Before discovery there is no snapshot owner. Do not create a short-id
    // success marker: the trusted identity event supplies the complete key.
    if super::webview_owner::ViewOwnerKey::parse(&key).is_none() {
        super::rpc::request_on(
            client,
            "kamin:webviewView:resolve",
            vec![
                serde_json::json!(id),
                serde_json::Value::Null,
                (!crate::web::is_visible(id)).into(),
            ],
        );
        return;
    }
    request.run(|| {
        // The layout owns visibility, including views without a browser and a minimized window.
        let hidden = !crate::web::is_visible(id);
        client
            .request(
                "kamin:webviewView:resolve",
                vec![
                    serde_json::json!(id),
                    super::webview_state::for_provider(&key),
                    hidden.into(),
                ],
            )
            .map(|_| {
                if crate::web::is_visible(id) == hidden {
                    crate::web::notify_view_state(id, hidden);
                }
            })
    });
}

pub(super) fn retry(client: Arc<WsClient>, generation: u64) {
    std::thread::spawn(move || {
        for _attempt in 0..30 {
            if !current_link().is_some_and(|(active_generation, active)| {
                active_generation == generation && Arc::ptr_eq(&client, &active)
            }) {
                break;
            }
            #[cfg(test)]
            trace(format_args!(
                "retry generation={generation} attempt={_attempt} client={:p}",
                client.as_ref()
            ));
            for id in super::connect::KNOWN_WEBVIEWS {
                request_view(&client, id);
            }
            if super::connect::KNOWN_WEBVIEWS.iter().all(|id| {
                let key = super::webview_owner::key(id);
                view_resolution().lock().unwrap().is_requested(&key)
            }) {
                break;
            }
            std::thread::sleep(Duration::from_secs(2));
        }
    });
}

#[cfg(test)]
fn trace(event: std::fmt::Arguments<'_>) {
    super::workspace_test_trace::record(event);
}
