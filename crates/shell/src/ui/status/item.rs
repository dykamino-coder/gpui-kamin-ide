//! One value of the status bar: a sign, a text, a tip.

use crate::colors::rgba;
use crate::ui::activate::Activate;
use crate::ui::follow::Follow;
use crate::ui::icon::ui_icon;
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

/// `run` makes a button of it. One that only tells something is not in the order
/// of Tab.
pub(crate) const STATUS: crate::ui::motion::glide::Strip = crate::ui::motion::glide::Strip::new(
    "status-items",
    crate::ui::motion::glide::Axis::Across,
    m::RADIUS_XS,
);

pub(crate) fn item(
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
        .gap(px(7.0))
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
    let el = STATUS.cell(
        el,
        id.clone(),
        crate::ui::motion::glide::Ground::Hover(rgba(p.raise)),
    );
    let el = el.child(div().child(label.into()).follow("name", id, bright));
    let Some(run) = run else {
        return el.into_any_element();
    };
    crate::ui::focus_ring::focusable(
        el.cursor_pointer().on_press(move |_, _| run()),
        &format!("sbi:{tip}"),
        m::RADIUS_XS,
        rgba(p.accent_primary),
    )
    .into_any_element()
}
