//! Позиционный ввод принадлежит геометрии показанного кадра. Пока viewport,
//! запрос CEF и кадр расходятся, ввод ждёт согласованного кадра. Уже отправленная
//! работа повторно проверяет поколение на потоке CEF.

use cef::ImplBrowserHost;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{LazyLock, Mutex};

#[derive(Default)]
struct Geometry {
    revision: u64,
    request: Option<(i32, i32, u32)>,
    shown: Option<(i32, i32, u32)>,
    pending: Vec<Action>,
    cancelled: bool,
}
type Action = Box<dyn FnOnce(&cef::BrowserHost) + Send>;
const MAX_PENDING: usize = 128;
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
            view.pending.clear();
            view.cancelled = true;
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
        (
            std::mem::take(&mut view.pending),
            std::mem::take(&mut view.cancelled),
        )
    });
    drop(views);
    if let Some((pending, cancelled)) = pending {
        if cancelled {
            super::input::on_browser(id, |host| host.send_capture_lost_event());
        }
        for action in pending {
            dispatch(id, revision.unwrap(), action);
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
        return;
    };
    if view.shown.is_none() {
        // При перегрузке отменяется вся серия, а не отдельное отпускание мыши.
        if view.pending.len() == MAX_PENDING {
            view.pending.clear();
            view.cancelled = true;
        }
        if !view.cancelled {
            view.pending.push(Box::new(action));
        }
        return;
    }
    let revision = view.revision;
    drop(views);
    dispatch(id, revision, Box::new(action));
}

fn dispatch(id: &str, revision: u64, action: Action) {
    let view_id = id.to_string();
    super::input::on_browser(id, move |host| {
        if token(&view_id) == Some(revision) {
            action(host);
        } else {
            host.send_capture_lost_event();
        }
    });
}

pub(super) fn forget(id: &str) {
    VIEWS.lock().unwrap().remove(id);
}
