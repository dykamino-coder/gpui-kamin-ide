//! Tabs that keep their names while there is room for all of them; in a narrow
//! panel only the active one keeps its name.

use gpui::prelude::*;
use gpui::{
    AnyElement, App, Bounds, Element, ElementId, GlobalElementId, HitboxBehavior,
    InspectorElementId, LayoutId, Pixels, Style, Window, px,
};
use std::cell::Cell;
use std::rc::Rc;

/// How wide the tabs are with all names and with one.
type Widths = Box<dyn Fn(&mut Window) -> [f32; 2]>;
/// The tabs; `true`: only the active one has its name.
type Build = Box<dyn FnOnce(bool) -> AnyElement>;

/// What the tabs leave of their place at the right.
pub(crate) type Unused = Rc<Cell<Pixels>>;

pub(crate) struct FitTabs {
    widths: Widths,
    build: Option<Build>,
    unused: Unused,
}

/// The tabs that `build` makes, as wide as `widths` says.
pub(crate) fn fit_tabs(
    widths: impl Fn(&mut Window) -> [f32; 2] + 'static,
    build: impl FnOnce(bool) -> AnyElement + 'static,
) -> FitTabs {
    FitTabs {
        widths: Box::new(widths),
        build: Some(Box::new(build)),
        unused: Unused::default(),
    }
}

impl FitTabs {
    /// Known once they are laid out.
    pub(crate) fn unused(&self) -> Unused {
        self.unused.clone()
    }
}

impl IntoElement for FitTabs {
    type Element = Self;

    fn into_element(self) -> Self {
        self
    }
}

impl Element for FitTabs {
    type RequestLayoutState = [Pixels; 2];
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
    ) -> (LayoutId, [Pixels; 2]) {
        let widths = (self.widths)(window).map(|width| px(width.ceil()));
        let mut style = Style::default();
        style.size.width = widths[0].into();
        style.size.height = px(super::tab::TAB_HEIGHT).into();
        style.min_size.width = px(0.0).into();
        style.flex_shrink = 1.0;
        (window.request_layout(style, None, cx), widths)
    }

    fn prepaint(
        &mut self,
        _id: Option<&GlobalElementId>,
        _inspector_id: Option<&InspectorElementId>,
        mut bounds: Bounds<Pixels>,
        [whole, short]: &mut [Pixels; 2],
        window: &mut Window,
        cx: &mut App,
    ) -> Option<AnyElement> {
        let tight = bounds.size.width + px(0.5) < *whole;
        let place = bounds.size.width;
        if tight {
            bounds.size.width = place.min(*short);
        }
        self.unused.set(place - bounds.size.width);
        // What lies under the tabs is not pressed through them.
        window.insert_hitbox(bounds, HitboxBehavior::BlockMouse);
        let mut tabs = self.build.take()?(tight);
        tabs.layout_as_root(bounds.size.into(), window, cx);
        tabs.prepaint_at(bounds.origin, window, cx);
        Some(tabs)
    }

    fn paint(
        &mut self,
        _id: Option<&GlobalElementId>,
        _inspector_id: Option<&InspectorElementId>,
        _bounds: Bounds<Pixels>,
        _widths: &mut [Pixels; 2],
        tabs: &mut Option<AnyElement>,
        window: &mut Window,
        cx: &mut App,
    ) {
        if let Some(tabs) = tabs {
            tabs.paint(window, cx);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::{TestAppContext, canvas, div, point, size};

    /// `room` for the tabs: whether only one has its name, how wide they are.
    #[gpui::test]
    fn the_names_go_as_soon_as_they_do_not_fit(cx: &mut TestAppContext) {
        let cx = cx.add_empty_window();
        let cases = [
            (400., (false, 200.), 0.),
            (200., (false, 200.), 0.),
            (199., (true, 120.), 79.),
            (60., (true, 60.), 0.),
        ];
        for (room, seen, unused) in cases {
            let told = Rc::new(Cell::new(None));
            let tell = told.clone();
            let tabs = fit_tabs(
                |_| [200., 120.],
                move |tight| {
                    let tell = move |area: Bounds<Pixels>| tell.set(Some((tight, area.size)));
                    canvas(move |area, _, _| tell(area), |_, (), _, _| {})
                        .size_full()
                        .into_any_element()
                },
            );
            let left = tabs.unused();
            cx.draw(point(px(0.), px(0.)), size(px(room), px(90.)), |_, _| {
                div().flex().w_full().child(tabs)
            });
            let (tight, width) = seen;
            let height = super::super::tab::TAB_HEIGHT;
            assert_eq!(
                told.get(),
                Some((tight, size(px(width), px(height)))),
                "{room}"
            );
            assert_eq!(left.get(), px(unused), "{room}");
        }
    }
}
