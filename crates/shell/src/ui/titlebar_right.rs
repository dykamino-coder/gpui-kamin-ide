//! The right end of the top strip: layout, DevTools and the window's buttons.

use crate::ui::icon::ui_icon;
use crate::ui::titlebar::TitlebarState;
use crate::ui::titlebar_buttons::{action_button, control_signs, controls, right_strip};
use gpui::prelude::*;
use gpui::{AnyElement, Window, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;

pub(crate) fn right_cluster(p: &Palette, state: &TitlebarState, window: &Window) -> AnyElement {
    let send = |event: crate::host_link::ShellEvent| {
        let tx = state.tx.clone();
        move |_: &mut Window, _: &mut gpui::App| {
            let _ = tx.try_send(event.clone());
        }
    };
    let (strip, maximized) = (right_strip(), window.is_maximized());
    div()
        .relative()
        .flex_shrink_0()
        .flex()
        .items_center()
        .gap(px(m::SPACE_1))
        .h_full()
        .child(strip.ground())
        // Without the sidebar there is always room: a person in the Zen mode
        // finds the way back in the smallest window.
        .when(state.room.tools(), |row| {
            row.child(
                div()
                    .flex()
                    .items_center()
                    .child(crate::ui::zen_button::zen_button(
                        state.zen,
                        state.room.full(),
                        &state.tx,
                        strip,
                        p,
                    ))
                    .when(state.switch_width > 0.0, |pair| {
                        pair.child(crate::ui::zen_button::switch(state, strip, p))
                    }),
            )
        })
        // Neither the panels it shows and hides nor the sidebar with its Style
        // row are there in the Zen mode.
        .when(state.zen && state.room.tools(), |right| {
            right.child(action_button(
                crate::ui::style::STRIP_BUTTON,
                "Themes, icons and background",
                p,
                state.style_open,
                send(crate::host_link::ShellEvent::ToggleStyleWindow),
                (ui_icon("palette", 16.0), None),
                Some(strip),
            ))
        })
        .when(!state.zen && state.room.tools(), |row| {
            row.child(action_button(
                "layout-toggles",
                "Layout panels",
                p,
                state.layout_popover_open,
                send(crate::host_link::ShellEvent::ToggleLayoutPopover),
                (ui_icon("layout-panel-left", 16.0), None),
                Some(strip),
            ))
        })
        .when(state.room.full(), |row| {
            row.child(action_button(
                "devtools",
                "Open the developer tools",
                p,
                false,
                send(crate::host_link::ShellEvent::TitlebarDevtools),
                (ui_icon("bug", 16.0), Some("DevTools")),
                Some(strip),
            ))
        })
        .child(controls(maximized, p).ml(px(6.0)))
        .child(strip.over(control_signs(maximized, p)))
        .into_any_element()
}
