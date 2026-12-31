//! A switch whose options have different intrinsic heights. Always mount
//! just the current form. Its controls take input even on the first frame.

use gpui::{AnyElement, App, Window, div, prelude::*, px};
use kamin_metrics::controls::{EASE_ENTER, MOTION_NORMAL};
use std::{cell::Cell, rc::Rc, time::Instant};

#[derive(Clone, Copy)]
struct State {
    key: usize,
    start: Option<Instant>,
    from: f32,
    shown: f32,
    natural: f32,
}

impl State {
    fn sample(&mut self, key: usize, now: Instant, immediate: bool) -> Option<f32> {
        if self.key != key {
            self.key = key;
            self.start = Some(now);
            self.from = self.shown;
        }
        let elapsed = now.duration_since(self.start?).as_secs_f32() * 1000.0;
        if immediate || elapsed >= MOTION_NORMAL as f32 {
            self.start = None;
            return None;
        }
        let amount = super::way::bezier(EASE_ENTER, elapsed / MOTION_NORMAL as f32);
        self.shown = self.from + (self.natural - self.from) * amount;
        Some(amount)
    }
}

#[derive(IntoElement)]
pub(crate) struct Form {
    pub(crate) id: &'static str,
    pub(crate) key: usize,
    pub(crate) content: Vec<AnyElement>,
}

impl RenderOnce for Form {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let store = window.use_keyed_state(self.id, cx, |_, _| {
            Rc::new(Cell::new(State {
                key: self.key,
                start: None,
                from: 0.0,
                shown: 0.0,
                natural: 0.0,
            }))
        });
        let state = store.read(cx).clone();
        let mut step = state.get();
        let now = Instant::now();
        let phase = step.sample(
            self.key,
            now,
            super::large_at_once() || super::bloom::is_inside(),
        );
        state.set(step);
        if phase.is_some() {
            super::request(window, window.current_view());
        }
        let items = div()
            .flex()
            .flex_col()
            .flex_shrink_0()
            .children(self.content);
        div()
            .flex()
            .flex_col()
            .flex_shrink_0()
            .overflow_hidden()
            .when_some(phase, |el, t| el.h(px(step.shown)).opacity(0.18 + 0.82 * t))
            .child(items.when_some(phase, |items, t| items.relative().top(px(3.0 * (1.0 - t)))))
            .on_children_prepainted(move |children, _, _| {
                if let Some(first) = children.first() {
                    let mut step = step;
                    step.natural = f32::from(first.size.height);
                    if phase.is_none() {
                        step.shown = step.natural;
                    }
                    state.set(step);
                }
            })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn changing_again_starts_at_the_visible_height() {
        let mut s = State {
            key: 0,
            start: None,
            from: 0.0,
            natural: 80.0,
            shown: 80.0,
        };
        let now = Instant::now();
        assert!(s.sample(0, now, false).is_none());
        s.sample(1, now, false);
        s.natural = 200.0;
        let middle = now + std::time::Duration::from_millis(MOTION_NORMAL / 3);
        s.sample(1, middle, false);
        assert!((80.0..200.0).contains(&s.shown));
        let last = s.shown;
        s.sample(2, middle, false);
        assert!((s.shown - last).abs() < 0.01);
        assert!(s.sample(3, middle, true).is_none());
    }
}
