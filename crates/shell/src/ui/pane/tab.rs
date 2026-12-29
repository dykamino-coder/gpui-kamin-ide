//! A tab in the head of a panel: of a tool, of a file, of a shell.

use crate::colors::rgba;
use crate::ui::follow::Follow;
use crate::ui::icon::ui_icon;
use crate::ui::motion::glide::{Axis, Ground, Strip};
use gpui::prelude::*;
use gpui::{Div, SharedString, Stateful, Window, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;

pub(crate) const TAB_HEIGHT: f32 = 30.0;
/// Between two tabs.
pub(crate) const TAB_GAP: f32 = 2.0;
const PAD: f32 = 10.0;
const GAP: f32 = 7.0;
/// The icon, the pin and the button that closes.
const ICON: f32 = 16.0;
const PIN: f32 = 13.0;
const CLOSE: f32 = 18.0;
/// The button stands nearer to the edge than a name does.
const CLOSE_OUT: f32 = 4.0;
/// The mark of a file that is not saved.
const DOT: f32 = 7.0;

/// The tabs of one head share the highlight and the ground of the active one.
pub(crate) fn tab_strip(name: &str) -> Strip {
    Strip::named(name, Axis::Across, m::RADIUS_SM)
}

/// The tabs `items` in their head: they take what the buttons leave.
pub(crate) fn tabs(strip: Strip, items: impl IntoElement) -> Div {
    strip
        .around(items)
        .flex()
        .items_center()
        .flex_1()
        .min_w(px(0.))
}

pub(crate) fn tab(id: SharedString, strip: Strip, active: bool, p: &Palette) -> Stateful<Div> {
    let tab = div().id(id.clone()).group(id.clone());
    strip
        .cell(tab, id, Ground::of(active, rgba(p.raise), rgba(p.raise)))
        .flex()
        .flex_shrink_0()
        .items_center()
        .gap(px(GAP))
        .h(px(TAB_HEIGHT))
        .px(px(PAD))
        .rounded(px(m::RADIUS_SM))
        .text_size(px(m::FS_TAB))
        .whitespace_nowrap()
        .cursor_pointer()
        .text_color(rgba(if active { p.text_primary } else { p.text_muted }))
}

/// The name in the tab `tab`. It brightens with the tab.
pub(crate) fn label(
    name: impl Into<SharedString>,
    tab: SharedString,
    active: bool,
    p: &Palette,
) -> Stateful<Div> {
    let color = if active { p.text_primary } else { p.text_muted };
    div()
        .whitespace_nowrap()
        .text_color(rgba(color))
        .follow("name", tab, rgba(p.text_primary))
        .child(name.into())
}

/// The mark of a file that is not saved.
pub(crate) fn unsaved(p: &Palette) -> Div {
    div()
        .flex_shrink_0()
        .size(px(DOT))
        .rounded_full()
        .bg(rgba(p.accent_orange))
}

pub(crate) fn pinned(p: &Palette) -> gpui::Svg {
    ui_icon("pin", PIN).text_color(rgba(p.text_muted))
}

/// The button that closes a tab: on the active one and under the pointer.
pub(crate) fn close(
    id: SharedString,
    group: SharedString,
    active: bool,
    focused: bool,
    p: &Palette,
) -> Stateful<Div> {
    let ground = rgba(p.bg_surface);
    let (ink, bright) = (rgba(p.text_muted), rgba(p.text_primary));
    div()
        .id(id.clone())
        .group(id.clone())
        .size(px(CLOSE))
        .mr(px(-CLOSE_OUT))
        .flex()
        .flex_shrink_0()
        .items_center()
        .justify_center()
        .rounded(px(5.0))
        .cursor_pointer()
        .hover(move |s| s.bg(ground))
        .when(!active && !focused, |d| {
            d.opacity(0.0).group_hover(group, |s| s.opacity(1.0))
        })
        .child(
            ui_icon("x", ICON)
                .text_color(ink)
                .group_hover(id, move |s| s.text_color(bright)),
        )
}

/// How wide a tab with only an icon is.
pub(crate) fn bare_width(icon: f32) -> f32 {
    PAD + icon + PAD
}

/// How wide a tab with only an icon and a name is.
pub(crate) fn named_width(name: &str, icon: f32, window: &mut Window) -> f32 {
    let weight = gpui::FontWeight(crate::ui::typo::UI_WEIGHT);
    let name = crate::ui::text_fit::measure_as(name, m::FS_TAB, weight, window);
    PAD + icon + GAP + name + PAD
}

/// How wide the tab of a file is.
pub(crate) fn tab_width(name: &str, is_pinned: bool, dirty: bool, window: &mut Window) -> f32 {
    let name = crate::ui::text_fit::measure_as(
        name,
        m::FS_TAB,
        gpui::FontWeight(crate::ui::typo::UI_WEIGHT),
        window,
    );
    let extra = |shown: bool, width: f32| if shown { width + GAP } else { 0.0 };
    PAD + extra(is_pinned, PIN) + ICON + GAP + name + extra(dirty, DOT) + GAP + CLOSE - CLOSE_OUT
        + PAD
}
