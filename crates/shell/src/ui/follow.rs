//! Text that brightens with the button it stands in.
//!
//! An icon takes its colour when it is painted, a text when it is laid out, and
//! at that time the pointer is known only to an element with an id. A bare
//! `group_hover` on a text does nothing.

use gpui::prelude::*;
use gpui::{Div, ElementId, Rgba, SharedString, Stateful};

pub(crate) trait Follow {
    /// The text is of this `color` while the pointer is over the element with
    /// the group `button`. `part`: a name of its own among its neighbours.
    fn follow(
        self,
        part: &'static str,
        button: impl Into<SharedString>,
        color: Rgba,
    ) -> Stateful<Div>;
}

impl Follow for Div {
    fn follow(
        self,
        part: &'static str,
        button: impl Into<SharedString>,
        color: Rgba,
    ) -> Stateful<Div> {
        self.id(ElementId::Name(part.into()))
            .group_hover(button, move |s| s.text_color(color))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::{Context, Hsla, Modifiers, Render, TestAppContext, Window, div, point, px};
    use std::cell::Cell;
    use std::rc::Rc;

    /// The colour a text in this place is laid out with.
    #[derive(IntoElement)]
    struct Ink(Rc<Cell<Hsla>>);

    impl RenderOnce for Ink {
        fn render(self, window: &mut Window, _: &mut gpui::App) -> impl IntoElement {
            self.0.set(window.text_style().color);
            gpui::Empty
        }
    }

    struct Button(Rc<Cell<Hsla>>);

    impl Render for Button {
        fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
            let name = div().follow("name", "button", gpui::rgba(0xffffffff));
            div()
                .id("button")
                .group("button")
                .size(px(40.))
                .text_color(gpui::rgba(0x808080ff))
                .child(name.child(Ink(self.0.clone())))
        }
    }

    #[gpui::test]
    fn a_name_brightens_with_its_button(cx: &mut TestAppContext) {
        let ink = Rc::new(Cell::new(gpui::transparent_black()));
        let seen = ink.clone();
        let (_, cx) = cx.add_window_view(|_, _| Button(ink));
        for (x, bright) in [(90., false), (20., true), (90., false)] {
            cx.simulate_mouse_move(point(px(x), px(20.)), None, Modifiers::default());
            cx.run_until_parked();
            assert_eq!(seen.get().l > 0.9, bright, "{x}");
        }
    }
}
