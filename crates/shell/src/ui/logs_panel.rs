//! The page of the output channels: their list and what the chosen one says.

use crate::events::CzEvent;
use crate::ui::activate::Activate;
use crate::ui::focus_ring::FocusRing;
pub use crate::ui::logs::system::system_panel;
use crate::ui::motion::glide::{Axis, Ground, Strip};
use gpui::prelude::*;
use gpui::{AnyElement, Entity, SharedString, div, px};
use gpui_component::input::InputState;
use gpui_component::scroll::ScrollableElement as _;
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

use crate::colors::rgba;
use crate::host_link::ShellEvent;
use crate::output_log::{OutputChannel, OutputChannels};

/// The channels share a highlight and the ground of the shown one.
const CHANNELS: Strip = Strip::new("log-channels", Axis::Down, m::RADIUS_ITEM);

/// The channels at the left, the shown one at the right.
pub fn logs_panel(
    output: &OutputChannels,
    filter: Option<(&Entity<InputState>, String)>,
    filter_focused: bool,
    // It also tells whether the reader is at the end.
    scroll: &gpui::ScrollHandle,
    tx: &Sender<ShellEvent>,
    p: &Palette,
) -> AnyElement {
    if output.channels.is_empty() {
        return div()
            .size_full()
            .flex()
            .flex_col()
            .items_center()
            .justify_center()
            .gap(px(m::SPACE_2))
            .p(px(m::SPACE_5))
            .text_color(rgba(p.text_muted))
            .child("No output channels yet.")
            .into_any_element();
    }
    let mut list = div()
        .id("log-channels")
        .flex()
        .flex_col()
        .size_full()
        .overflow_y_scrollbar()
        .gap(px(2.0));
    for c in &output.channels {
        let shown = output.active.as_deref() == Some(c.key.as_str());
        list = list.child(channel_row(c, shown, tx, p));
    }
    // The ground stands still while the rows scroll over it.
    let list = CHANNELS
        .around(list)
        .w(px(220.0))
        .flex_shrink_0()
        .min_h(px(0.));

    let right =
        crate::ui::logs::channel::channel_body(output, filter, filter_focused, scroll, tx, p);
    div()
        .flex()
        .gap(px(m::SPACE_3))
        .size_full()
        .min_h(px(0.))
        .child(list)
        .child(right)
        .into_any_element()
}

fn channel_row(c: &OutputChannel, shown: bool, tx: &Sender<ShellEvent>, p: &Palette) -> AnyElement {
    let (tx, key) = (tx.clone(), c.key.clone());
    let id = format!("och-{}", c.key);
    let bright = rgba(p.text_primary);
    let ground = Ground::of(shown, rgba(p.bg_surface), rgba(p.raise));
    let row = div().id(SharedString::from(id.clone()));
    CHANNELS
        .cell(row, id.clone(), ground)
        .focus_ring(&id, m::RADIUS_ITEM, rgba(p.accent_primary))
        .tooltip(crate::ui::tooltip::tooltip(format!(
            "{} · {}",
            c.extension_id, c.name
        )))
        .flex()
        .flex_col()
        .flex_shrink_0()
        .px(px(m::SPACE_3))
        .py(px(m::SPACE_2))
        .rounded(px(m::RADIUS_ITEM))
        .cursor_pointer()
        .text_color(if shown {
            bright
        } else {
            rgba(p.text_secondary)
        })
        .hover(move |s| s.text_color(bright))
        .on_press(move |_, _| {
            let _ = tx.try_send(ShellEvent::Cz(CzEvent::SelectOutputChannel(key.clone())));
        })
        .child(div().text_size(px(m::FS_LINE)).child(c.name.clone()))
        .child(
            div()
                .w_full()
                .truncate()
                .text_size(px(m::FS_XS))
                .text_color(rgba(p.text_muted))
                .child(c.extension_id.clone()),
        )
        .into_any_element()
}
