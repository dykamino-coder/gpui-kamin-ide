//! Фокус клавиатуры между веб-вью и окном приложения.
//!
//! Offscreen-браузер не видит, активно ли окно: фокус он теряет, только когда
//! ему сказали `set_focus(false)`. Без этого каретка в поле ввода мигала и
//! при свёрнутом или неактивном окне, и каждое мигание — два кадра страницы в
//! секунду, каждый из которых перерисовывал окно целиком.
//! Chromium в своём окне делает так же: окно ушло из фокуса — виджет страницы
//! теряет фокус и каретка останавливается, вернулось — фокус возвращается тому
//! же вью.

pub(crate) mod held;
mod window;

pub(crate) use window::{give_back_keys, keep_page_keys, own_keys, own_text};

use std::sync::Mutex;

/// Владелец сохраняется при деактивации; эффективный фокус зависит от окна.
#[derive(Default)]
struct FocusState {
    owner: Option<String>,
    active: bool,
}

impl FocusState {
    fn owns_focus(&self, id: &str) -> bool {
        self.active && self.owner.as_deref() == Some(id)
    }

    fn request(&mut self, id: &str) -> (Option<String>, bool) {
        (self.owner.replace(id.to_string()), self.active)
    }

    fn activate(&mut self, active: bool, live: impl Fn(&str) -> bool) -> Option<String> {
        self.active = active;
        if !active {
            return None;
        }
        self.owner = restorable(self.owner.take(), live);
        self.owner.clone()
    }
}

static FOCUSED: Mutex<FocusState> = Mutex::new(FocusState {
    owner: None,
    active: false,
});

pub(super) fn owner() -> Option<String> {
    FOCUSED.lock().ok()?.owner.clone()
}

/// Новый браузер наследует состояние окна, даже если пропустил deactivate.
pub(crate) fn owns_focus(id: &str) -> bool {
    FOCUSED.lock().is_ok_and(|f| f.owns_focus(id))
}

/// Отдать фокус вью, забрав его у прежнего: без явного `set_focus(false)`
/// каретка в прежнем вью продолжала мигать и ловить ввод.
pub(crate) fn focus_view(id: &str) {
    let (prev, active) = FOCUSED
        .lock()
        .map(|mut f| f.request(id))
        .unwrap_or((None, false));
    if let Some(prev) = prev
        && prev != id
    {
        super::input::set_focus(&prev, false);
    }
    super::input::set_focus(id, active);
}

/// Клик мимо всех вью: забрать фокус у последнего (клик в наш интерфейс).
pub(crate) fn blur_all() {
    let prev = FOCUSED.lock().ok().and_then(|mut f| f.owner.take());
    if let Some(prev) = prev {
        super::input::set_focus(&prev, false);
    }
}

/// No page has the keyboard.
pub(crate) fn nobody() -> bool {
    FOCUSED.lock().is_ok_and(|f| f.owner.is_none())
}

/// Клик мимо всех веб-вью: забрать у страницы фокус клавиатуры, иначе каретка
/// в ней продолжает мигать и ловить ввод, когда пользователь ушёл в наш UI.
pub(crate) fn blur_if_outside(x: f32, y: f32) {
    if !super::element::hit_any_view(x, y) {
        blur_all();
    }
}

/// Окно стало активным или перестало им быть. Владелец фокуса не меняется:
/// вернувшись в окно, пользователь продолжает в том же поле.
///
/// Уходя, гасим ВСЕ браузеры, а не только владельца: offscreen-браузер CEF
/// с рождения считает себя в фокусе, и до первого клика по вью владельца нет,
/// а каретка в поле чата уже мигает.
pub(crate) fn window_active(active: bool) {
    // WM_ACTIVATE can remain active on a non-input desktop. Only the real
    // foreground process can receive keyboard input, including after a switch.
    #[cfg(windows)]
    let active = active && foreground_is_ours();
    let Some(owner) = FOCUSED.lock().ok().and_then(|mut f| {
        if f.active == active {
            return None;
        }
        Some(f.activate(active, |id| {
            super::visibility::is_visible(id) && super::browsers::exists(id)
        }))
    }) else {
        return;
    };
    if active {
        // Владелец, ушедший с экрана по раскладке, фокус обратно не получает
        // (H35); свёрнутость окна тут ни при чём — она не меняет раскладку.
        if let Some(id) = owner {
            super::input::set_focus(&id, true);
        }
        return;
    }
    for id in super::browsers::ids() {
        super::input::set_focus(&id, false);
    }
}

static ASSUMED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// A test window on a hidden desktop is never the foreground one.
pub(super) fn assume_foreground() {
    ASSUMED.store(true, std::sync::atomic::Ordering::Relaxed);
    window_active(true);
}

#[cfg(windows)]
fn foreground_is_ours() -> bool {
    if ASSUMED.load(std::sync::atomic::Ordering::Relaxed) {
        return true;
    }
    use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};
    let mut pid = 0;
    // These APIs only inspect the foreground HWND; they never activate it.
    unsafe { GetWindowThreadProcessId(GetForegroundWindow(), Some(&mut pid)) };
    pid == std::process::id()
}

/// Вью уснуло (ушло с экрана): если фокус был у него — забрать, иначе
/// каретка невидимой страницы продолжает ловить ввод (H35).
pub(crate) fn release_hidden(id: &str) {
    let released = FOCUSED
        .lock()
        .map(|mut f| {
            let owned = f.owner.as_deref() == Some(id);
            if owned {
                f.owner = None;
            }
            owned
        })
        .unwrap_or(false);
    if released {
        super::input::set_focus(id, false);
    }
}

/// Владелец фокуса, которому его можно вернуть: только живое вью на экране.
fn restorable(owner: Option<String>, live: impl Fn(&str) -> bool) -> Option<String> {
    owner.filter(|id| live(id))
}

#[cfg(test)]
mod tests {
    use super::FocusState;

    #[test]
    fn inactive_window_remembers_requests_without_granting_browser_focus() {
        let mut focus = FocusState::default();
        assert!(!focus.owns_focus("chat"));
        assert_eq!(focus.request("chat"), (None, false));
        assert!(!focus.owns_focus("chat"));
        assert_eq!(focus.activate(true, |_| true).as_deref(), Some("chat"));
        assert!(focus.owns_focus("chat"));
        assert_eq!(focus.activate(false, |_| true), None);
        assert!(!focus.owns_focus("chat"));
        assert_eq!(focus.request("tools"), (Some("chat".into()), false));
        assert!(!focus.owns_focus("tools"));
        assert_eq!(focus.activate(true, |_| true).as_deref(), Some("tools"));
        assert!(!focus.owns_focus("chat"));
        assert!(focus.owns_focus("tools"));
    }

    #[test]
    fn reactivation_discards_an_owner_that_was_hidden_or_destroyed() {
        let mut focus = FocusState::default();
        focus.request("chat");
        assert_eq!(focus.activate(true, |_| false), None);
        assert_eq!(focus.activate(true, |_| true), None);
        assert!(!focus.owns_focus("chat"));
    }

    #[test]
    fn host_audit_h35_focus_returns_only_to_a_view_still_on_screen() {
        let owner = Some("chat".to_string());
        assert_eq!(super::restorable(owner.clone(), |_| true), owner);
        assert_eq!(super::restorable(owner, |_| false), None);
    }
}
