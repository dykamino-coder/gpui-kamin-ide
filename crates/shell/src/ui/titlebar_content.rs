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

/// Zen replaces the sidebar toggle with the hidden rail's Customize button.
/// The command button stands in for the sidebar's search field in both modes.
pub(crate) fn left_cluster(p: &Palette, state: &TitlebarState) -> AnyElement {
    let send = |event: ShellEvent| {
        let tx = state.tx.clone();
        move |_: &mut gpui::Window, _: &mut gpui::App| {
            let _ = tx.try_send(event.clone());
        }
    };
    let (id, tip, event, icon) = if state.zen {
        (
            "zen-customize",
            "Customize",
            ShellEvent::Cz(crate::events::CzEvent::ToggleCustomize),
            gpui::svg()
                .path(crate::ui::activity::glyphs::CUSTOMIZE)
                .flex_shrink_0()
                .size(px(16.0)),
        )
    } else {
        (
            "toggle-sidebar",
            if state.sidebar_visible {
                "Hide sidebar"
            } else {
                "Show sidebar"
            },
            ShellEvent::ToggleSidebar,
            ui_icon("panel-left", 16.0),
        )
    };
    div()
        .relative()
        .flex_shrink_0()
        .flex()
        .items_center()
        .gap(px(m::SPACE_1))
        .child(probe_area("left-cluster"))
        .child(action_button(
            id,
            tip,
            p,
            false,
            send(event),
            (icon, None),
            Some(crate::ui::tabs::chip_style::TABS),
        ))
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

/// Behind the tabs stand "+" and at least so much place that moves the window.
const BESIDE: f32 = 38.0 + 24.0;

/// The place of `tabs_row`.
pub(crate) fn tabs_slot(
    p: &Palette,
    state: &TitlebarState,
    tabs: Option<AnyElement>,
) -> AnyElement {
    div()
        .relative()
        .child(probe_area("tabs-slot"))
        .flex_1()
        .min_w(px(0.))
        .h_full()
        .px(px(if state.room.full() { m::SPACE_2 } else { 0.0 }))
        .mr(px(crate::ui::zen_button::switch_room(state.switch_out)))
        .children(tabs)
        .text_color(rgba(p.text_muted))
        .into_any_element()
}

/// The tabs, "+" behind the last one, and the rest that moves the window.
/// `full`: there is place for more than the button of the hidden tabs.
pub(crate) fn tabs_row(
    p: &'static Palette,
    tx: smol::channel::Sender<ShellEvent>,
    full: bool,
    tabs: impl FnOnce(f32, &mut gpui::Window, &gpui::App) -> AnyElement + 'static,
) -> AnyElement {
    crate::ui::tabs::room::in_room(move |width, window, cx| {
        let room = if full { width - BESIDE } else { 0.0 };
        div()
            .flex()
            .items_center()
            .size_full()
            .overflow_hidden()
            .child(tabs(room, window, cx))
            .when(full, |row| {
                row.child(action_button(
                    "new-session",
                    "New session…",
                    p,
                    false,
                    move |_, _| {
                        let (x, y) = centre("new-session");
                        let _ = tx.try_send(ShellEvent::ToggleNewSessionMenu(x, y));
                    },
                    (ui_icon("plus", 16.0), None),
                    Some(crate::ui::tabs::chip_style::TABS),
                ))
                .child(div().flex_1().min_w(px(24.0)).h_full())
            })
            .into_any_element()
    })
    .into_any_element()
}
