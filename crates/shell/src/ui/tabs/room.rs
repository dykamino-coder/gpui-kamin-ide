//! What is built for the room it has got. The strip learned its width from the
//! frame before, so it stood wrong in the first frame and after every change
//! beside it, until something else asked for one more frame.

use gpui::prelude::*;
use gpui::{
    AnyElement, App, Bounds, Element, ElementId, GlobalElementId, InspectorElementId, LayoutId,
    Pixels, Style, Window, relative,
};

type Build = Box<dyn FnOnce(f32, &mut Window) -> AnyElement>;

pub(crate) struct InRoom(Option<Build>);

/// Fills its parent; `build` is told how wide that is.
pub(crate) fn in_room(build: impl FnOnce(f32, &mut Window) -> AnyElement + 'static) -> InRoom {
    InRoom(Some(Box::new(build)))
}

impl IntoElement for InRoom {
    type Element = Self;

    fn into_element(self) -> Self {
        self
    }
}

impl Element for InRoom {
    type RequestLayoutState = ();
    type PrepaintState = Option<AnyElement>;

    fn id(&self) -> Option<ElementId> {
        None
    }

    fn source_location(&self) -> Option<&'static core::panic::Location<'static>> {
        None
    }

    fn request_layout(
        &mut self,
        _id: Option<&GlobalElementId>,
        _inspector_id: Option<&InspectorElementId>,
        window: &mut Window,
        cx: &mut App,
    ) -> (LayoutId, ()) {
        let mut style = Style::default();
        style.size.width = relative(1.).into();
        style.size.height = relative(1.).into();
        (window.request_layout(style, None, cx), ())
    }

    fn prepaint(
        &mut self,
        _id: Option<&GlobalElementId>,
        _inspector_id: Option<&InspectorElementId>,
        bounds: Bounds<Pixels>,
        _layout: &mut (),
        window: &mut Window,
        cx: &mut App,
    ) -> Option<AnyElement> {
        let mut row = self.0.take()?(bounds.size.width.into(), window);
        row.layout_as_root(bounds.size.into(), window, cx);
        row.prepaint_at(bounds.origin, window, cx);
        Some(row)
    }

    fn paint(
        &mut self,
        _id: Option<&GlobalElementId>,
        _inspector_id: Option<&InspectorElementId>,
        _bounds: Bounds<Pixels>,
        _layout: &mut (),
        row: &mut Option<AnyElement>,
        window: &mut Window,
        cx: &mut App,
    ) {
        if let Some(row) = row {
            row.paint(window, cx);
        }
    }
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
                            .child(in_room(move |width, _| {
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
