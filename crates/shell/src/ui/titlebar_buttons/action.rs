//! A button of the top strip with an icon, and perhaps a word beside it.

use crate::colors::rgba;
use crate::probe::registry::probe_area;
use crate::ui::activate::Activate;
use crate::ui::follow::Follow;
use crate::ui::motion::glide::{Ground, Strip};
use gpui::prelude::*;
use gpui::{App, SharedString, Window, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;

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
    let (hover_bg, bright) = (rgba(p.raise), rgba(p.text_primary));
    let ink = rgba(if active {
        p.text_primary
    } else {
        p.text_secondary
    });
    let group = SharedString::from(format!("qa-{id}"));
    let btn = div()
        .id(id)
        .group(group.clone())
        .occlude() // the strip under it moves the window
        .relative()
        // Popovers open at these bounds
        .child(probe_area(id))
        .flex_shrink_0()
        .h(px(m::ICON_BUTTON_TITLEBAR))
        .map(|b| match name {
            Some(_) => b.px(px(11.0)).gap(px(7.0)),
            None => b.w(px(m::ICON_BUTTON_TITLEBAR)),
        })
        .flex()
        .items_center()
        .justify_center()
        .rounded(px(m::RADIUS_ITEM))
        .cursor_pointer()
        .when(active, |b| b.bg(hover_bg))
        .map(|b| match strip {
            Some(strip) => {
                let ground = if active {
                    Ground::Own
                } else {
                    Ground::Hover(hover_bg)
                };
                strip.cell(b, id, ground)
            }
            None => b.hover(move |s| s.bg(hover_bg)),
        })
        .tooltip(crate::ui::tooltip::tooltip(tip))
        .on_press(move |w, cx| on_click(w, cx))
        .child(
            icon.text_color(ink)
                .group_hover(group.clone(), move |s| s.text_color(bright)),
        )
        .children(name.map(|name| {
            div()
                .text_size(px(m::FS_LINE))
                .text_color(ink)
                .follow("name", group, bright)
                .child(name)
        }));
    crate::ui::focus_ring::focusable(
        btn,
        &format!("tb:{id}"),
        m::RADIUS_ITEM,
        rgba(p.accent_primary),
    )
}
