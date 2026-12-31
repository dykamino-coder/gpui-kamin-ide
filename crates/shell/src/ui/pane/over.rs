//! A head that lies over a page: the page fills the whole panel and draws in
//! what the tabs and the buttons leave of the head.

use gpui::prelude::*;
use gpui::{AnyElement, Bounds, Div, Pixels, canvas, div, px};
use std::cell::Cell;
use std::rc::Rc;

/// The page keeps at least this much, so that its buttons can be pressed.
const LEAST: f32 = 116.0;

/// The panel of the page `view`. `head`: an empty head, `left` and `right`:
/// what the program puts into it; `unused` of the left is the page's too.
pub(crate) fn over_page(
    view: String,
    head: Div,
    left: AnyElement,
    unused: super::Unused,
    right: Option<AnyElement>,
    page: AnyElement,
) -> AnyElement {
    let panel: Rc<Cell<Bounds<Pixels>>> = Rc::default();
    let whole = panel.clone();
    let whole = canvas(move |area, _, _| whole.set(area), |_, _, _, _| {});
    let free = canvas(
        move |mut area: Bounds<Pixels>, _, _| {
            area.origin.x -= unused.get();
            area.size.width += unused.get();
            crate::web::page_head::place(&view, panel.get(), area);
        },
        |_, _, _, _| {},
    );
    let part = |part| div().flex().items_center().child(part);
    let head = head
        .absolute()
        .top_0()
        .left_0()
        .right_0()
        .child(whole.absolute().inset_0())
        .child(part(left).min_w(px(0.)))
        .child(
            div()
                .flex_1()
                .h_full()
                .min_w(px(LEAST))
                .child(free.size_full()),
        )
        .children(right.map(|right| part(right).flex_shrink_0().occlude()));
    div()
        .relative()
        .size_full()
        .min_h(px(0.))
        .rounded(px(kamin_metrics::panel_body_radius()))
        .overflow_hidden()
        .child(page)
        .child(head)
        .into_any_element()
}
