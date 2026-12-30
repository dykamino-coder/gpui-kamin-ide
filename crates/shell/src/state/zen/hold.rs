//! A chat taken by its head changes places with the one it is dropped on; the
//! others glide out of its way while it is held.

use super::order::swapped;
use super::places::Place;
use crate::root::RootView;
use gpui::{Context, MouseMoveEvent, Window};
use std::collections::HashMap;
use std::time::Instant;

/// A pressed head becomes a drag after this way.
const STARTS: f32 = 6.0;
const GLIDE: f32 = 0.22;
/// This near to the top or bottom a held chat scrolls the canvas.
const EDGE: f32 = 70.0;

pub(super) enum Held {
    /// Pressed, perhaps only clicked: the page still has the mouse.
    Head {
        id: String,
        view: String,
        press: (f32, f32),
    },
    Chat(Chat),
    /// The thumb of the lane: where it was pressed and how far was scrolled.
    Lane {
        press: f32,
        scrolled: f32,
    },
}

pub(super) struct Chat {
    pub id: String,
    /// The pointer inside the chat, and in the window.
    pub grip: (f32, f32),
    pub pointer: (f32, f32),
    from: Vec<String>,
}

/// Chats on the way to their places: from where, and since when.
#[derive(Default)]
pub(super) struct Slides(HashMap<String, ((f32, f32), Instant)>);

impl Slides {
    /// How far the chat still is from its place.
    pub fn off(&self, id: &str, now: Instant) -> (f32, f32) {
        let Some(&((x, y), start)) = self.0.get(id) else {
            return (0.0, 0.0);
        };
        let t = ((now - start).as_secs_f32() / GLIDE).min(1.0);
        let left = (1.0 - t).powi(3);
        (x * left, y * left)
    }

    /// Whether anything still moves.
    pub fn go_on(&mut self, now: Instant) -> bool {
        self.0
            .retain(|_, (_, start)| (now - *start).as_secs_f32() < GLIDE);
        !self.0.is_empty()
    }

    fn start(&mut self, id: &str, by: (f32, f32), now: Instant) {
        if crate::ui::motion::large_at_once() || (by.0.abs() < 1.0 && by.1.abs() < 1.0) {
            self.0.remove(id);
        } else {
            self.0.insert(id.into(), (by, now));
        }
    }
}

impl RootView {
    /// The button went down over the head of a chat.
    pub(super) fn zen_press(&mut self, id: &str, view: &str, at: (f32, f32)) {
        self.zen.held = Some(Held::Head {
            id: id.into(),
            view: view.into(),
            press: at,
        });
    }

    pub(super) fn lane_press(&mut self, y: f32) {
        self.zen.held = Some(Held::Lane {
            press: y,
            scrolled: self.zen.scrolled(),
        });
    }

    pub(crate) fn zen_moved(&mut self, e: &MouseMoveEvent, cx: &mut Context<Self>) {
        let at = (f32::from(e.position.x), f32::from(e.position.y));
        let Some(held) = self.zen.held.as_mut() else {
            return;
        };
        if e.pressed_button.is_none() {
            // The release was lost with the capture of the mouse.
            return self.zen_released(cx);
        }
        match held {
            Held::Head { id, view, press } => {
                if (at.0 - press.0).hypot(at.1 - press.1) < STARTS {
                    return;
                }
                let (id, view, press) = (id.clone(), view.clone(), *press);
                let Some((_, place)) = self.zen.stand.iter().find(|(chat, _)| *chat == id) else {
                    self.zen.held = None;
                    return;
                };
                let [x, y, ..] = self.zen_area();
                let grip = (
                    press.0 - x - place.x,
                    press.1 - y + self.zen.scrolled() - place.y,
                );
                crate::web::pointer::let_go(&view);
                self.zen.held = Some(Held::Chat(Chat {
                    id,
                    grip,
                    pointer: at,
                    from: self.zen.stand.iter().map(|(id, _)| id.clone()).collect(),
                }));
            }
            Held::Chat(chat) => chat.pointer = at,
            Held::Lane { press, scrolled } => {
                let (press, scrolled) = (*press, *scrolled);
                let share = self.lane_share();
                self.zen
                    .scroll_to(scrolled + (at.1 - press) / share.max(0.01));
            }
        }
        self.give_way();
        cx.notify();
    }

    pub(crate) fn zen_released(&mut self, cx: &mut Context<Self>) {
        if let Some(Held::Chat(chat)) = self.zen.held.take() {
            let spot = self.held_spot(&chat);
            if let Some((_, place)) = self.zen.stand.iter().find(|(id, _)| *id == chat.id) {
                let by = (spot.0 - place.x, spot.1 - place.y);
                self.zen.slides.start(&chat.id, by, Instant::now());
            }
            crate::layout_store::save_patch(serde_json::json!({ "zenOrder": self.zen.order }));
            cx.notify();
        }
    }

    /// Where the held chat is drawn, on the canvas.
    pub(super) fn held_spot(&self, chat: &Chat) -> (f32, f32) {
        let [x, y, ..] = self.zen_area();
        (
            chat.pointer.0 - x - chat.grip.0,
            chat.pointer.1 - y + self.zen.scrolled() - chat.grip.1,
        )
    }

    /// The chats stand as they would if the held one were dropped now.
    fn give_way(&mut self) {
        let Some(Held::Chat(chat)) = &self.zen.held else {
            return;
        };
        let [left, top, ..] = self.zen_area();
        let on = (
            chat.pointer.0 - left,
            chat.pointer.1 - top + self.zen.scrolled(),
        );
        let Some(at) = self
            .zen
            .stand
            .iter()
            .position(|(_, place)| place.holds(on.0, on.1))
        else {
            return;
        };
        if self.zen.stand[at].0 == chat.id {
            return;
        }
        let (order, held, now) = (
            swapped(&chat.from, &chat.id, at),
            chat.id.clone(),
            Instant::now(),
        );
        let places: Vec<Place> = self.zen.stand.iter().map(|(_, place)| *place).collect();
        let was: HashMap<String, (f32, f32)> = self
            .zen
            .stand
            .iter()
            .map(|(id, place)| {
                let off = self.zen.slides.off(id, now);
                (id.clone(), (place.x + off.0, place.y + off.1))
            })
            .collect();
        for (id, place) in order.iter().zip(&places) {
            if let Some((x, y)) = was.get(id)
                && *id != held
            {
                let by = (x - place.x, y - place.y);
                self.zen.slides.start(id, by, now);
            }
        }
        self.zen.stand = order.iter().cloned().zip(places).collect();
        self.zen.order = order;
    }

    /// A held chat near an edge scrolls the canvas; what moves asks for the
    /// next frame. Nothing else does.
    pub(super) fn zen_goes_on(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let mut more = self.zen.slides.go_on(Instant::now());
        if let Some(Held::Chat(chat)) = &self.zen.held {
            let [_, top, _, height] = self.zen_area();
            let (above, below) = (chat.pointer.1 - top, top + height - chat.pointer.1);
            let step = if above < EDGE {
                -(EDGE - above.max(0.0)) / 4.0
            } else if below < EDGE {
                (EDGE - below.max(0.0)) / 4.0
            } else {
                0.0
            };
            let most = f32::from(self.zen.scroll.max_offset().y);
            let to = (self.zen.scrolled() + step).clamp(0.0, most.max(0.0));
            if (to - self.zen.scrolled()).abs() > 0.5 {
                self.zen.scroll_to(to);
                self.give_way();
                more = true;
            }
        }
        if more {
            crate::ui::motion::next_frame(window, cx);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn a_chat_that_gives_way_starts_where_it_was_and_arrives() {
        let (mut slides, now) = (Slides::default(), Instant::now());
        slides.0.insert("a".into(), ((120.0, -40.0), now));
        assert_eq!(slides.off("a", now), (120.0, -40.0));
        let middle = slides.off("a", now + Duration::from_millis(60));
        assert!(middle.0 > 0.0 && middle.0 < 120.0);
        let end = now + Duration::from_millis(230);
        assert_eq!(slides.off("a", end), (0.0, 0.0));
        assert!(slides.go_on(now) && !slides.go_on(end));
        assert_eq!(slides.off("other", now), (0.0, 0.0));
    }
}
