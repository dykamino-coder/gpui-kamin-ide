//! The switch between two or more views of a panel.

use crate::colors::rgba;
use crate::ui::follow::Follow;
use crate::ui::motion::glide::{Axis, Ground, Strip};
use gpui::prelude::*;
use gpui::{Div, SharedString, Stateful, div, px};
use kamin_theme::Palette;

/// The views of the switch `name`: the ground of the chosen one flows to the
/// next.
pub(crate) const fn switch_strip(name: &'static str) -> Strip {
    Strip::new(name, Axis::Across, 7.0)
}

/// The ground of a switch between views; its items stand side by side, then
/// comes the layer of `strip`.
pub(crate) fn switch(strip: Strip, p: &Palette) -> Div {
    div()
        .relative()
        .flex()
        .flex_shrink_0()
        .p(px(2.0))
        .rounded(px(9.0))
        .bg(rgba(p.raise))
        .child(strip.ground())
}

/// One view of a switch.
pub(crate) fn switch_item(
    strip: Strip,
    id: impl Into<SharedString>,
    text: impl Into<SharedString>,
    on: bool,
    p: &Palette,
) -> Stateful<Div> {
    let (id, bright) = (id.into(), rgba(p.text_primary));
    let ground = if on {
        Ground::Chosen(rgba(p.bg_surface))
    } else {
        Ground::Own
    };
    let item = div().id(id.clone()).group(id.clone());
    strip
        .cell(item, id.clone(), ground)
        .flex()
        .flex_shrink_0()
        .items_center()
        .h(px(26.0))
        .px(px(11.0))
        .rounded(px(7.0))
        .text_size(px(12.8))
        .whitespace_nowrap()
        .cursor_pointer()
        .text_color(if on { bright } else { rgba(p.text_muted) })
        .child(div().follow("name", id, bright).child(text.into()))
}
