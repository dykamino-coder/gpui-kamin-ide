//! `:focus-visible`: кольцо accent-primary толщиной 2px только для
//! КЛАВИАТУРНОГО фокуса; клик мышью кольцо не показывает. Кольцо отступает
//! внутрь элемента, чтобы overflow-клипы строк и вкладок не обрезали его.
//!
//! GPUI хранит lease в состоянии каждого элемента: replay кеша сохраняет
//! его, исчезновение из кадра освобождает. Реестр не владеет lease; один
//! дополнительный хэндл закреплён, пока отсутствующая строка держит фокус.
//! Хэндл создаётся до layout, включая первый render кешируемой панели.

use std::sync::{LazyLock, Mutex};

use gpui::prelude::*;
use gpui::{App, Window, div, px};

mod owner;
mod registry;
mod reveal;
pub use reveal::reveal_in;

#[cfg(test)]
mod leak_tests;
#[cfg(test)]
mod paint_tests;
#[cfg(test)]
mod reveal_tests;
#[cfg(test)]
mod scope_tests;
#[cfg(test)]
pub(crate) mod test_scope;

/// Толщина кольца (`outline: 2px`).
const RING: f32 = 2.0;
/// Отступ внутрь элемента: кольцо остаётся внутри его overflow-клипа.
const OFFSET: f32 = 2.0;

/// Кадр: клавиатурная модальность, id фокуса и длительность begin_frame в ns.
type Frame = (bool, Option<String>, Option<u64>);
static FRAME: LazyLock<Mutex<Frame>> = LazyLock::new(|| Mutex::new((false, None, None)));

/// Начать рендер корня и снять состояние фокуса на кадр. Вызывать в начале
/// `RootView::render`.
pub fn begin_frame(window: &Window, cx: &App) {
    #[cfg(test)]
    test_scope::assert_isolated();
    #[cfg(feature = "probe")]
    let started = std::time::Instant::now();
    let visible = window.focus_visible();
    let focused = registry::focused(window, cx);
    let mut frame = FRAME.lock().unwrap();
    if frame.1 != focused {
        reveal::focus_changed(visible, focused.as_deref());
    }
    frame.0 = visible;
    frame.1 = focused;
    #[cfg(feature = "probe")]
    {
        frame.2 = Some(started.elapsed().as_nanos().min(u64::MAX as u128) as u64);
    }
}

/// Сделать элемент фокусируемым (tab-стоп) и надеть кольцо, когда фокус
/// пришёл с клавиатуры. `radius` — скругление самого элемента; у внутреннего
/// кольца радиус уменьшается на величину отступа.
pub fn focusable<E>(el: E, id: &str, radius: f32, accent: gpui::Rgba) -> owner::Owner<E>
where
    E: gpui::Element + gpui::InteractiveElement + ParentElement + Styled,
{
    let el = owner::Owner::new(el, id);
    let (visible, focused) = {
        let f = FRAME.lock().unwrap();
        (f.0, f.1.clone())
    };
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

/// The same at the moment of a key press: several presses fit between frames.
pub(crate) fn focused_now(window: &Window, cx: &App) -> Option<String> {
    registry::focused(window, cx)
}

/// Хэндл живого элемента для подписки на фокус его поддерева.
pub(crate) fn handle(id: &str) -> Option<gpui::FocusHandle> {
    registry::lookup(id)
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

/// Длительность последнего begin_frame; до первого кадра измерения нет.
#[cfg(feature = "probe")]
pub(crate) fn begin_frame_ns() -> Option<u64> {
    FRAME.lock().ok()?.2
}

/// Сбросить реестр между тестами (статики общие для потоков теста).
#[cfg(test)]
pub(crate) fn reset_for_tests() {
    registry::reset();
    *FRAME.lock().unwrap() = (false, None, None);
    reveal::focus_changed(false, None);
}

/// Тот же `focusable`, но методом — чтобы вешать кольцо ВНУТРИ цепочки
/// builder-а, не разрывая её на биндинги.
pub trait FocusRing: Sized {
    fn focus_ring(self, id: &str, radius: f32, accent: gpui::Rgba) -> owner::Owner<Self>;
}

impl<E> FocusRing for E
where
    E: gpui::Element + gpui::InteractiveElement + ParentElement + Styled,
{
    fn focus_ring(self, id: &str, radius: f32, accent: gpui::Rgba) -> owner::Owner<Self> {
        focusable(self, id, radius, accent)
    }
}
