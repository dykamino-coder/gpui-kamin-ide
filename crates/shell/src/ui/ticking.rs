//! Периодически обновляемая часть окна, которая перерисовывается одна.
//!
//! Подпись времени работы, спиннер, мигание каретки меняются по такту
//! `anim_tick`. Раньше каждый шаг уведомлял корень окна: секундная подпись
//! стоила раскладки всего окна (~760 узлов) раз в секунду. Здесь содержимое
//! рисует собственный вью в коробке, которую задаёт раскладка родителя
//! (`gpui::isolated`): шаг уведомляет только этот вью, корень и соседи берутся
//! из прошлого кадра. Коробка не зависит от содержимого — размер задаёт стиль
//! элемента или `sizer` (шаблон самого широкого содержимого). Содержимое
//! рисуется поверх дерева родителя с его клипом: годится для мелких листьев,
//! которые ничто не перекрывает.

use gpui::prelude::*;
use gpui::{
    AnyElement, App, Bounds, Context, Element, ElementId, Entity, GlobalElementId,
    InspectorElementId, IntoElement, Isolated, LayoutId, Pixels, Render, StyleRefinement, Styled,
    Window, div,
};
use std::rc::Rc;

type Draw = Rc<dyn Fn(u64) -> AnyElement>;

/// Вью ступенчатой анимации: номер шага по общему такту → содержимое.
pub(crate) struct Tick {
    step_ms: u64,
    draw: Draw,
}

impl Render for Tick {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let n = crate::ui::anim_tick::step_for_view(cx.entity_id(), self.step_ms);
        (self.draw)(n)
    }
}

/// Часть окна `id`, которая каждые `step_ms` перерисовывается одна:
/// `draw(номер шага)` строит содержимое.
pub(crate) fn ticking(
    id: impl Into<ElementId>,
    step_ms: u64,
    draw: impl Fn(u64) -> AnyElement + 'static,
) -> Alone<Tick> {
    let draw: Draw = Rc::new(draw);
    let first = draw.clone();
    alone(
        id,
        move || Tick {
            step_ms,
            draw: first,
        },
        move |tick| {
            tick.step_ms = step_ms;
            tick.draw = draw;
        },
    )
}

/// A part of the window that is a view of its own and is redrawn alone: `new`
/// makes the view, `update` gives it what the parent draws it with this time.
pub(crate) fn alone<V: Render>(
    id: impl Into<ElementId>,
    new: impl FnOnce() -> V + 'static,
    update: impl FnOnce(&mut V) + 'static,
) -> Alone<V> {
    Alone {
        id: id.into(),
        parts: Some((Box::new(new), Box::new(update))),
        style: StyleRefinement::default(),
        sizer: None,
    }
}

type Parts<V> = (Box<dyn FnOnce() -> V>, Box<dyn FnOnce(&mut V)>);

/// См. [`alone`].
pub(crate) struct Alone<V> {
    id: ElementId,
    /// Taken by the layout.
    parts: Option<Parts<V>>,
    style: StyleRefinement,
    sizer: Option<AnyElement>,
}

/// How the view is drawn: alone, or as a part of the window that is opening.
pub(crate) enum Inner {
    Alone(Box<Isolated>),
    Within(AnyElement),
}

impl<V> Alone<V> {
    /// Коробка — по размеру `sizer` (раскладывается, не рисуется).
    pub(crate) fn sizer(mut self, sizer: impl IntoElement) -> Self {
        self.sizer = Some(sizer.into_any_element());
        self
    }
}

impl<V> Styled for Alone<V> {
    fn style(&mut self) -> &mut StyleRefinement {
        &mut self.style
    }
}

impl<V: Render> Element for Alone<V> {
    type RequestLayoutState = Inner;
    type PrepaintState = ();

    fn id(&self) -> Option<ElementId> {
        Some(self.id.clone())
    }

    fn source_location(&self) -> Option<&'static core::panic::Location<'static>> {
        None
    }

    fn request_layout(
        &mut self,
        id: Option<&GlobalElementId>,
        _inspector_id: Option<&InspectorElementId>,
        window: &mut Window,
        cx: &mut App,
    ) -> (LayoutId, Inner) {
        let (new, update) = self.parts.take().expect("laid out once");
        // Своё хранение вью, а не `use_keyed_state`: тот подписывает родителя
        // на уведомления состояния, и шаг снова перерисовывал бы корень.
        let view = window.with_element_state(id.expect("has an id"), |state, _| {
            let view: Entity<V> = state.unwrap_or_else(|| cx.new(|_| new()));
            (view.clone(), view)
        });
        // Новое содержимое родителя — без уведомления: родитель и так рисует
        // вью заново в этом кадре.
        view.update(cx, |view, _| update(view));
        if crate::ui::motion::bloom::is_inside() {
            // The window it is a part of opens as one picture.
            let mut whole = div().children(
                self.sizer
                    .take()
                    .map(|sizer| div().invisible().child(sizer)),
            );
            *whole.style() = self.style.clone();
            let shown = div().absolute().inset_0().child(view);
            let mut whole = whole.child(shown).into_any_element();
            return (whole.request_layout(window, cx), Inner::Within(whole));
        }
        let mut inner = gpui::isolated(view);
        *inner.style() = self.style.clone();
        if let Some(sizer) = self.sizer.take() {
            inner = inner.sizer(sizer);
        }
        let (layout_id, ()) = inner.request_layout(None, None, window, cx);
        (layout_id, Inner::Alone(Box::new(inner)))
    }

    fn prepaint(
        &mut self,
        _id: Option<&GlobalElementId>,
        _inspector_id: Option<&InspectorElementId>,
        bounds: Bounds<Pixels>,
        inner: &mut Inner,
        window: &mut Window,
        cx: &mut App,
    ) {
        match inner {
            Inner::Alone(inner) => inner.prepaint(None, None, bounds, &mut (), window, cx),
            Inner::Within(inner) => {
                inner.prepaint(window, cx);
            }
        }
    }

    fn paint(
        &mut self,
        _id: Option<&GlobalElementId>,
        _inspector_id: Option<&InspectorElementId>,
        _bounds: Bounds<Pixels>,
        inner: &mut Inner,
        _prepaint: &mut (),
        window: &mut Window,
        cx: &mut App,
    ) {
        if let Inner::Within(inner) = inner {
            inner.paint(window, cx);
        }
    }
}

impl<V: Render> IntoElement for Alone<V> {
    type Element = Self;

    fn into_element(self) -> Self::Element {
        self
    }
}

#[cfg(test)]
#[path = "ticking_tests.rs"]
mod tests;
