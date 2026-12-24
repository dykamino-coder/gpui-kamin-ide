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
        .on_mouse_down(gpui::MouseButton::Left, move |_, window, cx| {
            cx.stop_propagation();
            callback(window, cx);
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
