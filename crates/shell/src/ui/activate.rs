//! Единая активация кнопок: Enter обрабатывается до корневого action,
//! Space не повторяется при удержании; drag-aware строки сохраняют on_click.

use crate::actions::PressEnter;
use gpui::{App, StatefulInteractiveElement, Window, prelude::*};
use std::rc::Rc;

pub(crate) trait Activate: StatefulInteractiveElement + Sized {
    /// Клавиатура отдельно от мыши для элементов с drag-моделью.
    fn on_keyboard_activate(self, callback: impl Fn(&mut Window, &mut App) + 'static) -> Self {
        let callback = Rc::new(callback);
        self.on_action({
            let callback = callback.clone();
            move |_: &PressEnter, window, cx| {
                cx.stop_propagation();
                callback(window, cx);
            }
        })
        .on_key_down({
            let callback = callback.clone();
            move |event, window, cx| {
                if event.keystroke.key == "space" && !event.keystroke.modifiers.modified() {
                    cx.stop_propagation();
                    window.prevent_default();
                    if !event.is_held {
                        callback(window, cx);
                    }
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

#[cfg(test)]
mod tests;

#[cfg(test)]
mod menu_tests;
