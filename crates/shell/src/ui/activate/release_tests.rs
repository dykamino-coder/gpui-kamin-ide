//! A button that acts on release: the mouse may still leave it, a key acts once.
use super::*;
use crate::ui::focus_ring::{begin_frame, focus_id, test_scope};
use gpui::{
    Context, InteractiveElement, IntoElement, KeyUpEvent, Keystroke, MouseButton, ParentElement,
    Render, Styled, TestAppContext, VisualTestContext, div, point, px,
};
use std::cell::Cell;

struct Nested {
    inner: Rc<Cell<usize>>,
    outer: Rc<Cell<usize>>,
}

impl Render for Nested {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        begin_frame(window, cx);
        let (inner, pressed, keyed) = (self.inner.clone(), self.outer.clone(), self.outer.clone());
        let p = kamin_theme::ThemeKind::Dark.palette();
        let button = div()
            .id("inner")
            .debug_selector(|| "inner".into())
            .size(px(20.0));
        div()
            .id("outer")
            .size(px(100.0))
            .on_mouse_down(MouseButton::Left, move |_, _, _| {
                pressed.set(pressed.get() + 1)
            })
            .on_key_down(move |_, _, _| keyed.set(keyed.get() + 1))
            .child(crate::ui::ds::buttons::release(
                button,
                "inner",
                4.0,
                p,
                move |_, _| inner.set(inner.get() + 1),
            ))
    }
}

fn draw(cx: &mut VisualTestContext) {
    cx.update(|window, cx| window.draw(cx).clear(cx));
}

#[gpui::test]
fn acts_once_on_release_and_keeps_the_press_to_itself(cx: &mut TestAppContext) {
    let _scope = test_scope::isolate(cx);
    cx.update(crate::startup::configure);
    let (inner, outer) = (Rc::new(Cell::new(0)), Rc::new(Cell::new(0)));
    let (_, cx) = cx.add_window_view(|_, _| Nested {
        inner: inner.clone(),
        outer: outer.clone(),
    });
    for _ in 0..3 {
        draw(cx);
    }
    let at = cx.debug_bounds("inner").unwrap().center();
    let away = point(at.x + px(50.0), at.y + px(50.0));
    cx.simulate_mouse_move(at, None, Default::default());
    cx.simulate_mouse_down(at, MouseButton::Left, Default::default());
    assert_eq!(inner.get(), 0, "the press alone");
    cx.simulate_mouse_move(away, Some(MouseButton::Left), Default::default());
    cx.simulate_mouse_up(away, MouseButton::Left, Default::default());
    assert_eq!(inner.get(), 0, "released elsewhere");
    cx.simulate_click(at, Default::default());
    assert_eq!(inner.get(), 1);

    cx.update(|window, cx| {
        focus_id("inner", window, cx);
    });
    for (count, name) in [(2, "enter"), (3, "space")] {
        let keystroke = Keystroke::parse(name).unwrap();
        cx.update(|window, cx| window.dispatch_keystroke(keystroke.clone(), cx));
        cx.simulate_event(KeyUpEvent { keystroke });
        draw(cx);
        assert_eq!(inner.get(), count, "{name}");
    }
    assert_eq!(outer.get(), 0, "the target around it");
}
