//! Единое нажатие кнопки мышью, Enter или Space без повтора удерживаемой клавиши.
//! Enter приходит сюда после Root: пока открыт оверлей, он принадлежит ему.

use gpui::{App, StatefulInteractiveElement, Window};
use std::rc::Rc;

pub(crate) trait Activate: StatefulInteractiveElement + Sized {
    /// Клавиатура отдельно от мыши для элементов с drag-моделью.
    fn on_keyboard_activate(self, callback: impl Fn(&mut Window, &mut App) + 'static) -> Self {
        self.on_key_down(move |event, window, cx| {
            if matches!(event.keystroke.key.as_str(), "enter" | "space")
                && !event.keystroke.modifiers.modified()
            {
                cx.stop_propagation();
                window.prevent_default();
                if !event.is_held {
                    callback(window, cx);
                }
            }
        })
    }

    /// Действие при нажатии, как у существующих mouse-down кнопок оболочки.
    fn on_press(self, callback: impl Fn(&mut Window, &mut App) + 'static) -> Self {
        let callback = Rc::new(callback);
        self.on_keyboard_activate({
            let callback = callback.clone();
            move |window, cx| callback(window, cx)
        })
        .on_pointer_press(gpui::MouseButton::Left, move |_, window, cx| {
            callback(window, cx)
        })
    }

    /// The mouse acts when it is released over the button it went down on: the
    /// person can still move away. The keyboard acts as in `on_press`.
    fn on_release(self, callback: impl Fn(&mut Window, &mut App) + 'static) -> Self {
        let callback = Rc::new(callback);
        self.on_keyboard_activate({
            let callback = callback.clone();
            move |window, cx| callback(window, cx)
        })
        .on_pointer_press(gpui::MouseButton::Left, |_, _, _| {})
        .on_pointer_release(move |window, cx| {
            cx.stop_propagation();
            callback(window, cx);
        })
    }

    /// `on_release` for a button that takes the place of another one: the later
    /// clicks of a series were meant for what stood here before.
    fn on_first_release(self, callback: impl Fn(&mut Window, &mut App) + 'static) -> Self {
        let callback = Rc::new(callback);
        self.on_keyboard_activate({
            let callback = callback.clone();
            move |window, cx| callback(window, cx)
        })
        .on_pointer_press(gpui::MouseButton::Left, |_, _, _| {})
        .on_pointer_clicks(move |clicks, window, cx| {
            cx.stop_propagation();
            if clicks == 1 {
                callback(window, cx);
            }
        })
    }

    /// The press has ended on the element it began on. For what has the keyboard
    /// and the beginning of the press on its own.
    fn on_pointer_release(self, callback: impl Fn(&mut Window, &mut App) + 'static) -> Self {
        self.on_pointer_clicks(move |_, window, cx| callback(window, cx))
    }

    /// `on_pointer_release` that is told which click of a series it is.
    fn on_pointer_clicks(self, callback: impl Fn(usize, &mut Window, &mut App) + 'static) -> Self {
        self.on_click(move |event, window, cx| {
            if !matches!(event, gpui::ClickEvent::Keyboard(_)) {
                callback(event.click_count(), window, cx);
            }
        })
    }

    /// A button inside another target owns the press, including a secondary
    /// action. Keep the position for menus without repeating event routing.
    fn on_pointer_press(
        self,
        button: gpui::MouseButton,
        callback: impl Fn(&gpui::MouseDownEvent, &mut Window, &mut App) + 'static,
    ) -> Self {
        self.on_mouse_down(button, move |event, window, cx| {
            cx.stop_propagation();
            callback(event, window, cx);
        })
    }
}

impl<E: StatefulInteractiveElement> Activate for E {}

/// Опора меню кнопки: её середина, одна для мыши и клавиатуры.
pub(crate) fn centre(region: &str) -> (f32, f32) {
    crate::probe::registry::bounds_of(region)
        .map_or((0., 0.), |[x, y, w, h]| (x + w / 2., y + h / 2.))
}

#[cfg(test)]
mod tests;

#[cfg(test)]
mod menu_tests;

#[cfg(test)]
mod slot_tests;

#[cfg(test)]
mod release_tests;
