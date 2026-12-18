//! Единый резерв полосы прокрутки и правый край содержимого PROJECTS.

use gpui::prelude::*;
use gpui::{ScrollHandle, div, px};
use gpui_component::scroll::ScrollableElement as _;
use kamin_metrics as m;

/// gap_wrap: 4px с каждой стороны; список: 4px слева, 12px справа.
pub(crate) const LIST_INSETS: f32 = 8. + m::SPACE_1 + m::SPACE_3;
/// Внутренний отступ строки вместе с рамкой — один для времени, pin и count.
pub(crate) const TRAILING_INSET: f32 = m::SIDEBAR_ROW_PAD_X + 1.;

pub(crate) fn scroll_list(
    scroll: &ScrollHandle,
) -> impl ParentElement + Styled + gpui::IntoElement {
    div()
        .flex_1()
        .min_h(px(0.))
        .w_full()
        .min_w(px(0.))
        .flex()
        .flex_col()
        // Overlay-полоса не участвует в layout. Резерв хранится у списка,
        // поэтому наличие полосы и hover не меняют ширину ни одного вида строк.
        .pl(px(m::SPACE_1))
        .pr(px(m::SPACE_3))
        .overflow_y_scrollbar_with(scroll)
}
