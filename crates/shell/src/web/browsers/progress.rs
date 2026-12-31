//! What a page and its process tell about themselves while the page comes.
use super::RUNTIME;
use std::time::Instant;

/// The process of the page is up.
pub(in crate::web) fn answered(id: &str, token: u64) {
    let waited = RUNTIME.lock().unwrap().answered(id, token, Instant::now());
    if let Some(waited) = waited {
        let ms = waited.as_millis();
        crate::web::diag_sink::emit_line(format!("[webview] page process answers wait_ms={ms}"));
    }
}
pub(in crate::web) fn proof(id: &str, token: u64, js: bool, frame: bool) {
    RUNTIME
        .lock()
        .unwrap()
        .proof(id, token, js, frame, Instant::now());
}
pub(in crate::web) fn loaded(id: &str, incarnation: u64) {
    answered(id, incarnation);
    RUNTIME
        .lock()
        .unwrap()
        .loaded(id, incarnation, Instant::now());
}
pub(in crate::web) fn navigating(id: &str, incarnation: u64, url: &str) {
    answered(id, incarnation);
    RUNTIME
        .lock()
        .unwrap()
        .navigating(id, incarnation, url, Instant::now());
}
