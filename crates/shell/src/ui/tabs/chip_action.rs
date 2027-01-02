//! The button at the right end of a session tab.

use crate::colors::{rgba, tint};
use crate::host_link::ShellEvent;
use crate::ui::ds::buttons;
use crate::ui::session_tabs::Tx;
use gpui::prelude::*;
use gpui::{AnyElement, SharedString, div, px};
use kamin_metrics::controls::CHAT_TILE_RADIUS;
use kamin_model::Session;
use kamin_theme::Palette;

/// The side of the button and the gap before it.
pub(super) const SIDE: f32 = 22.0;
pub(super) const GAP: f32 = 9.0;
/// Extra width charged to each tab, regardless of focus.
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

/// A chat stays among the tabs by its pin alone once it sleeps.
pub(super) fn set_pinned(tx: &Tx, id: &str, pinned: bool) {
    let _ = tx.try_send(ShellEvent::LocalSessionPinned(id.to_owned(), pinned));
    let _ = tx.try_send(ShellEvent::HostRpc(
        "kamin:sessions:setPinned",
        vec![serde_json::json!(id), serde_json::json!(pinned)],
        None,
    ));
}

/// The sign tells what becomes of the tab: a plug leaves it asleep in its
/// place, a cross takes it away.
pub(super) fn sign(s: &Session) -> (&'static str, &'static str) {
    match (s.pinned, s.open) {
        (true, true) => ("unplug", "Disconnect (the pinned tab stays)"),
        (true, false) => ("x", "Unpin and close the tab"),
        (false, _) => ("x", "Close the tab (free from memory)"),
    }
}

/// A tab and its overflow row perform the exact same operation.
pub(super) fn close(
    s: &Session,
    group: SharedString,
    tx: &Tx,
    p: &Palette,
    prefix: &'static str,
    on_hover: bool,
) -> AnyElement {
    let id = format!("{prefix}-{}", s.id);
    let (tx, session, open) = (tx.clone(), s.id.clone(), s.open);
    let (icon, tip) = sign(s);
    let hover_bg = tint(rgba(p.text_primary), 0.14);
    let (quiet, bright) = (rgba(p.text_muted), rgba(p.text_primary));
    let own: SharedString = format!("chipact-{id}").into();
    let icon = crate::ui::icon::ui_icon(icon, kamin_metrics::FS_SM)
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
        .tooltip(crate::ui::tooltip::tooltip(tip))
        .child(icon);
    // The chat goes when the mouse is released here: until then the person can
    // still move away. The tab below neither opens nor starts a drag.
    let button = crate::ui::sessions::row::shortcut(button);
    let key = format!("chipact:{id}");
    if open {
        return buttons::release(button, &key, CHAT_TILE_RADIUS, p, move |_, _| {
            put_to_sleep(&tx, &session)
        });
    }
    // It stands where the plug was: a double click there must not cost the pin.
    buttons::first_release(button, &key, CHAT_TILE_RADIUS, p, move |_, _| {
        set_pinned(&tx, &session, false)
    })
}
