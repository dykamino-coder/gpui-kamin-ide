//! The switch between two or more views of a panel.

use crate::colors::rgba;
use crate::ui::focus_ring::FocusRing;
use crate::ui::motion::glide::{Axis, Ground, Strip};
use gpui::prelude::*;
use gpui::{Div, SharedString, div, px};
use kamin_theme::Palette;

pub(crate) const SWITCH_INSET: f32 = 2.0;
const EDGE: f32 = 9.0;
const KNOB: f32 = EDGE - SWITCH_INSET;

/// The views of the switch `name`: the ground of the chosen one flows to the
/// next.
pub(crate) const fn switch_strip(name: &'static str) -> Strip {
    Strip::new(name, Axis::Across, KNOB)
}

/// The ground of a switch between views; its items stand side by side, then
/// comes the layer of `strip`.
pub(crate) fn switch(strip: Strip, p: &Palette) -> Div {
    div()
        .relative()
        .flex()
        .flex_shrink_0()
        .p(px(SWITCH_INSET))
        .rounded(px(EDGE))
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
) -> impl IntoElement + StatefulInteractiveElement + ParentElement + Styled {
    let id = id.into();
    switch_cell(strip, id.clone(), on, p).child(strip.label(id, text.into(), rgba(p.text_primary)))
}

/// A segment with custom content, such as a sign and an optional label.
pub(crate) fn switch_cell(
    strip: Strip,
    id: SharedString,
    on: bool,
    p: &Palette,
) -> impl IntoElement + StatefulInteractiveElement + ParentElement + Styled {
    let bright = rgba(p.text_primary);
    let ground = if on {
        Ground::Chosen(rgba(p.bg_surface))
    } else {
        Ground::Hover(crate::colors::tint(bright, 0.07))
    };
    let item = div().id(id.clone()).group(id.clone());
    strip
        .cell(item, id.clone(), ground)
        .flex()
        .flex_shrink_0()
        .items_center()
        .h(px(26.0))
        .px(px(11.0))
        .rounded(px(KNOB))
        .text_size(px(12.8))
        .whitespace_nowrap()
        .cursor_pointer()
        .text_color(rgba(p.text_muted))
        .focus_ring(&id, KNOB, rgba(p.accent_primary))
}
