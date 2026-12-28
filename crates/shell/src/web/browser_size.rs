//! Размер экземпляра CEF; вызовы CEF выполняются только после освобождения реестра.
use cef::{ImplBrowserHost, PaintElementType};
use std::collections::{HashMap, HashSet};
use std::sync::{LazyLock, Mutex};
type ViewSize = (i32, i32, f32);

/// Размер вью в ЛОГИЧЕСКИХ px (CEF сам умножает его на масштаб; физические
/// сверстали бы страницу шире панели) и масштаб экрана. Отдельно от браузеров:
/// карту читают `view_rect` и `screen_info` изнутри вызова CEF, когда мьютекс
/// браузеров может быть занят.
static SIZES: LazyLock<Mutex<HashMap<String, ViewSize>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// Размер вью в логических px (это читает `view_rect`).
pub(crate) fn wanted_size(id: &str) -> Option<(i32, i32)> {
    SIZES.lock().ok()?.get(id).map(|(w, h, _)| (*w, *h))
}

/// Прямоугольник вью, который отдаём CEF из `view_rect`. Никогда не нулевой:
/// на нулевом CEF валит ВЕСЬ процесс (`CHECK_GT(screenRect.width, 0)` в
/// `GetNewScreenInfosForUpdate`, крах 0x80000003 в libcef). Заменённый при
/// смене чата браузер (`current == false`) ещё получает ресайз, пока
/// закрывается: ему — прежний размер вью, а «танец на 1px» (`nudge`) остаётся
/// живому браузеру.
pub(crate) fn view_rect(id: &str, current: bool) -> (i32, i32) {
    let (w, h) = wanted_size(id).unwrap_or((1, 1));
    let h = if current && take_dance(id) { h - 1 } else { h };
    (w.max(1), h.max(1))
}

/// Масштаб экрана для вью (это читает `screen_info`).
pub(crate) fn scale_of(id: &str) -> f32 {
    SIZES
        .lock()
        .ok()
        .and_then(|m| m.get(id).map(|(_, _, s)| *s))
        .unwrap_or(1.0)
}

/// Запомнить желаемый размер и масштаб. `true` — что-то изменилось.
pub(super) fn set_wanted(id: &str, width: i32, height: i32, scale: f32) -> bool {
    let (w, h) = (width.max(1), height.max(1));
    let Ok(mut sizes) = SIZES.lock() else {
        return false;
    };
    let next = (w, h, scale);
    if sizes.get(id).is_some_and(|cur| *cur == next) {
        return false;
    }
    sizes.insert(id.to_string(), next);
    true
}

/// След подталкиваний вью: (начало серии, последнее подталкивание).
/// Серия рвётся, когда подталкиваний не было дольше 100 мс.
static NUDGES: LazyLock<Mutex<HashMap<String, (std::time::Instant, std::time::Instant)>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// «Танец на 1px» взведён: следующий `view_rect` отдаст высоту на пиксель
/// меньше — это сбрасывает залипший `hold_resize` внутри CEF.
static DANCE: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(|| Mutex::new(HashSet::new()));

/// Съесть флаг танца (зовёт `view_rect`).
pub(crate) fn take_dance(id: &str) -> bool {
    DANCE.lock().map(|mut d| d.remove(id)).unwrap_or(false)
}

/// Повторить запрос кадра нужного размера.
///
/// Chromium рисует по изменениям, и один запрос иногда пропадает на быстром
/// драге: панель остаётся с кадром прежнего размера (ловится стендом
/// `scripts/check_web_resize.py`). Дёргаем только при реальном расхождении.
///
/// Если расхождение живёт дольше [`STUCK_AFTER`] — это залипший `hold_resize`
/// CEF (известный баг cefsharp#4953: после серии `WasResized` с несовпадающими
/// кадрами новые вызовы игнорируются). Обход оттуда же — «танец на 1px»: один
/// `view_rect` отвечает высотой на пиксель меньше, следующий — настоящей, и
/// цепочка ресайза заводится заново.
pub(crate) fn nudge(id: &str) {
    let dance = {
        let now = std::time::Instant::now();
        let Ok(mut map) = NUDGES.lock() else {
            return;
        };
        let entry = map
            .entry(id.to_string())
            .or_insert((now, now - std::time::Duration::from_secs(1)));
        // Пауза в подталкиваниях — расхождение успевало сходиться; новая серия.
        if now.duration_since(entry.1) > std::time::Duration::from_millis(100) {
            entry.0 = now;
        }
        let stuck = now.duration_since(entry.0) >= STUCK_AFTER;
        entry.1 = now;
        if stuck {
            entry.0 = now;
            if let Ok(mut d) = DANCE.lock() {
                d.insert(id.to_string());
            }
        }
        stuck
    };
    super::input::on_browser(id, move |host| {
        host.was_resized();
        if dance {
            // Второй вызов — уже с настоящим размером (флаг съел первый).
            host.was_resized();
        }
        // Одного `was_resized` мало: Chromium пересчитывает раскладку, но на
        // статичной странице кадр не шлёт — панель остаётся с прежним.
        host.invalidate(PaintElementType::from(
            cef::sys::cef_paint_element_type_t::PET_VIEW,
        ));
    });
}

/// Every page sends its picture again.
pub(super) fn ask_for_frames() {
    for id in super::browsers::ids() {
        super::input::on_browser(&id, |host| {
            host.invalidate(PaintElementType::from(
                cef::sys::cef_paint_element_type_t::PET_VIEW,
            ));
        });
    }
}

/// Вью, которым CEF ещё не сказали новый размер, и когда сказали в прошлый раз.
static PENDING: LazyLock<Mutex<HashMap<String, (bool, std::time::Instant)>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// Как часто вообще беспокоим CEF ресайзом. Каждый кадр нельзя: у CEF есть
/// баг залипания (`hold_resize`) — при потоке `WasResized` с несовпадающими
/// кадрами дальнейшие вызовы игнорируются (issue cefsharp#4953; мы ловили
/// «просили 480, он спросил 638 и замер»). 33 мс — два кадра дисплея:
/// быстрее прежних 50 мс, но всё ещё серия, а не поток.
const RESIZE_EVERY: std::time::Duration = std::time::Duration::from_millis(33);

/// Если размер завис дольше этого — применяем «танец на 1px» (см. [`nudge`]).
const STUCK_AFTER: std::time::Duration = std::time::Duration::from_millis(250);

/// Состояние запроса размера вью: (ждёт отправки, когда отправлен).
pub(crate) fn resize_pending(id: &str) -> Option<(bool, std::time::Instant)> {
    PENDING.lock().ok()?.get(id).copied()
}

/// Сообщить браузеру новый размер. Зовётся КАЖДЫЙ кадр из отрисовки панели:
/// сначала запоминаем цель, потом, не чаще `RESIZE_EVERY`, говорим CEF.
/// Досылка гарантирована: флаг снимается только после отправки, а звать нас
/// продолжают каждый кадр. Под драгом размер квантуется (`frame_size`).
pub(crate) fn resize(id: &str, width: i32, height: i32, scale: f32) {
    let (width, height) = super::frame_size::for_drag(width, height);
    // Смена МАСШТАБА (не размера) — DPI доехал позже создания браузера
    // (загрузка под RDP): одного was_resized мало, CEF перечитывает scale
    // только по notify_screen_info_changed. Без него страница жила в чужом
    // масштабе до случайного пересоздания («вебвью вдвое меньше», прод).
    // Уведомление — строго ПОСЛЕ set_wanted: колбэк screen_info читает SIZES.
    let scale_changed = wanted_size(id).is_some() && scale_of(id) != scale;
    let changed = set_wanted(id, width, height, scale);
    if scale_changed {
        // Вне дебаунса ниже: его «отложили» съел бы одноразовый флаг — на
        // следующем вызове scale_of уже новый и уведомление не ушло бы никогда.
        //
        // Если браузер ещё STARTING, `on_browser` МОЛЧА теряет задачу — CEF
        // остаётся в старом scale навсегда, и все кадры приходят в чужом
        // физическом размере («вебвью вдвое меньше», вечный big_mismatch).
        // Ставим флаг и досылаем после создания (`on_after_created`).
        if super::browsers::handle(id).is_some() {
            super::input::on_browser(id, |host| {
                host.notify_screen_info_changed();
                host.was_resized();
            });
        } else {
            super::browsers::pending_scale(id);
        }
    }
    if changed && let Ok(mut pending) = PENDING.lock() {
        {
            pending
                .entry(id.to_string())
                .and_modify(|(dirty, _)| *dirty = true)
                .or_insert((true, std::time::Instant::now() - RESIZE_EVERY));
        }
    }
    let send = match PENDING.lock() {
        Ok(mut pending) => match pending.get_mut(id) {
            Some((dirty, at)) if *dirty && at.elapsed() >= RESIZE_EVERY => {
                *dirty = false;
                *at = std::time::Instant::now();
                true
            }
            _ => false,
        },
        Err(_) => false,
    };
    if !send {
        // Отложили — значит нужен ЕЩЁ ОДИН кадр, иначе досылать будет некому:
        // размер мы отправляем только из отрисовки панели, а отрисовка
        // случается лишь по заказу. После драга заказов нет (статичная
        // страница кадров не шлёт), и панель навсегда оставалась с чужим
        // размером (замер стендом: просили 480, кадр остался 689).
        if PENDING
            .lock()
            .map(|p| p.get(id).is_some_and(|(dirty, _)| *dirty))
            .unwrap_or(false)
        {
            super::repaint_requested();
        }
        return;
    }
    // ВАЖНО: `was_resized` — метод потока CEF. Вызов из отрисовки (наш поток)
    // то срабатывал, то нет, и панель оставалась со старым кадром — ровно
    // та же ошибка, что валила приложение на вводе.
    super::input::on_browser(id, |host| {
        host.was_resized();
    });
}

pub(super) fn forget(id: &str) {
    SIZES.lock().unwrap().remove(id);
    PENDING.lock().unwrap().remove(id);
    NUDGES.lock().unwrap().remove(id);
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
        DANCE.lock().unwrap().insert(id.to_string());
        assert_eq!(
            view_rect(id, false),
            (480, 300),
            "replaced view keeps its size"
        );
        assert!(
            take_dance(id),
            "a replaced view must not eat the live view's dance"
        );
        assert_eq!(view_rect(id, true), (480, 300));
        forget(id);
    }
}
