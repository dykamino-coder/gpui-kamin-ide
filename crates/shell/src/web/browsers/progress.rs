//! What a page and its process tell about themselves while the page comes.
use super::{Browser, RUNTIME, Runtime};
use std::time::Instant;

/// The process of the page is up.
pub(in crate::web) fn answered(id: &str, token: u64) {
    let waited = RUNTIME.lock().unwrap().answered(id, token, Instant::now());
    if let Some(waited) = waited {
        let ms = waited.as_millis();
        crate::web::diag_sink::emit_line(format!("[webview] page process answers wait_ms={ms}"));
    }
}

// A present can reuse the scene, including the old sign. Publish the new
// panel state before waking the window, even when the texture did not change.
fn change<T>(id: &str, update: impl FnOnce(&mut Runtime<Browser>) -> T) -> T {
    let mut r = RUNTIME.lock().unwrap();
    let before = r.panel_load(id);
    let result = update(&mut r);
    let changed = before != r.panel_load(id);
    drop(r);
    if changed {
        crate::web::repaint_requested();
    }
    result
}

pub(in crate::web) fn created(id: &str, token: u64, browser: Browser) -> Result<(), Browser> {
    change(id, |r| r.created(id, token, browser, Instant::now()))
}

pub(in crate::web) fn painted(id: &str, token: u64, software: bool) {
    let changed = RUNTIME.lock().unwrap().painted(id, token, Instant::now());
    if changed || software {
        crate::web::repaint_requested();
    }
}

pub(in crate::web) fn loaded(id: &str, incarnation: u64) {
    answered(id, incarnation);
    change(id, |r| r.loaded(id, incarnation, Instant::now()));
}

pub(in crate::web) fn navigating(id: &str, incarnation: u64, url: &str) {
    answered(id, incarnation);
    change(id, |r| r.navigating(id, incarnation, url, Instant::now()));
}
