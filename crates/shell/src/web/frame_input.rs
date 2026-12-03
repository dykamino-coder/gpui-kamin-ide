//! Позиционный ввод принадлежит геометрии показанного кадра. Пока viewport,
//! запрос CEF и кадр расходятся, ввод ждёт согласованного кадра. Уже отправленная
//! работа повторно проверяет поколение на потоке CEF.

use cef::{ImplBrowser, ImplBrowserHost};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

#[derive(Default)]
struct Geometry {
    revision: u64,
    request: Option<(i32, i32, u32)>,
    shown: Option<(i32, i32, u32)>,
    pending: Vec<Action>,
    cancelled: bool,
    deadline: Option<Instant>,
}
type Action = Box<dyn FnOnce(&cef::BrowserHost) + Send>;
const MAX_PENDING: usize = 128;
pub(super) const MAX_WAIT: Duration = Duration::from_millis(100);
pub(super) static DROPPED: AtomicU64 = AtomicU64::new(0);
static VIEWS: LazyLock<Mutex<HashMap<String, Geometry>>> = LazyLock::new(Default::default);
static REVISION: AtomicU64 = AtomicU64::new(1);

pub(super) fn requested(id: &str, width: i32, height: i32, scale: f32) {
    let mut views = VIEWS.lock().unwrap();
    let view = views.entry(id.into()).or_default();
    let request = Some((width, height, scale.to_bits()));
    if view.request != request {
        view.revision = REVISION.fetch_add(1, Ordering::Relaxed);
        view.request = request;
        view.shown = None;
        if !view.pending.is_empty() {
            // Координаты отложенной серии принадлежат прежнему viewport.
            cancel(id, view, "viewport-changed");
        }
    }
}

pub(super) fn painted(id: &str, frame: Option<(i32, i32)>, viewport: (i32, i32), scale: f32) {
    let mut views = VIEWS.lock().unwrap();
    let view = views.entry(id.into()).or_default();
    let shown = view.request.filter(|&(w, h, s)| {
        let asked = (
            (w as f32 * scale).round() as i32,
            (h as f32 * scale).round() as i32,
        );
        s == scale.to_bits() && frame == Some(asked) && asked == viewport
    });
    if view.shown != shown {
        view.revision = REVISION.fetch_add(1, Ordering::Relaxed);
        view.shown = shown;
    }
    let revision = view.shown.map(|_| view.revision);
    let pending = revision.map(|_| {
        view.cancelled = false;
        (std::mem::take(&mut view.pending), view.deadline.take())
    });
    drop(views);
    if let Some((pending, deadline)) = pending {
        for action in pending {
            dispatch(id, revision.unwrap(), deadline, action);
        }
    }
}

pub(super) fn token(id: &str) -> Option<u64> {
    let views = VIEWS.lock().ok()?;
    let view = views.get(id)?;
    view.shown.map(|_| view.revision)
}

pub(super) fn on_pointer(id: &str, action: impl FnOnce(&cef::BrowserHost) + Send + 'static) {
    let mut views = VIEWS.lock().unwrap();
    let Some(view) = views.get_mut(id) else {
        record_drop(id, "unknown-view", 1);
        return;
    };
    if view.shown.is_none() {
        if view
            .deadline
            .is_some_and(|deadline| Instant::now() >= deadline)
        {
            cancel(id, view, "frame-timeout");
        }
        // При перегрузке отменяется вся серия, а не отдельное отпускание мыши.
        if view.pending.len() == MAX_PENDING {
            cancel(id, view, "queue-overflow");
        }
        if view.cancelled {
            record_drop(id, "cancelled-series", 1);
        } else {
            if view.deadline.is_none() {
                let deadline = Instant::now() + MAX_WAIT;
                view.deadline = Some(deadline);
                #[cfg(not(test))]
                {
                    let id = id.to_string();
                    super::frame_input_timer::schedule(deadline, move || {
                        expire(&id, deadline, Instant::now());
                    });
                }
            }
            view.pending.push(Box::new(action));
        }
        return;
    }
    let revision = view.revision;
    drop(views);
    dispatch(id, revision, None, Box::new(action));
}

fn dispatch(id: &str, revision: u64, deadline: Option<Instant>, action: Action) {
    if deadline.is_some_and(|deadline| Instant::now() >= deadline) {
        record_drop(id, "frame-timeout", 1);
        super::input::on_browser(id, |host| host.send_capture_lost_event());
        return;
    }
    let view_id = id.to_string();
    super::input::run_on_cef(move || {
        let Some(host) = super::browsers::handle(&view_id).and_then(|browser| browser.host())
        else {
            record_drop(&view_id, "browser-unavailable", 1);
            return;
        };
        if token(&view_id) == Some(revision)
            && deadline.is_none_or(|deadline| Instant::now() < deadline)
        {
            action(&host);
        } else {
            record_drop(&view_id, "cef-frame-invalidated-or-expired", 1);
            host.send_capture_lost_event();
        }
    });
}

pub(super) fn forget(id: &str) {
    if let Some(mut view) = VIEWS.lock().unwrap().remove(id) {
        cancel(id, &mut view, "view-destroyed");
    }
}

fn record_drop(id: &str, reason: &str, count: usize) {
    if count == 0 {
        return;
    }
    let total = DROPPED.fetch_add(count as u64, Ordering::Relaxed) + count as u64;
    super::diag_sink::emit_line(format!(
        "[wv:input-drop] view={} reason={reason} count={count} total={total}",
        serde_json::json!(id)
    ));
}

fn cancel(id: &str, view: &mut Geometry, reason: &str) {
    record_drop(id, reason, view.pending.len());
    if !view.pending.is_empty() {
        super::input::on_browser(id, |host| host.send_capture_lost_event());
    }
    view.pending.clear();
    view.cancelled = true;
    view.deadline = None;
}

pub(super) fn expire(id: &str, deadline: Instant, now: Instant) {
    let mut views = VIEWS.lock().unwrap();
    if let Some(view) = views.get_mut(id)
        && view.deadline == Some(deadline)
        && now >= deadline
    {
        cancel(id, view, "frame-timeout");
    }
}

#[cfg(test)]
pub(super) fn deadline(id: &str) -> Option<Instant> {
    VIEWS.lock().unwrap().get(id).and_then(|view| view.deadline)
}
