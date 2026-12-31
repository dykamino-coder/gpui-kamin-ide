//! Мышь окна: драг сплиттеров, плиток и чипов.

use crate::host_link::ShellEvent;
use crate::state::model::RootView;
use gpui::prelude::*;
use gpui::{
    App, Context, DispatchPhase, MouseButton, MouseMoveEvent, MouseUpEvent, Window, canvas,
};
use kamin_metrics as m;

/// A gesture belongs to the window, not to what is under the pointer: a menu,
/// a note or a tab over a page would keep its end for itself, and the gesture
/// would never end. The first child of the root, so the elements hear of the
/// mouse before it.
fn gestures(
    moved: impl Fn(&MouseMoveEvent, &mut Window, &mut App) + 'static,
    released: impl Fn(&MouseUpEvent, &mut Window, &mut App) + 'static,
) -> impl IntoElement {
    let listen = move |window: &mut Window| {
        window.on_mouse_event(|_: &gpui::ScrollWheelEvent, phase, _, _| {
            if phase == DispatchPhase::Capture {
                crate::measurements::begin(crate::measurements::Action::Scroll);
            }
        });
        window.on_mouse_event(move |e: &MouseMoveEvent, phase, window, cx| {
            if phase == DispatchPhase::Bubble {
                moved(e, window, cx);
            }
        });
        window.on_mouse_event(move |e: &MouseUpEvent, phase, window, cx| {
            if phase == DispatchPhase::Bubble && e.button == MouseButton::Left {
                released(e, window, cx);
            }
        });
    };
    canvas(|_, _, _| (), move |_, (), window, _| listen(window)).absolute()
}

impl RootView {
    /// Мышь окна: драг сплиттеров, плиток и чипов.
    pub(crate) fn bind_mouse<E>(&self, root: E, cx: &mut Context<Self>) -> E
    where
        E: gpui::InteractiveElement + ParentElement,
    {
        let moved = cx.listener(Self::mouse_moved);
        let released = cx.listener(Self::mouse_released);
        root.child(gestures(moved, released))
            .capture_any_mouse_down(|_, _, _| crate::web::frame_rhythm::input("input/down"))
            // Раньше адресата нажатия: кнопки и страница забирают его себе.
            .capture_any_mouse_down(cx.listener(|this, e: &gpui::MouseDownEvent, _, cx| {
                let (x, y) = (f32::from(e.position.x), f32::from(e.position.y));
                this.last_mouse = (x, y);
                this.popovers.tooltip_blocked_at = Some((x, y));
                let hid_tooltip = this.tooltip_live.take().is_some();
                if this.press_outside(x, y) || hid_tooltip {
                    cx.notify();
                }
            }))
    }

    fn mouse_moved(&mut self, e: &MouseMoveEvent, window: &mut Window, cx: &mut Context<Self>) {
        crate::web::frame_rhythm::input("input/move");
        if e.pressed_button == Some(MouseButton::Left) {
            crate::measurements::begin(crate::measurements::Action::Drag);
        }
        self.last_mouse = (f32::from(e.position.x), f32::from(e.position.y));
        if self
            .popovers
            .tooltip_blocked_at
            .is_some_and(|at| at != self.last_mouse)
        {
            self.popovers.tooltip_blocked_at = None;
            // A tooltip that came up while it was blocked reports itself again.
            cx.notify();
        }
        self.zen_moved(e, cx);
        if self.drag.is_some() {
            let vw = f32::from(window.viewport_size().width);
            let vh = f32::from(window.viewport_size().height);
            let bh = m::body_height(vh);
            self.drag_move(f32::from(e.position.x), f32::from(e.position.y), vw, bh);
            cx.notify();
        }
        if let Some(td) = self.ed.tab_drag.as_mut() {
            let (x, y) = (f32::from(e.position.x), f32::from(e.position.y));
            if !td.started && ((x - td.start.0).abs() >= 4.0 || (y - td.start.1).abs() >= 4.0) {
                td.started = true;
                cx.notify();
            }
        }
        if let Some(cd) = self.chip_drag.as_mut() {
            let (x, y) = (f32::from(e.position.x), f32::from(e.position.y));
            if !cd.started && ((x - cd.start.0).abs() >= 4.0 || (y - cd.start.1).abs() >= 4.0) {
                cd.started = true;
                cx.notify();
            }
        }
        if let Some(td) = self.tool_drag.as_mut() {
            let (x, y) = (f32::from(e.position.x), f32::from(e.position.y));
            td.pos = (x, y);
            if !td.started && ((x - td.start.0).abs() >= 4.0 || (y - td.start.1).abs() >= 4.0) {
                td.started = true; // порог 4px (activity-dnd)
            }
            if td.started {
                // Дроп-зона = ВСЯ карта панели (и её рейл/бар), а не
                // только полоска табов (`activity-dnd.ts:22-31`)
                use crate::activity::PanelSlot as S;
                const ZONES: [(&str, crate::activity::PanelSlot); 9] = [
                    ("sidebar", S::Sidebar),
                    ("activity-bar", S::Sidebar),
                    ("main", S::Main),
                    ("main-bottom", S::MainBottom),
                    ("central-bottom", S::CentralBottom),
                    ("right-top", S::RightTop),
                    ("rail-right-top", S::RightTop),
                    ("right-bottom", S::RightBottom),
                    ("rail-right-bottom", S::RightBottom),
                ];
                let zone = ZONES
                    .iter()
                    .find(|(key, _)| crate::probe::registry::hit(key, x, y))
                    .map(|(_, s)| *s);
                // Липкая цель: над зазором/чужой хромотой зона
                // остаётся прежней, иначе дроп «мимо на пиксель»
                // терял цель (`onMove`, «Sticky target»)
                if let Some(zone) = zone
                    && Some(zone) != td.over
                {
                    td.over = Some(zone);
                    td.over_index = None; // смена зоны → индекс невалиден
                }
                cx.notify();
            }
        }
    }

    fn mouse_released(&mut self, _: &MouseUpEvent, window: &mut Window, cx: &mut Context<Self>) {
        let resized = self.drag.is_some();
        self.end_drag();
        self.zen_released(cx);
        // Доводчик после перетаскивания: через 150мс кадр, на
        // котором размер «замер», — страница подгонит свой размер.
        if resized {
            cx.spawn_in(window, async move |view, cx| {
                cx.background_executor()
                    .timer(std::time::Duration::from_millis(150))
                    .await;
                let _ = view.update_in(cx, |_, window, _| window.refresh());
            })
            .detach();
        }
        // A press arrives as an event. A release handled at once would
        // overtake it on a busy window: the click would be lost and the
        // press would hold what no button holds.
        let _ = self.tx.try_send(ShellEvent::PressReleased);
        cx.notify();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::{Modifiers, TestAppContext, div, point, px, size};
    use std::cell::Cell;
    use std::rc::Rc;

    /// A tab over a page, a menu and a note keep the mouse from what is under
    /// them; a drag that began there still goes on and ends.
    #[gpui::test]
    fn a_gesture_goes_on_over_what_covers_the_window(cx: &mut TestAppContext) {
        let cx = cx.add_empty_window();
        let heard = Rc::new(Cell::new((0, 0)));
        let (moves, ends) = (heard.clone(), heard.clone());
        cx.draw(point(px(0.), px(0.)), size(px(300.), px(100.)), |_, _| {
            div()
                .size_full()
                .child(gestures(
                    move |_, _, _| moves.set((moves.get().0 + 1, moves.get().1)),
                    move |_, _, _| ends.set((ends.get().0, ends.get().1 + 1)),
                ))
                .child(div().size_full().occlude())
        });
        let none = Modifiers::default();
        cx.simulate_mouse_move(point(px(20.), px(20.)), Some(MouseButton::Left), none);
        cx.simulate_mouse_up(point(px(20.), px(20.)), MouseButton::Left, none);
        cx.simulate_mouse_up(point(px(20.), px(20.)), MouseButton::Right, none);
        assert_eq!(heard.get(), (1, 1));
    }
}
