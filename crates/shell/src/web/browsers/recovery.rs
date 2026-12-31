//! Recover failed CEF instances without expecting paints from a sleeping view.
use super::{RUNTIME, accelerated, close_handle, forget_rendering, ids, token};
use crate::web::{self, runtime::Phase};
use std::time::Instant;

#[derive(Clone, Copy, Debug)]
pub(in crate::web) enum Failure {
    Creation,
    RendererExit,
    Deadline,
    BlankFrame,
    /// Its frames are textures of another adapter (`open_shared`).
    ForeignFrame,
}

pub(in crate::web) fn failed(id: &str, token: u64, reason: Failure) {
    let (browser, phase, js, frame) = {
        let mut r = RUNTIME.lock().unwrap();
        if !r.current(id, token) {
            return;
        }
        let e = &r.entries[id];
        let (phase, js, frame) = (e.phase, e.js, e.frame);
        let now = Instant::now();
        // Между обходом и захватом замка мог прийти первый кадр
        // или начаться новая навигация того же экземпляра.
        if matches!(reason, Failure::Deadline)
            && (phase == Phase::Ready
                || now.saturating_duration_since(e.started) < web::runtime::DEADLINE)
        {
            return;
        }
        // A crashed renderer cannot say goodbye. Queue the same notice as a
        // normal close, for this owner and before another instance can load.
        // The host restores visibility when the replacement speaks.
        if !e.external && e.browser.is_some() {
            crate::host::webview_page::closing_for(id, &e.owner);
        }
        let browser = r.failure(id, token, now);
        forget_rendering(id);
        (browser, phase, js, frame)
    };
    let chat = id == crate::host::webview_documents::CHAT_VIEW_ID;
    web::diag_sink::emit_line(format!(
        "[webview] failure={reason:?} chat={chat} phase={phase:?} js={js} frame={frame}"
    ));
    close_handle(browser);
    web::repaint_requested();
}

pub(in crate::web) fn watchdog() {
    let sleeping = web::visibility::sleeping();
    let overdue = {
        let mut r = RUNTIME.lock().unwrap();
        let now = Instant::now();
        r.defer_sleeping(&sleeping, now);
        for (id, entry) in &r.entries {
            if entry.phase == Phase::Loading && sleeping.contains(id) {
                continue;
            }
            if matches!(entry.phase, Phase::Requested | Phase::Loading) {
                web::respawn::RECOVERY.at(entry.started + web::runtime::DEADLINE);
            } else if entry.phase == Phase::Retry && entry.retry_at > now {
                web::respawn::RECOVERY.at(entry.retry_at);
            }
        }
        r.overdue(now)
    };
    for (id, token) in overdue {
        failed(&id, token, Failure::Deadline);
    }
    if RUNTIME
        .lock()
        .unwrap()
        .entries
        .values()
        .any(|e| e.phase == Phase::Retry && e.retry_due(Instant::now()))
    {
        web::repaint_requested();
    }
    for id in ids() {
        if !sleeping.contains(&id)
            && let Some(token) = token(&id)
            && accelerated(&id)
            && web::blank_probe::is_blank(&id)
        {
            failed(&id, token, Failure::BlankFrame);
        }
    }
}
