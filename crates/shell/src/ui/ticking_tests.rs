//! A small part of the window goes on alone, whatever stands beside it.

use super::*;
use gpui::{EntityId, TestAppContext};
use gpui_component::input::{Input, InputState};
use std::cell::Cell;

struct Small {
    drawn: Rc<Cell<usize>>,
    id: Rc<Cell<Option<EntityId>>>,
}

impl Render for Small {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        self.drawn.set(self.drawn.get() + 1);
        self.id.set(Some(cx.entity_id()));
        div().size_full()
    }
}

struct Panel {
    drawn: Rc<Cell<usize>>,
    small: Rc<Cell<usize>>,
    id: Rc<Cell<Option<EntityId>>>,
    input: Entity<InputState>,
}

impl Render for Panel {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        self.drawn.set(self.drawn.get() + 1);
        let (drawn, id) = (self.small.clone(), self.id.clone());
        div()
            .size_full()
            .child(Input::new(&self.input))
            .child(alone("small", move || Small { drawn, id }, |_| {}).size(gpui::px(10.0)))
    }
}

#[gpui::test]
fn a_moving_part_does_not_redraw_a_window_with_a_field(cx: &mut TestAppContext) {
    cx.update(crate::startup::configure);
    let (panel, small) = (Rc::new(Cell::new(0)), Rc::new(Cell::new(0)));
    let id = Rc::new(Cell::new(None));
    let of_panel = (panel.clone(), small.clone(), id.clone());
    let (_, cx) = cx.add_window_view(|window, cx| {
        let input = cx.new(|cx| InputState::new(window, cx));
        let (drawn, small, id) = of_panel;
        let panel = cx.new(|_| Panel {
            drawn,
            small,
            id,
            input,
        });
        gpui_component::Root::new(panel, window, cx)
    });
    cx.run_until_parked();
    let before = (panel.get(), small.get());
    for _ in 0..3 {
        let id = id.get().expect("it was drawn");
        cx.update(|_, cx| cx.notify(id));
        cx.run_until_parked();
    }
    assert_eq!((panel.get(), small.get()), (before.0, before.1 + 3));
}
