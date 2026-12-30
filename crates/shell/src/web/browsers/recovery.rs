//! Recover failed CEF instances without expecting paints from a sleeping view.
use super::{RUNTIME, accelerated, close_handle, forget_rendering, ids, token};
use crate::web::{self, runtime::Phase};
use std::time::Instant;

#[derive(Clone, Copy, Debug)]
pub(in crate::web) enum Failure {
    Creation,
    RendererExit,
    Deadline,
    /// The process of the pages has not answered.
    NoProcess,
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
        if matches!(reason, Failure::Deadline) && e.end().is_none_or(|end| now < end) {
            return;
        }
        let browser = if matches!(reason, Failure::NoProcess) {
            r.ask_anew(id, token, now)
        } else {
            r.failure(id, token, now)
        };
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
    let (stuck, overdue) = {
        let mut r = RUNTIME.lock().unwrap();
        let now = Instant::now();
        r.defer_sleeping(&sleeping, now);
        for (id, entry) in &r.entries {
            if entry.phase == Phase::Loading && sleeping.contains(id) {
                continue;
            }
            if let Some(end) = entry.end() {
                web::respawn::RECOVERY.at(end);
            } else if matches!(entry.phase, Phase::Retry | Phase::Failed) && entry.retry_at > now {
                web::respawn::RECOVERY.at(entry.retry_at);
            }
        }
        (r.stuck(&sleeping, now), r.overdue(now))
    };
    for (id, token) in stuck {
        failed(&id, token, Failure::NoProcess);
    }
    for (id, token) in overdue {
        failed(&id, token, Failure::Deadline);
    }
    if RUNTIME
        .lock()
        .unwrap()
        .entries
        .values()
        .any(|e| e.retry_due(Instant::now()))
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
