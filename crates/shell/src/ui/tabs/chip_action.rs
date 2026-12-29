//! The button at the right end of a session tab.

use crate::colors::{rgba, tint};
use crate::host_link::ShellEvent;
use crate::ui::activate::Activate;
use crate::ui::focus_ring::FocusRing;
use gpui::prelude::*;
use gpui::{AnyElement, SharedString, div, px};
use kamin_theme::Palette;

/// The icon of putting a chat to sleep.
pub(crate) const DISCONNECT: &str = "unplug";
/// The side of the button and the gap before it.
const SIDE: f32 = 22.0;
pub(super) const GAP: f32 = 9.0;

/// The chat leaves the open ones and the memory.
pub(crate) fn put_to_sleep(tx: &smol::channel::Sender<ShellEvent>, id: &str) {
    let _ = tx.try_send(ShellEvent::LocalSessionClosed(id.to_owned()));
    let _ = tx.try_send(ShellEvent::HostRpc(
        "kamin:sessions:deactivate",
        vec![serde_json::json!(id)],
        None,
    ));
}

/// A button of a tab: it comes with the pointer.
pub(crate) fn chip_action(
    id: String,
    icon: &'static str,
    tip: &'static str,
    group: SharedString,
    p: &Palette,
    on_click: impl Fn() + 'static,
    always: bool,
) -> AnyElement {
    let hover_bg = tint(rgba(p.text_primary), 0.14);
    let (quiet, bright) = (rgba(p.text_muted), rgba(p.text_primary));
    let own: SharedString = format!("chipact-{id}").into();
    let icon = crate::ui::icon::ui_icon(icon, 14.0)
        .text_color(quiet)
        .group_hover(own.clone(), move |s| s.text_color(bright));
    div()
        .id(SharedString::from(id.clone()))
        .focus_ring(&format!("chipact:{id}"), 7.0, rgba(p.accent_primary))
        .flex_shrink_0()
        .size(px(SIDE))
        .flex()
        .items_center()
        .justify_center()
        .rounded(px(7.0))
        .group(own)
        .cursor_pointer()
        // One that is not seen leaves its place to the name
        .when(!always, |d| {
            d.w(px(0.0))
                .ml(px(-GAP))
                .overflow_hidden()
                .invisible()
                .group_hover(group, |s| s.visible().w(px(SIDE)).ml(px(0.0)))
        })
        .hover(move |s| s.bg(hover_bg))
        .tooltip(crate::ui::tooltip::tooltip(tip))
        .on_press(move |_, _| on_click())
        .child(icon)
        .into_any_element()
}
