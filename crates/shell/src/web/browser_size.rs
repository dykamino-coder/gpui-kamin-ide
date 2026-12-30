//! Размер экземпляра CEF; вызовы CEF выполняются только после освобождения реестра.
use super::frame_size::Step;
use cef::{ImplBrowserHost, PaintElementType};
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};

mod told;
use told::set_wanted;
pub(crate) use told::{begin, scale_of, tell, told, view_rect, wanted_size};

/// Повторить запрос кадра нужного размера.
///
/// Chromium рисует по изменениям, и один запрос иногда пропадает на быстром
/// драге: панель остаётся с кадром прежнего размера (ловится стендом
/// `scripts/check_web_resize.py`). Дёргаем только при реальном расхождении;
/// какой шаг и когда — решает `frame_size::Chase`.
pub(super) fn nudge(id: &str, step: Step) {
    if step == Step::Shrink {
        told::dance(id);
    }
    let view = id.to_owned();
    super::input::on_browser(id, move |host| {
        match step {
            Step::Ask => {}
            // Первый вызов — на пиксель меньше (флаг съест он), второй ниже —
            // уже с настоящим размером.
            Step::Shrink => host.was_resized(),
            Step::Renew => host.notify_screen_info_changed(),
        }
        tell(&view, host);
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

/// Состояние запроса размера вью: (ждёт отправки, когда отправлен).
pub(crate) fn resize_pending(id: &str) -> Option<(bool, std::time::Instant)> {
    PENDING.lock().ok()?.get(id).copied()
}

/// Сообщить браузеру новый размер. Зовётся КАЖДЫЙ кадр из отрисовки панели:
/// сначала запоминаем цель, потом, не чаще `RESIZE_EVERY`, говорим CEF.
/// Досылка гарантирована: флаг снимается только после отправки, а звать нас
/// продолжают каждый кадр. Под драгом размер квантуется (`frame_size`).
///
/// Браузеру, который ещё создаётся, сказать нечего: он узнает сам, когда
/// появится (`on_after_created`), — желаемое тогда не равно сказанному.
pub(crate) fn resize(id: &str, width: i32, height: i32, scale: f32) {
    let (width, height) = super::frame_size::for_drag(width, height);
    let changed = set_wanted(id, width, height, scale);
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
    let view = id.to_owned();
    super::input::on_browser(id, move |host| tell(&view, host));
}

pub(super) fn forget(id: &str) {
    told::forget(id);
    PENDING.lock().unwrap().remove(id);
    super::frame_size::settled(id);
}
