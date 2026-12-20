//! Интерактивность современных полос прокрутки HTML: плавное изменение прозрачности ползунка
//! при наведении (0.45 → 0.7, при перетаскивании 1.0, переход 120 мс) и перетаскивание ползунка
//! мышью с записью в ручку прокрутки. Состояние живёт в `ScrollArea` и переживает перерисовку
//! документа; в режиме статичного снимка интерактивность выключена.
use super::modern::Bar;
mod listeners;
use crate::interactive::scroll_animation::Scroll;
use gpui::{AnimatedOpacity, App, Hitbox, HitboxBehavior, ScrollHandle, Window};
use std::{cell::RefCell, rc::Rc, time::Duration};

#[derive(Clone)]
pub(crate) struct Interaction(Rc<RefCell<State>>);
impl Default for Interaction {
    fn default() -> Self {
        Self(Rc::new(RefCell::new(State::new())))
    }
}
struct State {
    opacity: AnimatedOpacity,
    drag: Option<(Bar, f32, f32)>,
}
impl State {
    fn new() -> Self {
        Self {
            opacity: AnimatedOpacity::new(0.45),
            drag: None,
        }
    }
    fn hover(&mut self, hovered: bool, cx: &App) {
        let target = if self.drag.is_some() {
            1.0
        } else if hovered {
            0.7
        } else {
            0.45
        };
        self.opacity
            .animate_to(target, Duration::from_millis(120), cx);
    }
}
pub struct HitBar {
    bar: Bar,
    hitbox: Hitbox,
}
#[allow(clippy::too_many_arguments)]
pub(crate) fn prepaint(
    freeze: bool,
    c: &crate::style::computed::Computed,
    handle: &ScrollHandle,
    selected: [bool; 2],
    range: [f32; 2],
    insets: [f32; 4],
    bounds: gpui::Bounds<gpui::Pixels>,
    window: &mut Window,
) -> Vec<HitBar> {
    if freeze {
        return Vec::new();
    }
    super::modern::bars(
        c,
        handle,
        selected,
        range,
        insets,
        bounds,
        window.scale_factor(),
    )
    .into_iter()
    .map(|bar| HitBar {
        hitbox: window.insert_hitbox(bar.lane, HitboxBehavior::Normal),
        bar,
    })
    .collect()
}
impl Interaction {
    pub(crate) fn paint(
        &self,
        freeze: bool,
        bars: &[HitBar],
        handle: &ScrollHandle,
        animation: &Scroll,
        window: &mut Window,
        cx: &App,
    ) -> Option<AnimatedOpacity> {
        if freeze {
            return None;
        }
        let hovered = bars.iter().any(|bar| bar.hitbox.is_hovered(window));
        let mut state = self.0.borrow_mut();
        state.hover(hovered, cx);
        let opacity = state.opacity.clone();
        drop(state);
        if bars.is_empty() {
            return Some(opacity);
        }
        self.listen(bars, handle, animation, window);
        Some(opacity)
    }
}
