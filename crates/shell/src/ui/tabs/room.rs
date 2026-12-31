//! Lay out the tab row once its neighbours have taken their share of this frame.
use gpui::prelude::*;
use gpui::{AnyElement, App, Window, canvas};

pub(crate) fn in_room(
    build: impl FnOnce(f32, &mut Window, &App) -> AnyElement + 'static,
) -> impl IntoElement {
    canvas(
        move |bounds, window, cx| {
            let mut row = build(bounds.size.width.into(), window, cx);
            row.layout_as_root(bounds.size.into(), window, cx);
            row.prepaint_at(bounds.origin, window, cx);
            row
        },
        |_, mut row, window, cx| row.paint(window, cx),
    )
    .size_full()
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::{TestAppContext, div, point, px, size};
    use std::{cell::Cell, rc::Rc};

    #[gpui::test]
    fn the_very_first_frame_knows_the_width(cx: &mut TestAppContext) {
        let cx = cx.add_empty_window();
        for width in [900., 640.] {
            let told = Rc::new(Cell::new(0.));
            let tell = told.clone();
            cx.draw(point(px(0.), px(0.)), size(px(1000.), px(60.)), |_, _| {
                div()
                    .flex()
                    .size_full()
                    .child(
                        div()
                            .flex_1()
                            .h_full()
                            .px(px(8.))
                            .child(in_room(move |width, _, _| {
                                tell.set(width);
                                div().size_full().into_any_element()
                            })),
                    )
                    .child(div().flex_shrink_0().w(px(1000. - width)))
            });
            assert_eq!(told.get(), width - 16.);
        }
    }
}
