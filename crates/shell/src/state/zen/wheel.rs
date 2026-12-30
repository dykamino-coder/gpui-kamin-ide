//! The wheel over the canvas: a chat with something to scroll keeps it, from
//! any other it moves the canvas.

use crate::events::ZenEvent;
use crate::host_link::ShellEvent;
use crate::root::RootView;
use gpui::prelude::*;
use gpui::{Bounds, Pixels, ScrollWheelEvent, canvas, point, px, size};
use std::cell::Cell;
use std::rc::Rc;
use std::time::{Duration, Instant};

/// One turn of the wheel: what it began to scroll it goes on scrolling.
const TURN: Duration = Duration::from_millis(250);

#[derive(Clone, Default)]
pub(super) struct Turn(Rc<Cell<Option<Instant>>>);

impl Turn {
    pub(super) fn note(&self) {
        self.0.set(Some(Instant::now()));
    }

    fn lasts(&self) -> bool {
        self.0.get().is_some_and(|at| at.elapsed() < TURN)
    }
}

impl RootView {
    /// The wheel turned where the chat has nothing to scroll.
    pub(super) fn zen_wheel(&mut self, down: f32) {
        let most = f32::from(self.zen.scroll.max_offset().y).max(0.0);
        self.zen.turn.note();
        self.zen
            .scroll_to((self.zen.scrolled() + down).clamp(0.0, most));
    }

    /// Keeps a turn of the wheel with the canvas when it brings a chat under
    /// the pointer.
    pub(super) fn zen_turns(&self) -> impl IntoElement + use<> {
        let [left, top, ..] = self.zen_area();
        let scrolled = self.zen.scrolled();
        let chats: Vec<Bounds<Pixels>> = self
            .zen
            .stand
            .iter()
            .map(|(_, at)| Bounds {
                origin: point(px(left + at.x), px(top + at.y - scrolled)),
                size: size(px(at.w), px(at.h)),
            })
            .collect();
        let (turn, tx) = (self.zen.turn.clone(), self.tx.clone());
        canvas(
            |_, _, _| {},
            move |area, (), window, _| {
                window.on_mouse_event(move |event: &ScrollWheelEvent, phase, window, cx| {
                    if phase != gpui::DispatchPhase::Capture || !area.contains(&event.position) {
                        return;
                    }
                    if !chats.iter().any(|chat| chat.contains(&event.position)) {
                        turn.note();
                    } else if turn.lasts() {
                        turn.note();
                        let by = event.delta.pixel_delta(window.line_height()).y;
                        let _ = tx.try_send(ShellEvent::Zen(ZenEvent::Wheel(-f32::from(by))));
                        cx.stop_propagation();
                    }
                });
            },
        )
        .absolute()
        .inset_0()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_wheel_stays_with_the_canvas_only_after_it_moved_it() {
        let turn = Turn::default();
        let heard = turn.clone();
        assert!(!heard.lasts());
        turn.note();
        assert!(heard.lasts());
    }
}
