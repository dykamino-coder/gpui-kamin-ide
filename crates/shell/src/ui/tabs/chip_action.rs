//! The button at the right end of a session tab.

use crate::colors::{rgba, tint};
use crate::host_link::ShellEvent;
use crate::ui::ds::buttons;
use crate::ui::session_tabs::Tx;
use gpui::prelude::*;
use gpui::{AnyElement, SharedString, div, px};
use kamin_metrics::controls::CHAT_TILE_RADIUS;
use kamin_theme::Palette;

/// The icon of putting a chat to sleep.
pub(crate) const DISCONNECT: &str = "unplug";
/// The side of the button and the gap before it.
pub(super) const SIDE: f32 = 22.0;
pub(super) const GAP: f32 = 9.0;
/// Extra width charged to each open tab, regardless of focus.
pub(crate) const RESERVED: f32 = SIDE + GAP;

/// The chat leaves the open ones and the memory.
/// What is typed from now on is for the chat that takes its place.
pub(crate) fn put_to_sleep(tx: &Tx, id: &str) {
    let press = crate::web::held::expect();
    let _ = tx.try_send(ShellEvent::LocalSessionClosed(id.to_owned()));
    let _ = tx.try_send(ShellEvent::HostRpc(
        "kamin:sessions:deactivate",
        vec![serde_json::json!(id)],
        None,
    ));
    let _ = tx.try_send(ShellEvent::Chosen(press));
}

/// The same for all chats without a pin: the one in front may be among them.
pub(crate) fn close_unpinned(tx: &Tx) {
    let press = crate::web::held::expect();
    let close = ShellEvent::HostRpc("kamin:sessions:closeUnpinned", vec![], None);
    let _ = tx.try_send(close);
    let _ = tx.try_send(ShellEvent::Chosen(press));
}

/// A tab and its overflow row perform the exact same operation.
pub(super) fn disconnect(
    session: &str,
    group: SharedString,
    tx: &Tx,
    p: &Palette,
    prefix: &'static str,
    on_hover: bool,
) -> AnyElement {
    let id = format!("{prefix}-{session}");
    let tx = tx.clone();
    let session = session.to_owned();
    let hover_bg = tint(rgba(p.text_primary), 0.14);
    let (quiet, bright) = (rgba(p.text_muted), rgba(p.text_primary));
    let own: SharedString = format!("chipact-{id}").into();
    let icon = crate::ui::icon::ui_icon(DISCONNECT, kamin_metrics::FS_SM)
        .text_color(quiet)
        .group_hover(own.clone(), move |s| s.text_color(bright));
    let button = div()
        .id(SharedString::from(id.clone()))
        .debug_selector(|| id.clone())
        .flex_shrink_0()
        .size(px(SIDE))
        .flex()
        .items_center()
        .justify_center()
        .rounded(px(CHAT_TILE_RADIUS))
        .group(own)
        // Reveal only the ink. Reclaiming a hidden button's width changes
        // the label or the neighbours on every focus and pointer change.
        .when(on_hover, |d| {
            d.invisible()
                .group_hover(group, |s| s.visible())
                .focus_visible(|s| s.visible())
        })
        .hover(move |s| s.bg(hover_bg))
        .tooltip(crate::ui::tooltip::tooltip("Disconnect (free from memory)"))
        .child(icon);
    // The chat goes when the mouse is released here: until then the person can
    // still move away. The tab below neither opens nor starts a drag.
    buttons::release(
        crate::ui::sessions::row::shortcut(button),
        &format!("chipact:{id}"),
        CHAT_TILE_RADIUS,
        p,
        move |_, _| put_to_sleep(&tx, &session),
    )
}
