//! One value of the status bar: a sign, a text, a tip.

use crate::colors::rgba;
use crate::ui::activate::Activate;
use crate::ui::follow::Follow;
use crate::ui::icon::ui_icon;
use crate::ui::motion::glide::{Axis, Ground, Strip};
use gpui::prelude::*;
use gpui::{AnyElement, SharedString, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;

/// Half of the distance between two values.
pub(crate) const SIDE: f32 = 9.0;

/// What stands before the text.
pub(crate) enum Sign {
    None,
    Dot(gpui::Rgba),
    Icon(&'static str, gpui::Rgba),
}

pub(crate) const STATUS: Strip = Strip::new("status-items", Axis::Across, m::RADIUS_XS);
pub(crate) const GAP: f32 = 7.0;
pub(crate) const FONT: f32 = 12.3;

pub(crate) fn item(
    sign: Sign,
    label: impl Into<SharedString>,
    tip: &'static str,
    p: &Palette,
    run: Option<Box<dyn Fn()>>,
) -> AnyElement {
    entry(STATUS, sign, label, tip, p, run)
}

pub(crate) fn entry(
    strip: Strip,
    sign: Sign,
    label: impl Into<SharedString>,
    tip: &'static str,
    p: &Palette,
    run: Option<Box<dyn Fn()>>,
) -> AnyElement {
    let bright = rgba(p.text_primary);
    let id = SharedString::from(tip);
    let mut el = div()
        .id(id.clone())
        .group(id.clone())
        .relative()
        .when(tip == "Active extensions", |d| {
            d.child(crate::probe::registry::probe_area("status-item"))
        })
        .flex()
        // Never narrower than the text: it would go to a second line.
        .flex_shrink_0()
        .items_center()
        .gap(px(GAP))
        .px(px(SIDE))
        .tooltip(crate::ui::tooltip::tooltip(tip));
    el = match sign {
        Sign::None => el,
        Sign::Dot(ink) => el.child(div().flex_shrink_0().size(px(7.0)).rounded_full().bg(ink)),
        Sign::Icon(name, ink) => el.child(
            ui_icon(name, 14.0)
                .text_color(ink)
                .group_hover(id.clone(), move |s| s.text_color(bright)),
        ),
    };
    let el = el.child(div().child(label.into()).follow("name", id, bright));
    control(
        strip,
        el,
        &format!("sbi:{tip}"),
        Ground::Hover(rgba(p.raise)),
        p,
        run,
    )
}

/// Built-in indicators, extension commands and the update pill share one track.
/// Passive values and downloads in progress stay out of the focus order.
pub(crate) fn control(
    strip: Strip,
    el: gpui::Stateful<gpui::Div>,
    id: &str,
    ground: Ground,
    p: &Palette,
    run: Option<Box<dyn Fn()>>,
) -> AnyElement {
    let el = strip.cell(el, SharedString::from(id.to_owned()), ground);
    let Some(run) = run else {
        return el.into_any_element();
    };
    crate::ui::focus_ring::focusable(
        el.cursor_pointer().on_press(move |_, _| run()),
        id,
        m::RADIUS_XS,
        rgba(p.accent_primary),
    )
    .into_any_element()
}
