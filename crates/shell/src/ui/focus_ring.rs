//! `:focus-visible`: кольцо accent-primary толщиной 2px только для
//! КЛАВИАТУРНОГО фокуса; клик мышью кольцо не показывает. Кольцо отступает
//! внутрь элемента, чтобы overflow-клипы строк и вкладок не обрезали его.
//!
//! Клавиатурную модальность различает вендорный патч gpui
//! (`Window::focus_visible`). Здесь — реестр фокус-хэндлов по строковому id:
//! рисующие функции (`tool_btn` и т.п.) не получают ни `cx`, ни `window`,
//! поэтому хэндлы чеканятся один раз в конце кадра (`flush`), а состояние
//! фокуса снимается в начале (`begin_frame`).

use std::collections::{HashMap, HashSet};
use std::sync::{LazyLock, Mutex};

use gpui::prelude::*;
use gpui::{App, FocusHandle, Window, div, px};

mod reveal;
pub use reveal::reveal_in;

#[cfg(test)]
mod keymap_tests;
#[cfg(test)]
mod paint_tests;
#[cfg(test)]
mod reveal_tests;

/// Толщина кольца (`outline: 2px`).
const RING: f32 = 2.0;
/// Отступ внутрь элемента: кольцо остаётся внутри его overflow-клипа.
const OFFSET: f32 = 2.0;

static HANDLES: LazyLock<Mutex<HashMap<String, FocusHandle>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));
/// id, которые запросили в этом кадре, но хэндла ещё нет.
static PENDING: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(|| Mutex::new(HashSet::new()));
/// Кадровый снимок: (клавиатурная модальность, id сфокусированного элемента).
static FRAME: LazyLock<Mutex<(bool, Option<String>)>> = LazyLock::new(|| Mutex::new((false, None)));

/// Снять состояние фокуса на кадр. Вызывать в начале `RootView::render`.
pub fn begin_frame(window: &Window) {
    let visible = window.focus_visible();
    let focused = HANDLES
        .lock()
        .unwrap()
        .iter()
        .find(|(_, h)| h.is_focused(window))
        .map(|(k, _)| k.clone());
    let mut frame = FRAME.lock().unwrap();
    if frame.1 != focused {
        reveal::focus_changed(visible, focused.as_deref());
    }
    *frame = (visible, focused);
}

/// Отчеканить хэндлы, запрошенные за кадр. Возвращает true, если появились
/// новые — тогда нужен ещё один кадр, чтобы элементы их подхватили.
pub fn flush(cx: &mut App) -> bool {
    let pending: Vec<String> = PENDING.lock().unwrap().drain().collect();
    if pending.is_empty() {
        return false;
    }
    let mut handles = HANDLES.lock().unwrap();
    for id in pending {
        // `.tab_index()` элемента применяется только к автоматически
        // созданному хэндлу (`div.rs:1584-1598`); свой помечаем сами, иначе
        // он попадает в `tab_stops` как НЕ-остановка и Tab его пропускает
        handles
            .entry(id)
            .or_insert_with(|| cx.focus_handle().tab_index(0).tab_stop(true));
    }
    true
}

/// Сделать элемент фокусируемым (tab-стоп) и надеть кольцо, когда фокус
/// пришёл с клавиатуры. `radius` — скругление самого элемента; у внутреннего
/// кольца радиус уменьшается на величину отступа.
pub fn focusable<E>(el: E, id: &str, radius: f32, accent: gpui::Rgba) -> E
where
    E: gpui::InteractiveElement + ParentElement + Styled,
{
    let handle = HANDLES.lock().unwrap().get(id).cloned();
    let Some(handle) = handle else {
        PENDING.lock().unwrap().insert(id.to_string());
        return el;
    };
    let (visible, focused) = {
        let f = FRAME.lock().unwrap();
        (f.0, f.1.clone())
    };
    let el = el.track_focus(&handle);
    if !(visible && focused.as_deref() == Some(id)) {
        return el;
    }
    // Внутренний абсолютный оверлей переживает overflow_hidden самого элемента
    // и его контейнеров, не меняя размер и расположение соседних элементов.
    reveal::probe(el.relative(), id).child(
        div()
            .absolute()
            .top(px(OFFSET))
            .left(px(OFFSET))
            .right(px(OFFSET))
            .bottom(px(OFFSET))
            .border(px(RING))
            .border_color(accent)
            .rounded(px((radius - OFFSET).max(0.))),
    )
}

/// id элемента в фокусе (без учёта клавиатурной модальности) — нужно
/// обработчикам, которые у оригинала висят на САМОЙ строке.
pub fn focused_id() -> Option<String> {
    FRAME.lock().unwrap().1.clone()
}

/// Актуальный фокус на момент нажатия, включая переход Tab между кадрами.
pub(crate) fn is_focused(id: &str, window: &Window) -> bool {
    HANDLES
        .lock()
        .unwrap()
        .get(id)
        .is_some_and(|h| h.is_focused(window))
}

/// Сфокусировать элемент по id (если хэндл уже отчеканен). Нужно там, где
/// оригинал ставит `autoFocus`/`ref.focus()` — например кнопке Confirm
/// модалки (`ConfirmModal.tsx:46-56`).
pub fn focus_id(id: &str, window: &mut Window, cx: &mut App) -> bool {
    let handle = HANDLES.lock().unwrap().get(id).cloned();
    match handle {
        Some(h) => {
            window.focus(&h, cx);
            true
        }
        None => {
            // Хэндла ещё нет — попросим отчеканить на следующем кадре
            PENDING.lock().unwrap().insert(id.to_string());
            false
        }
    }
}

/// Снимок для probe: (клавиатурная модальность, id в фокусе, все tab-стопы).
pub fn debug_state() -> (bool, Option<String>, Vec<String>) {
    let f = FRAME.lock().unwrap();
    let mut ids: Vec<String> = HANDLES.lock().unwrap().keys().cloned().collect();
    ids.sort();
    (f.0, f.1.clone(), ids)
}

/// Тот же `focusable`, но методом — чтобы вешать кольцо ВНУТРИ цепочки
/// builder-а, не разрывая её на биндинги.
pub trait FocusRing: Sized {
    fn focus_ring(self, id: &str, radius: f32, accent: gpui::Rgba) -> Self;
}

impl<E> FocusRing for E
where
    E: gpui::InteractiveElement + ParentElement + Styled,
{
    fn focus_ring(self, id: &str, radius: f32, accent: gpui::Rgba) -> Self {
        focusable(self, id, radius, accent)
    }
}
