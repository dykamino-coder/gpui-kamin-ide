//! The left end of the top strip and the session tabs.

use crate::colors::rgba;
use crate::host_link::ShellEvent;
use crate::probe::registry::probe_area;
use crate::ui::activate::centre;
use crate::ui::icon::ui_icon;
use crate::ui::titlebar::TitlebarState;
use crate::ui::titlebar_buttons::action_button;
use gpui::prelude::*;
use gpui::{AnyElement, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;

/// Shows and hides the sidebar. While it is hidden its command field is too,
/// so the field stands here as a button.
pub(crate) fn left_cluster(p: &Palette, state: &TitlebarState) -> AnyElement {
    let send = |event: ShellEvent| {
        let tx = state.tx.clone();
        move |_: &mut gpui::Window, _: &mut gpui::App| {
            let _ = tx.try_send(event.clone());
        }
    };
    let tip = if state.sidebar_visible {
        "Hide sidebar"
    } else {
        "Show sidebar"
    };
    div()
        .relative()
        .flex_shrink_0()
        .flex()
        .items_center()
        .gap(px(m::SPACE_1))
        .child(probe_area("left-cluster"))
        .when(!state.zen, |left| {
            left.child(action_button(
                "toggle-sidebar",
                tip,
                p,
                false,
                send(ShellEvent::ToggleSidebar),
                (ui_icon("panel-left", 16.0), None),
                Some(crate::ui::tabs::chip_style::TABS),
            ))
        })
        .when(!state.sidebar_shown, |el| {
            el.child(action_button(
                "command-search",
                "Open command palette (Ctrl+Shift+P)",
                p,
                false,
                send(ShellEvent::TogglePalette),
                (ui_icon("search", 16.0), None),
                Some(crate::ui::tabs::chip_style::TABS),
            ))
        })
        .into_any_element()
}

/// The tabs, "+" behind the last one, and the rest that moves the window.
pub(crate) fn tabs_slot(
    p: &Palette,
    state: &TitlebarState,
    tabs: Option<AnyElement>,
) -> AnyElement {
    div()
        .relative()
        // Its width decides how many tabs fit (`state::chrome`)
        .child(probe_area("tabs-slot"))
        .flex_1()
        .min_w(px(0.))
        .h_full()
        .px(px(if state.room.full() { m::SPACE_2 } else { 0.0 }))
        .children(tabs.map(|tabs| {
            div()
                .flex()
                .items_center()
                .size_full()
                .overflow_hidden()
                .child(tabs)
                .when(state.room.full(), |row| {
                    row.child(action_button(
                        "new-session",
                        "New session…",
                        p,
                        false,
                        {
                            let tx = state.tx.clone();
                            move |_, _| {
                                let (x, y) = centre("new-session");
                                let _ = tx.try_send(ShellEvent::ToggleNewSessionMenu(x, y));
                            }
                        },
                        (ui_icon("plus", 16.0), None),
                        Some(crate::ui::tabs::chip_style::TABS),
                    ))
                    .child(div().flex_1().min_w(px(24.0)).h_full())
                })
        }))
        .text_color(rgba(p.text_muted))
        .into_any_element()
}
