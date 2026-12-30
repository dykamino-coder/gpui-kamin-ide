//! A press on a chat in the strip or in the sidebar.

use crate::host::webview_documents::{CHAT_VIEW_ID, chat_view_of};
use crate::host_link::ShellEvent;
use crate::web::{focus_mounted_view, held};
use gpui::{App, Window};
use smol::channel::Sender;

/// What is typed from now on belongs to this chat, although the choice is
/// handled a moment later: the keyboard goes to the page of the chats at once,
/// and the keys wait for the choice (`web/focus/held.rs`).
pub(crate) fn choose(
    tx: &Sender<ShellEvent>,
    id: &str,
    event: ShellEvent,
    window: &mut Window,
    cx: &mut App,
) {
    let press = held::expect();
    // In the Zen mode the chat has a page of its own.
    if !focus_mounted_view(&chat_view_of(id), window, cx) {
        focus_mounted_view(CHAT_VIEW_ID, window, cx);
    }
    let _ = tx.try_send(event);
    let _ = tx.try_send(ShellEvent::Chosen(press));
}
