//! Единое нажатие кнопки мышью, Enter или Space без повтора удерживаемой клавиши.

use gpui::{App, StatefulInteractiveElement, Window};
use std::rc::Rc;

pub(crate) trait Activate: StatefulInteractiveElement + Sized {
    fn on_press(self, callback: impl Fn(&mut Window, &mut App) + 'static) -> Self {
        let callback = Rc::new(callback);
        self.on_key_down({
            let callback = callback.clone();
            move |event, window, cx| {
                if matches!(event.keystroke.key.as_str(), "enter" | "space")
                    && !event.keystroke.modifiers.modified()
                {
                    cx.stop_propagation();
                    window.prevent_default();
                    if !event.is_held {
                        callback(window, cx);
                    }
                }
            }
        })
        .on_mouse_down(gpui::MouseButton::Left, move |_, window, cx| {
            cx.stop_propagation();
            callback(window, cx);
        })
    }
}

impl<E: StatefulInteractiveElement> Activate for E {}
