//! A shutdown query asks for current page state independently of close
//! continuations. Neither cancellation nor timeout may dispose a browser.
use super::{HashMap, Instant, LazyLock, Mutex, Ordering, SERIAL};
use crate::host::webview_state;
use crate::web::browsers;
use std::sync::mpsc;

struct Request {
    id: String,
    address: (String, u64, u64),
    receipt: mpsc::Sender<()>,
}

static WAITING: LazyLock<Mutex<HashMap<u64, Request>>> = LazyLock::new(Default::default);

pub(crate) fn capture(deadline: Instant) -> bool {
    let (tx, rx) = mpsc::channel();
    let mut tokens = Vec::new();
    for id in browsers::ids() {
        let Some(address) = browsers::snapshot_address(&id) else {
            continue;
        };
        let token = SERIAL.fetch_add(1, Ordering::Relaxed);
        tokens.push(token);
        WAITING.lock().unwrap().insert(
            token,
            Request {
                id: id.clone(),
                address,
                receipt: tx.clone(),
            },
        );
        browsers::execute_script(&id, &format!("window.__kaminCheckpoint({token})"));
    }
    let saved = tokens.iter().all(|_| {
        rx.recv_timeout(deadline.saturating_duration_since(Instant::now()))
            .is_ok()
    });
    let mut waiting = WAITING.lock().unwrap();
    for token in tokens {
        waiting.remove(&token);
    }
    saved
}

pub(super) fn accept(
    id: &str,
    owner: &str,
    incarnation: u64,
    token: u64,
    message: &serde_json::Value,
) -> bool {
    let mut waiting = WAITING.lock().unwrap();
    let Some(request) = waiting.get(&token) else {
        return false;
    };
    let (expected, browser, document) = &request.address;
    if request.id != id
        || owner != expected
        || *browser != incarnation
        || message["document"].as_u64() != Some(*document)
        || !webview_state::receive_owned(owner, message)
    {
        return false;
    }
    let _ = request.receipt.send(());
    waiting.remove(&token);
    true
}
