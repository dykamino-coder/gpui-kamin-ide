//! Размер и масштаб вью: какие нужны панели и какие уже сказаны CEF.
//!
//! CEF перечитывает `view_rect` и `screen_info` в любом своём вызове, а
//! браузеру велят перечитать их отдельно: масштаб — только через
//! `notify_screen_info_changed`. Пока карта хранила один размер, `was_resized`
//! при пробуждении страницы успевал прочитать новый масштаб до уведомления о
//! нём: страница верстала себя заново, а кадра нового размера не было никогда —
//! в Zen чат оставался растянутым и не принимал клавиш. Поэтому CEF видит
//! только СКАЗАННОЕ, а сказанным размер становится в том же шаге потока CEF,
//! что и уведомление о нём ([`tell`]).

use cef::ImplBrowserHost;
use std::collections::{HashMap, HashSet};
use std::sync::{LazyLock, Mutex};

type ViewSize = (i32, i32, f32);

struct View {
    wanted: ViewSize,
    told: ViewSize,
}

/// Размер вью в ЛОГИЧЕСКИХ px (CEF сам умножает его на масштаб; физические
/// сверстали бы страницу шире панели) и масштаб экрана. Отдельно от браузеров:
/// карту читают `view_rect` и `screen_info` изнутри вызова CEF, когда мьютекс
/// браузеров может быть занят.
static SIZES: LazyLock<Mutex<HashMap<String, View>>> = LazyLock::new(Default::default);

/// «Танец на 1px» взведён: следующий `view_rect` отдаст высоту на пиксель
/// меньше — это сбрасывает залипший `hold_resize` внутри CEF.
static DANCE: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Default::default);

fn read<T>(id: &str, of: impl FnOnce(&View) -> T) -> Option<T> {
    SIZES.lock().ok()?.get(id).map(of)
}

/// Размер панели в логических px.
pub(crate) fn wanted_size(id: &str) -> Option<(i32, i32)> {
    read(id, |view| (view.wanted.0, view.wanted.1))
}

/// Масштаб экрана, на котором панель.
pub(crate) fn scale_of(id: &str) -> f32 {
    read(id, |view| view.wanted.2).unwrap_or(1.0)
}

/// Что отдаём CEF из `screen_info`: размер и масштаб, о которых ему сказано.
pub(crate) fn told(id: &str) -> ViewSize {
    read(id, |view| view.told).unwrap_or((1, 1, 1.0))
}

/// Прямоугольник вью, который отдаём CEF из `view_rect`. Никогда не нулевой:
/// на нулевом CEF валит ВЕСЬ процесс (`CHECK_GT(screenRect.width, 0)` в
/// `GetNewScreenInfosForUpdate`, крах 0x80000003 в libcef). Заменённый при
/// смене чата браузер (`current == false`) ещё получает ресайз, пока
/// закрывается: ему — прежний размер вью, а «танец на 1px» (`nudge`) остаётся
/// живому браузеру.
pub(crate) fn view_rect(id: &str, current: bool) -> (i32, i32) {
    let (w, h, _) = told(id);
    let dances = current && DANCE.lock().is_ok_and(|mut dance| dance.remove(id));
    (w, (h - i32::from(dances)).max(1))
}

pub(super) fn dance(id: &str) {
    if let Ok(mut dance) = DANCE.lock() {
        dance.insert(id.to_owned());
    }
}

/// Размер, с которым создаётся браузер: он прочитает его сам.
pub(crate) fn begin(id: &str, width: i32, height: i32, scale: f32) {
    let size = (width.max(1), height.max(1), scale);
    if let Ok(mut sizes) = SIZES.lock() {
        let (wanted, told) = (size, size);
        sizes.insert(id.to_owned(), View { wanted, told });
    }
}

/// Запомнить желаемый размер и масштаб. `true` — что-то изменилось.
pub(super) fn set_wanted(id: &str, width: i32, height: i32, scale: f32) -> bool {
    let next = (width.max(1), height.max(1), scale);
    let changed = SIZES.lock().ok().and_then(|mut sizes| {
        let view = sizes.get_mut(id)?;
        Some(std::mem::replace(&mut view.wanted, next) != next)
    });
    if changed.is_none() {
        begin(id, width, height, scale);
    }
    changed.unwrap_or(true)
}

/// Желаемое становится сказанным. `true` — вместе с масштабом.
fn take(id: &str) -> bool {
    SIZES.lock().is_ok_and(|mut sizes| {
        sizes.get_mut(id).is_some_and(|view| {
            let before = std::mem::replace(&mut view.told, view.wanted);
            before.2 != view.told.2
        })
    })
}

/// Сказать браузеру размер панели, а если сменился масштаб — и его.
/// Только с потока CEF: уведомление и чтение размера не должны разойтись.
pub(crate) fn tell(id: &str, host: &cef::BrowserHost) {
    if take(id) {
        host.notify_screen_info_changed();
    }
    host.was_resized();
}

pub(super) fn forget(id: &str) {
    SIZES.lock().unwrap().remove(id);
    DANCE.lock().unwrap().remove(id);
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A browser replaced on a chat switch still gets resize callbacks while it
    /// closes. A zero rect there aborts the whole process inside CEF
    /// (`CHECK_GT(screenRect.width, 0)` in `GetNewScreenInfosForUpdate`).
    #[test]
    fn a_replaced_browser_still_gets_a_non_zero_rect() {
        let id = "browser-size-replaced-view";
        assert_eq!(view_rect(id, false), (1, 1), "unsized replaced view");
        set_wanted(id, 480, 300, 1.25);
        dance(id);
        assert_eq!(
            view_rect(id, false),
            (480, 300),
            "replaced view keeps its size and leaves the dance to the live one"
        );
        assert_eq!(view_rect(id, true), (480, 299));
        assert_eq!(view_rect(id, true), (480, 300));
        forget(id);
    }

    /// A page that wakes is resized before its new scale is told. What it reads
    /// then has to be the old size and the old scale, both.
    #[test]
    fn a_page_reads_a_new_size_and_scale_only_once_they_are_told() {
        let id = "browser-size-told";
        begin(id, 457, 378, 1.875);
        assert!(set_wanted(id, 646, 446, 1.25));
        assert!(!set_wanted(id, 646, 446, 1.25));
        assert_eq!((view_rect(id, true), told(id).2), ((457, 378), 1.875));
        assert_eq!((wanted_size(id), scale_of(id)), (Some((646, 446)), 1.25));
        assert!(take(id), "the scale is told with the size");
        assert_eq!((view_rect(id, true), told(id).2), ((646, 446), 1.25));
        set_wanted(id, 640, 440, 1.25);
        assert!(!take(id), "a size alone needs no word of the scale");
        forget(id);
    }
}
