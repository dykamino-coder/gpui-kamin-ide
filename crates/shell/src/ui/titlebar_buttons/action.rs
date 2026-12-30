//! A button of the top strip with an icon, and perhaps a word beside it.

use crate::colors::rgba;
use crate::probe::registry::probe_area;
use crate::ui::activate::Activate;
use crate::ui::follow::Follow;
use crate::ui::motion::glide::{Ground, Strip};
use gpui::prelude::*;
use gpui::{App, Div, Rgba, SharedString, Stateful, Window, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;

/// A button of the strip without its icon and words. `filled`: its own ground,
/// while what it switches is on. It is also the group its content follows.
pub(crate) fn strip_button(
    id: &'static str,
    tip: &'static str,
    named: bool,
    filled: Option<Rgba>,
    // Whose highlight it shares; alone it has its own
    strip: Option<Strip>,
    p: &Palette,
    act: impl Fn(&mut Window, &mut App) + 'static,
) -> Stateful<Div> {
    let raise = rgba(p.raise);
    let button = div()
        .id(id)
        .group(id)
        .occlude() // the strip under it moves the window
        .relative()
        // Popovers open at these bounds
        .child(probe_area(id))
        .flex_shrink_0()
        .h(px(m::ICON_BUTTON_TITLEBAR))
        .map(|b| match named {
            true => b.px(px(11.0)).gap(px(7.0)),
            false => b.w(px(m::ICON_BUTTON_TITLEBAR)),
        })
        .flex()
        .items_center()
        .justify_center()
        .rounded(px(m::RADIUS_ITEM))
        .cursor_pointer()
        .when_some(filled, |b, ground| b.bg(ground));
    let button = match strip {
        Some(strip) => {
            let ground = filled.map_or(Ground::Hover(raise), |_| Ground::Own);
            strip.cell(button, id, ground)
        }
        None => button.hover(move |s| s.bg(raise)),
    };
    button
        .tooltip(crate::ui::tooltip::tooltip(tip))
        .on_press(act)
}

/// A button with an icon. The icon brightens with the button.
pub(crate) fn action_button(
    id: &'static str,
    tip: &'static str,
    p: &Palette,
    active: bool,
    on_click: impl Fn(&mut Window, &mut App) + 'static,
    // The icon and what stands beside it
    (icon, name): (gpui::Svg, Option<&'static str>),
    // Whose highlight it shares; alone it has its own
    strip: Option<Strip>,
) -> impl IntoElement {
    let bright = rgba(p.text_primary);
    let ink = rgba(if active {
        p.text_primary
    } else {
        p.text_secondary
    });
    let filled = active.then(|| rgba(p.raise));
    let btn = strip_button(id, tip, name.is_some(), filled, strip, p, on_click)
        .child(
            icon.text_color(ink)
                .group_hover(id, move |s| s.text_color(bright)),
        )
        .children(name.map(|name| {
            div()
                .text_size(px(m::FS_LINE))
                .text_color(ink)
                .follow("name", SharedString::from(id), bright)
                .child(name)
        }));
    crate::ui::focus_ring::focusable(
        btn,
        &format!("tb:{id}"),
        m::RADIUS_ITEM,
        rgba(p.accent_primary),
    )
}
