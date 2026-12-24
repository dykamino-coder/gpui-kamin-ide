//! Подписка таймера уведомления на фокус всей карточки, включая её кнопки.

use super::{focus_ring, toasts::ToastTimer};
use gpui::{prelude::*, *};
use std::sync::Arc;

struct FocusWatch {
    timer: Arc<ToastTimer>,
    _subscriptions: [Subscription; 2],
}

pub(super) struct ToastFocus {
    inner: AnyElement,
    id: String,
    timer: Arc<ToastTimer>,
}

pub(super) fn watch(inner: impl IntoElement, id: String, timer: Arc<ToastTimer>) -> ToastFocus {
    ToastFocus {
        inner: inner.into_any_element(),
        id,
        timer,
    }
}

impl IntoElement for ToastFocus {
    type Element = Self;
    fn into_element(self) -> Self {
        self
    }
}

impl Element for ToastFocus {
    type RequestLayoutState = ();
    type PrepaintState = ();

    fn id(&self) -> Option<ElementId> {
        Some(SharedString::from(format!("toast-focus-{}", self.id)).into())
    }

    fn source_location(&self) -> Option<&'static std::panic::Location<'static>> {
        None
    }

    fn request_layout(
        &mut self,
        _: Option<&GlobalElementId>,
        _: Option<&InspectorElementId>,
        window: &mut Window,
        cx: &mut App,
    ) -> (LayoutId, ()) {
        (self.inner.request_layout(window, cx), ())
    }

    fn prepaint(
        &mut self,
        id: Option<&GlobalElementId>,
        _: Option<&InspectorElementId>,
        _: Bounds<Pixels>,
        _: &mut (),
        window: &mut Window,
        cx: &mut App,
    ) {
        if let Some(handle) = focus_ring::handle(&self.id) {
            window.with_element_state(id.unwrap(), |old: Option<FocusWatch>, window| {
                let state = old
                    .filter(|old| Arc::ptr_eq(&old.timer, &self.timer))
                    .unwrap_or_else(|| {
                        let enter = self.timer.clone();
                        let leave = self.timer.clone();
                        FocusWatch {
                            timer: self.timer.clone(),
                            _subscriptions: [
                                window.on_focus_in(&handle, cx, move |window, _| {
                                    enter.set_focused(true);
                                    window.refresh();
                                }),
                                window.on_focus_out(&handle, cx, move |_, window, _| {
                                    leave.set_focused(false);
                                    window.refresh();
                                }),
                            ],
                        }
                    });
                self.timer.set_focused(handle.contains_focused(window, cx));
                ((), state)
            });
        }
        self.inner.prepaint(window, cx);
    }

    fn paint(
        &mut self,
        _: Option<&GlobalElementId>,
        _: Option<&InspectorElementId>,
        _: Bounds<Pixels>,
        _: &mut (),
        _: &mut (),
        window: &mut Window,
        cx: &mut App,
    ) {
        self.inner.paint(window, cx);
    }
}
