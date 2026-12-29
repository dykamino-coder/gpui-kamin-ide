//! What every panel is made of: its head, its small buttons, its tabs, the
//! switch between two views and the field.

mod fit;
mod over;
mod tab;
pub(crate) mod tree;

pub(crate) use fit::{FitTabs, Unused, fit_tabs};
pub(crate) use over::over_page;
pub(crate) use tab::{
    TAB_GAP, bare_width, close, label, named_width, pinned, tab, tab_strip, tab_width, tabs,
    unsaved,
};

use crate::colors::rgba;
use crate::ui::activate::Activate;
use crate::ui::follow::Follow;
use crate::ui::icon::ui_icon;
use crate::ui::motion::glide::{Axis, Ground, Strip};
use gpui::prelude::*;
use gpui::{AnyElement, App, Div, FontWeight, SharedString, Stateful, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;

/// The side of a button in a head, and in the row of a path.
pub(crate) const BUTTON: f32 = 30.0;
pub(crate) const SMALL: f32 = 26.0;

/// The head of a panel over its line.
pub(crate) fn head(p: &Palette) -> Div {
    div()
        .flex()
        .flex_shrink_0()
        .items_center()
        .gap(px(6.0))
        .h(px(m::PANEL_HEAD))
        .pl(px(m::SPACE_4))
        .pr(px(10.0))
        .border_b_1()
        .border_color(rgba(p.line))
}

/// A head that begins with tabs: the ground of a tab stands nearer to the edge
/// than a title does.
pub(crate) fn tab_head(p: &Palette) -> Div {
    head(p).pl(px(9.0))
}

/// The row of a tool that already stands under the head of its panel.
pub(crate) fn row() -> Div {
    div()
        .flex()
        .flex_shrink_0()
        .items_center()
        .gap(px(6.0))
        .h(px(m::PANEL_ROW))
        .pl(px(9.0))
        .pr(px(10.0))
}

/// The head of a tool: of the panel when the tool has it alone, a row when the
/// panel already has a head with tabs.
pub(crate) fn tool_head(alone: bool, p: &Palette) -> Div {
    if alone {
        head(p)
    } else {
        row().pl(px(m::SPACE_4))
    }
}

/// The name of a panel. It takes what the buttons leave.
pub(crate) fn title(text: impl Into<SharedString>, p: &Palette) -> Div {
    div().flex_1().min_w(px(0.)).overflow_hidden().child(
        div()
            .w_full()
            .truncate()
            .text_size(px(m::FS_TITLE))
            .letter_spacing(px(m::FS_TITLE * -0.006))
            .font_weight(FontWeight(560.0))
            .text_color(rgba(p.text_primary))
            .child(text.into()),
    )
}

/// How a small button stands.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Face {
    Plain,
    /// What it opened is on the screen.
    On,
    Off,
}

impl Face {
    /// Of a button that has something to do or not.
    pub(crate) fn of(enabled: bool) -> Self {
        if enabled { Self::Plain } else { Self::Off }
    }
}

/// A small square button without its action.
pub(crate) fn face(
    id: impl Into<SharedString>,
    icon: &str,
    side: f32,
    look: Face,
    p: &Palette,
) -> Stateful<Div> {
    let id = id.into();
    let (ink, bright) = (rgba(p.text_muted), rgba(p.text_primary));
    let (raise, on) = (rgba(p.raise), rgba(p.bg_surface));
    let glyph = ui_icon(icon, if side < BUTTON { 14.0 } else { 16.0 });
    let button = div()
        .id(id.clone())
        .group(id.clone())
        .size(px(side))
        .flex()
        .flex_shrink_0()
        .items_center()
        .justify_center()
        .rounded(px(m::RADIUS_SM));
    match look {
        Face::Plain => button.cursor_pointer().hover(move |s| s.bg(raise)).child(
            glyph
                .text_color(ink)
                .group_hover(id, move |s| s.text_color(bright)),
        ),
        Face::On => button
            .cursor_pointer()
            .bg(on)
            .child(glyph.text_color(bright)),
        Face::Off => button
            .opacity(0.4)
            .cursor(gpui::CursorStyle::OperationNotAllowed)
            .child(glyph.text_color(ink)),
    }
}

/// A small button that acts when it is pressed.
pub(crate) fn button(
    id: &'static str,
    icon: &str,
    tip: impl Into<SharedString>,
    side: f32,
    look: Face,
    p: &Palette,
    run: impl Fn(&mut App) + 'static,
) -> AnyElement {
    let tip: SharedString = tip.into();
    let button = face(id, icon, side, look, p).tooltip(crate::ui::tooltip::tooltip(tip));
    if look == Face::Off {
        // Tab goes past a button that does nothing.
        return button.into_any_element();
    }
    let button = button.on_press(move |_, cx| run(cx));
    crate::ui::focus_ring::focusable(button, id, m::RADIUS_SM, rgba(p.accent_primary))
        .into_any_element()
}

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

/// The ground of a field; a line of the accent stands around it while it is
/// written in.
pub(crate) fn field(focused: bool, p: &Palette) -> Div {
    let line = if focused {
        rgba(p.accent_primary)
    } else {
        gpui::transparent_black().into()
    };
    div()
        .flex()
        .items_center()
        .gap(px(m::SPACE_2))
        .h(px(32.0))
        .min_w(px(0.))
        .px(px(10.0))
        .rounded(px(9.0))
        .bg(rgba(p.raise))
        .border_1()
        .border_color(line)
        .text_size(px(m::FS_LINE))
        .text_color(rgba(p.text_primary))
}

/// The empty state of a panel: an icon, one line and what to do about it.
pub(crate) fn empty(
    icon: &str,
    line: impl Into<SharedString>,
    hint: Option<&'static str>,
    p: &Palette,
) -> Div {
    div()
        .size_full()
        .flex()
        .flex_col()
        .items_center()
        .justify_center()
        .gap(px(m::SPACE_1))
        .p(px(m::SPACE_5))
        .overflow_hidden()
        .text_center()
        .child(
            div()
                .mb(px(m::SPACE_2))
                .child(ui_icon(icon, 26.0).text_color(rgba(p.text_disabled))),
        )
        .child(
            div()
                .text_size(px(m::FS_LINE))
                .font_weight(FontWeight(560.0))
                .text_color(rgba(p.text_primary))
                .child(line.into()),
        )
        .children(hint.map(|hint| {
            div()
                .max_w(px(320.0))
                .text_size(px(m::FS_TAB))
                .text_color(rgba(p.text_muted))
                .child(hint)
        }))
}
