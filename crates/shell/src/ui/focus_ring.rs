//! `:focus-visible`: кольцо accent-primary толщиной 2px только для
//! КЛАВИАТУРНОГО фокуса; клик мышью кольцо не показывает. Кольцо отступает
//! внутрь элемента, чтобы overflow-клипы строк и вкладок не обрезали его.
//!
//! Клавиатурную модальность различает вендорный патч gpui
//! (`Window::focus_visible`). Здесь — фокус-хэндлы по строковому id:
//! рисующие функции (`tool_btn` и т.п.) не получают ни `cx`, ни `window`,
//! поэтому новые хэндлы чеканятся в начале следующего кадра (`flush`), а
//! состояние фокуса снимается там же (`begin_frame`). Хэндл живёт, пока его
//! элемент нарисован или в фокусе (`scope`, `registry`): `begin_frame` и
//! `end_frame` ограничивают рендер корня, кэшированный вью держит свою
//! [`FocusScope`].

use std::sync::{LazyLock, Mutex};

use gpui::prelude::*;
use gpui::{App, Window, div, px};

mod registry;
mod reveal;
mod scope;
pub use reveal::reveal_in;
pub use scope::FocusScope;

#[cfg(test)]
mod keymap_tests;
#[cfg(test)]
mod leak_tests;
#[cfg(test)]
mod paint_tests;
#[cfg(test)]
mod reveal_tests;
#[cfg(test)]
mod scope_tests;

/// Толщина кольца (`outline: 2px`).
const RING: f32 = 2.0;
/// Отступ внутрь элемента: кольцо остаётся внутри его overflow-клипа.
const OFFSET: f32 = 2.0;

/// Кадровый снимок: (клавиатурная модальность, id сфокусированного элемента).
static FRAME: LazyLock<Mutex<(bool, Option<String>)>> = LazyLock::new(|| Mutex::new((false, None)));

/// Начать рендер корня и снять состояние фокуса на кадр. Вызывать в начале
/// `RootView::render`.
pub fn begin_frame(window: &Window, cx: &App) {
    scope::begin_root();
    let visible = window.focus_visible();
    let focused = registry::focused(window, cx);
    let mut frame = FRAME.lock().unwrap();
    if frame.1 != focused {
        reveal::focus_changed(visible, focused.as_deref());
    }
    *frame = (visible, focused);
}

/// Конец рендера корня: хэндлы, которые он не нарисовал, отпускаются.
/// Без вызова то же случится в следующем `begin_frame`.
pub fn end_frame() {
    scope::end_root();
}

/// Отчеканить хэндлы, запрошенные за кадр. Возвращает true, если появились
/// новые у корня — тогда нужен ещё один кадр, чтобы элементы их подхватили
/// (вью со своей областью перерисовываются сами).
pub fn flush(cx: &mut App) -> bool {
    registry::flush(cx)
}

/// Сделать элемент фокусируемым (tab-стоп) и надеть кольцо, когда фокус
/// пришёл с клавиатуры. `radius` — скругление самого элемента; у внутреннего
/// кольца радиус уменьшается на величину отступа.
pub fn focusable<E>(el: E, id: &str, radius: f32, accent: gpui::Rgba) -> E
where
    E: gpui::InteractiveElement + ParentElement + Styled,
{
    let Some(handle) = registry::attach(id) else {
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
    registry::lookup(id).is_some_and(|h| h.is_focused(window))
}

/// Сфокусировать элемент по id. Нужно там, где оригинал ставит
/// `autoFocus`/`ref.focus()` — например кнопке Confirm модалки
/// (`ConfirmModal.tsx:46-56`) — и для возврата фокуса. Элемента нет на
/// экране — фокус ждёт его на закреплённом хэндле, элемент подхватит его,
/// когда будет нарисован. Всегда `true`.
pub fn focus_id(id: &str, window: &mut Window, cx: &mut App) -> bool {
    match registry::lookup(id) {
        Some(h) => window.focus(&h, cx),
        None => registry::focus_new(id, window, cx),
    }
    true
}

/// Снимок для probe: (клавиатурная модальность, id в фокусе, все живые
/// tab-стопы).
pub fn debug_state() -> (bool, Option<String>, Vec<String>) {
    let f = FRAME.lock().unwrap();
    (f.0, f.1.clone(), registry::ids())
}

/// Счётчики для probe и тестов: (живые хэндлы, записи, осмотренные
/// последним `begin_frame`).
pub fn debug_counts() -> (usize, usize) {
    registry::counts()
}

/// Сбросить реестр между тестами (статики общие для потоков теста).
#[cfg(test)]
pub(crate) fn reset_for_tests() {
    registry::reset();
    *FRAME.lock().unwrap() = (false, None);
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
