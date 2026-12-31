//! Ввод в веб-вью: мышь, колесо, фокус (Ф3).
//!
//! Координаты приходят от gpui в ЛОГИЧЕСКИХ пикселях окна; вычитаем начало
//! элемента и отдаём CEF как есть — вью мы тоже завели в логическом размере,
//! физический растр Chromium делает сам.

use cef::{ImplBrowser, ImplBrowserHost, MouseButtonType, MouseEvent};

/// Модификаторы CEF (`cef_event_flags_t`), нужные для кликов и колеса.
pub(super) const FLAG_SHIFT: u32 = 1 << 1;
pub(super) const FLAG_CTRL: u32 = 1 << 2;
const FLAG_ALT: u32 = 1 << 3;
const FLAG_LEFT_DOWN: u32 = 1 << 4;
const FLAG_MIDDLE_DOWN: u32 = 1 << 5;
const FLAG_RIGHT_DOWN: u32 = 1 << 6;
pub(super) const FLAG_ALT_GR: u32 = 1 << 12;

/// Пересчёт модификаторов gpui → CEF.
pub(crate) fn modifiers(m: &gpui::Modifiers, held: Option<gpui::MouseButton>) -> u32 {
    let mut flags = 0;
    if m.shift {
        flags |= FLAG_SHIFT;
    }
    if m.control {
        flags |= FLAG_CTRL;
    }
    if m.alt {
        flags |= FLAG_ALT;
    }
    match held {
        Some(gpui::MouseButton::Left) => flags |= FLAG_LEFT_DOWN,
        Some(gpui::MouseButton::Middle) => flags |= FLAG_MIDDLE_DOWN,
        Some(gpui::MouseButton::Right) => flags |= FLAG_RIGHT_DOWN,
        _ => {}
    }
    flags
}

fn button(b: gpui::MouseButton) -> Option<MouseButtonType> {
    Some(match b {
        gpui::MouseButton::Left => {
            MouseButtonType::from(cef::sys::cef_mouse_button_type_t::MBT_LEFT)
        }
        gpui::MouseButton::Middle => {
            MouseButtonType::from(cef::sys::cef_mouse_button_type_t::MBT_MIDDLE)
        }
        gpui::MouseButton::Right => {
            MouseButtonType::from(cef::sys::cef_mouse_button_type_t::MBT_RIGHT)
        }
        _ => return None,
    })
}

/// Выполнить действие над браузером НА ЕГО ПОТОКЕ.
///
/// Методы `BrowserHost` живут на UI-потоке CEF. Вызов их прямо из обработчика
/// gpui (другой поток) валил приложение без паники при первом же клике —
/// поэтому работу отдаём задачей через `post_task`.
/// Работа, которую надо выполнить на потоке CEF.
type Job = Box<dyn FnOnce() + Send>;

#[cfg(test)]
#[path = "cef_test_dispatch.rs"]
pub(super) mod test_dispatch;

pub(crate) fn on_browser(id: &str, f: impl FnOnce(&cef::BrowserHost) + Send + 'static) {
    let Some(token) = super::browsers::token(id) else {
        return;
    };
    on_page(id, token, f);
}

/// The same for this one browser, not for one that has taken its place.
pub(super) fn on_page(id: &str, token: u64, f: impl FnOnce(&cef::BrowserHost) + Send + 'static) {
    let id = id.to_string();
    run_on_cef(move || with_host(&id, token, f));
}

/// То же, но уже на потоке CEF.
pub(super) fn with_host(id: &str, token: u64, f: impl FnOnce(&cef::BrowserHost)) {
    if let Some(browser) = super::browsers::handle_current(id, token)
        && let Some(host) = browser.host()
    {
        f(&host);
    }
}

/// Выполнить произвольную работу на UI-потоке CEF (методы Browser/BrowserHost
/// живут только там).
pub(crate) fn run_on_cef(f: impl FnOnce() + Send + 'static) {
    run_on_cef_after(std::time::Duration::ZERO, f);
}

pub(super) fn run_on_cef_after(
    wait: std::time::Duration,
    f: impl FnOnce() + Send + 'static,
) -> bool {
    use cef::{ImplTask, Task, ThreadId, WrapTask, rc::*};

    #[cfg(test)]
    if test_dispatch::intercept() {
        return true;
    }

    let job = std::sync::Mutex::new(Some(Box::new(f) as Box<dyn FnOnce() + Send>));

    cef::wrap_task! {
        struct HostTask {
            job: std::sync::Arc<std::sync::Mutex<Option<Job>>>,
        }
        impl Task {
            fn execute(&self) {
                if let Ok(mut slot) = self.job.lock()
                    && let Some(job) = slot.take()
                {
                    job();
                }
            }
        }
    }

    let mut task = HostTask::new(std::sync::Arc::new(job));
    let thread = ThreadId::from(cef::sys::cef_thread_id_t::TID_UI);
    if wait.is_zero() {
        cef::post_task(thread, Some(&mut task)) == 1
    } else {
        cef::post_delayed_task(thread, Some(&mut task), wait.as_millis() as i64) == 1
    }
}

/// Клик: `up = false` — нажатие, `true` — отпускание.
pub(crate) fn click(
    id: &str,
    x: f32,
    y: f32,
    b: gpui::MouseButton,
    up: bool,
    clicks: i32,
    mods: u32,
) {
    let Some(kind) = button(b) else { return };
    if super::held::drops_click(id, up) {
        return;
    }
    let event = MouseEvent {
        x: x.round() as i32,
        y: y.round() as i32,
        modifiers: mods,
    };
    let clicks = clicks.max(1);
    on_browser(id, move |host| {
        host.send_mouse_click_event(Some(&event), kind, up as i32, clicks);
    });
}

/// Одно движение мыши, как есть (стенд). Живую мышь ведёт `web/pointer.rs`.
#[cfg(feature = "probe")]
pub(crate) fn mouse_move(id: &str, x: f32, y: f32, mods: u32, leave: bool) {
    let event = MouseEvent {
        x: x.round() as i32,
        y: y.round() as i32,
        modifiers: mods,
    };
    on_browser(id, move |host| {
        host.send_mouse_move_event(Some(&event), leave as i32);
    });
}

/// Колесо. Знак и величина — как у gpui, CEF ждёт «пиксели прокрутки».
pub(crate) fn wheel(id: &str, x: f32, y: f32, dx: f32, dy: f32, mods: u32) {
    super::frame_rhythm::input("input/wheel"); // прокрутка — кадры без ожидания слота
    let event = MouseEvent {
        x: x.round() as i32,
        y: y.round() as i32,
        modifiers: mods,
    };
    let (dx, dy) = (dx.round() as i32, dy.round() as i32);
    on_browser(id, move |host| {
        host.send_mouse_wheel_event(Some(&event), dx, dy);
    });
}

/// Фокус клавиатуры у вью.
pub(crate) fn set_focus(id: &str, focus: bool) {
    if !focus {
        super::page_frame::blur(id);
    }
    on_browser(id, move |host| host.set_focus(focus as i32));
}

// Кто владеет фокусом между вью и окном — `web/focus.rs`.
