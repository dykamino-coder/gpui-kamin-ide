//! The rows of a menu: one look for every list of the window. The ground under
//! the pointer goes from row to row (`motion::glide`).

use super::item::Item;
use super::place::{Place, Width};
use super::sheet::Sheet;
use crate::colors::rgba;
use crate::ui::activate::Activate;
use crate::ui::focus_ring::focusable;
use crate::ui::icon::ui_icon;
use crate::ui::motion::glide::{Axis, Strip};
use gpui::prelude::*;
use gpui::{AnyElement, App, ScrollHandle, SharedString, Window, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;

/// Between the edge of a sheet and its rows.
pub(crate) const PAD: f32 = 6.0;
pub(crate) const ROW_H: f32 = 34.0;
pub(crate) const ROW_RADIUS: f32 = 10.0;
pub(crate) const ICON: f32 = 16.0;
const FS_KEYS: f32 = 11.0;

/// A list of rows and its colours, which are those of what lies on glass.
#[derive(Clone, Copy)]
pub(crate) struct Menu {
    pub(crate) strip: Strip,
    pub(crate) p: &'static Palette,
    pub(crate) name: &'static str,
}

impl Menu {
    pub(crate) fn new(name: &'static str) -> Self {
        let strip = Strip::new(name, Axis::Down, ROW_RADIUS);
        let p = kamin_theme::current_on_glass();
        Self { strip, p, name }
    }

    pub(crate) fn item(self, id: impl Into<SharedString>, label: impl Into<SharedString>) -> Item {
        Item::new(self, id.into(), label.into())
    }

    /// A line between groups of rows.
    pub(crate) fn rule(self) -> AnyElement {
        div()
            .flex_shrink_0()
            .h(px(1.0))
            .mx(px(10.0))
            .my(px(PAD))
            .bg(rgba(self.p.glass.line))
            .into_any_element()
    }

    /// The heading of a group of rows; the caller may add to its right end.
    pub(crate) fn heading(self, text: impl Into<SharedString>) -> gpui::Div {
        div()
            .flex_shrink_0()
            .h(px(26.0))
            .px(px(10.0))
            .flex()
            .items_center()
            .justify_between()
            .text_size(px(FS_KEYS))
            .font_weight(gpui::FontWeight(560.0))
            .letter_spacing(px(FS_KEYS * 0.075))
            .text_color(rgba(self.p.glass.ink_3))
            .child(text.into())
    }

    /// What a list without rows says.
    pub(crate) fn nothing(self, text: impl Into<SharedString>) -> AnyElement {
        div()
            .flex_shrink_0()
            .min_h(px(ROW_H))
            .px(px(10.0))
            .flex()
            .items_center()
            .text_color(rgba(self.p.glass.ink_3))
            .child(text.into())
            .into_any_element()
    }

    /// The rows in a box that scrolls when they do not fit.
    pub(crate) fn list(
        self,
        scroll: Option<&ScrollHandle>,
        rows: impl IntoIterator<Item = AnyElement>,
    ) -> gpui::Div {
        let mut list = div()
            .id(SharedString::from(format!("{}-list", self.name)))
            .min_h(px(0.0))
            .flex()
            .flex_col()
            .p(px(PAD))
            .overflow_y_scroll();
        if let Some(scroll) = scroll {
            list = list.track_scroll(scroll);
        }
        self.strip
            .around(list.children(rows))
            .min_h(px(0.0))
            .flex()
            .flex_col()
    }

    /// The whole menu.
    pub(crate) fn sheet(
        self,
        place: Place,
        least: f32,
        rows: impl IntoIterator<Item = AnyElement>,
    ) -> Sheet {
        Sheet::new(self.name, place, Width::AtLeast(least), self.p).child(self.list(None, rows))
    }
}

/// The keys of a command.
pub(crate) fn keys(text: impl Into<SharedString>, p: &Palette) -> gpui::Div {
    div()
        .flex_shrink_0()
        .h(px(18.0))
        .px(px(6.0))
        .flex()
        .items_center()
        .rounded(px(6.0))
        .bg(rgba(p.glass.fill))
        .text_size(px(FS_KEYS))
        .font_weight(gpui::FontWeight::MEDIUM)
        .text_color(rgba(p.glass.ink_3))
        .child(text.into())
}

/// The upper line of a sheet: its name, with what the caller adds to the right.
pub(crate) fn head(title: impl Into<SharedString>, p: &Palette) -> gpui::Div {
    let title = div()
        .flex_1()
        .min_w(px(0.0))
        .truncate()
        .text_size(px(m::FS_TITLE))
        .font_weight(gpui::FontWeight(560.0))
        .letter_spacing(px(m::FS_TITLE * -0.01))
        .text_color(rgba(p.glass.ink))
        .child(title.into());
    div()
        .flex_shrink_0()
        .h(px(48.0))
        .pl(px(16.0))
        .pr(px(10.0))
        .flex()
        .items_center()
        .gap(px(8.0))
        .child(title)
}

/// A square button with an icon on a sheet. `on`: what it switches is on.
pub(crate) fn icon_button(
    id: impl Into<SharedString>,
    icon: &str,
    hint: &'static str,
    on: bool,
    p: &Palette,
    act: impl Fn(&mut Window, &mut App) + 'static,
) -> AnyElement {
    let id: SharedString = id.into();
    let g = &p.glass;
    let (bright, fill, accent) = (rgba(g.ink), rgba(g.fill_2), rgba(p.accent_primary));
    let quiet = if on { accent } else { rgba(g.ink_3) };
    let group: SharedString = format!("ib-{id}").into();
    let button = div()
        .id(id.clone())
        .group(group.clone())
        .flex_shrink_0()
        .size(px(26.0))
        .flex()
        .items_center()
        .justify_center()
        .rounded(px(m::RADIUS_SM))
        .cursor_pointer()
        .hover(move |s| s.bg(fill))
        .tooltip(crate::ui::tooltip::tooltip(hint))
        .on_press(act)
        .child(
            ui_icon(icon, 15.0)
                .text_color(quiet)
                .group_hover(group, move |s| {
                    s.text_color(if on { accent } else { bright })
                }),
        );
    focusable(button, &id, m::RADIUS_SM, accent).into_any_element()
}
