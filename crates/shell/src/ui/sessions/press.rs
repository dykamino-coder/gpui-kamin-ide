//! Match the press before transferring the keyboard. Event delivery to the
//! store can lag behind mouse-up, so the click has to be known here.

use super::choose::choose;
use crate::host_link::ShellEvent;
use crate::ui::activate::Activate;
use gpui::{
    AnyWindowHandle, Div, MouseButton, MouseMoveEvent, Pixels, Point, Stateful, prelude::*,
};
use smol::channel::Sender;
use std::cell::RefCell;
use std::rc::Rc;

#[derive(Clone, Copy, PartialEq)]
pub(crate) enum Body {
    Row,
    Tab,
}

struct Press {
    window: AnyWindowHandle,
    body: Body,
    chat: Rc<str>,
    at: Point<Pixels>,
}

// The window has one primary pointer. Keep its press across redraws, including
// a reorder or an inline shortcut appearing where the button went down.
thread_local! {
    static DOWN: RefCell<Option<Press>> = const { RefCell::new(None) };
}

pub(crate) fn reset() {
    DOWN.take();
}

pub(crate) fn dragged(start: (f32, f32), at: Point<Pixels>) -> bool {
    (f32::from(at.x) - start.0).abs() >= 4. || (f32::from(at.y) - start.1).abs() >= 4.
}

impl Press {
    fn moved(&self, at: Point<Pixels>) -> bool {
        dragged((self.at.x.into(), self.at.y.into()), at)
    }
}

/// An excursion and return is still a drag. Observe it at capture, even
/// if the pointer has left the strip or a nested control takes the event.
pub(crate) fn moved(e: &MouseMoveEvent) {
    cancel_if(|p| e.pressed_button != Some(MouseButton::Left) || p.moved(e.position));
}

fn cancel_if(test: impl FnOnce(&Press) -> bool) {
    DOWN.with_borrow_mut(|pending| {
        if pending.as_ref().is_some_and(test) {
            *pending = None;
        }
    });
}

impl Body {
    pub(super) fn bind(
        self,
        row: Stateful<Div>,
        id: Rc<str>,
        tx: &Sender<ShellEvent>,
    ) -> Stateful<Div> {
        let (press, chat) = (tx.clone(), id.clone());
        let (release, target) = (tx.clone(), id.clone());
        row.when(self == Self::Tab, |row| {
            let tx = tx.clone();
            row.on_mouse_move(move |e, _, _| {
                if e.pressed_button == Some(MouseButton::Left) {
                    // The reorder also starts on crossing a tab boundary.
                    cancel_if(|p| p.chat != id);
                    let _ = tx.try_send(ShellEvent::ChipDragOver(id.to_string()));
                }
            })
        })
        .on_pointer_press(MouseButton::Left, move |e, window, _| {
            if self == Self::Tab {
                if e.click_count >= 2 {
                    let _ = press.try_send(ShellEvent::BeginRename(chat.to_string()));
                    return;
                }
                let _ = press.try_send(ShellEvent::ChipPress(
                    chat.to_string(),
                    e.position.x.into(),
                    e.position.y.into(),
                ));
            }
            DOWN.set(Some(Press {
                window: window.window_handle(),
                body: self,
                chat: chat.clone(),
                at: e.position,
            }));
        })
        .on_mouse_up(MouseButton::Left, move |e, window, cx| {
            let Some(down) = DOWN.take() else { return };
            if window.default_prevented()
                || down.window != window.window_handle()
                || down.body != self
                || down.chat != target
                || down.moved(e.position)
            {
                return;
            }
            let event = match self {
                Self::Tab => ShellEvent::PressReleased,
                Self::Row if e.click_count >= 2 => {
                    let _ = release.try_send(ShellEvent::BeginRename(down.chat.to_string()));
                    return;
                }
                Self::Row => ShellEvent::ActivateSession(down.chat.to_string()),
            };
            choose(&release, &target, event, window, cx);
        })
    }
}
