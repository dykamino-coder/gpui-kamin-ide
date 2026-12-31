//! What the "+" of the top bar offers.
use crate::host_link::ShellEvent;
use crate::ui::popover::menu::Menu;
use crate::ui::popover::place::Place;
use gpui::prelude::*;

pub(crate) fn new_session_menu(
    x: f32,
    y: f32,
    tx: &smol::channel::Sender<ShellEvent>,
) -> gpui::AnyElement {
    let list = Menu::new("new-session-menu");
    let rows = [
        (
            "ns-folder",
            "folder-open",
            "New session (folder…)",
            ShellEvent::NewSessionInFolderPrompt,
        ),
        (
            "ns-empty",
            "message-square",
            "No folder session",
            ShellEvent::NewEmptySession,
        ),
    ];
    let rows = rows.map(|(id, icon, label, event)| {
        let tx = tx.clone();
        list.item(id, label).icon(icon).press(move |_, _| {
            let _ = tx.try_send(event.clone());
        })
    });
    let place = Place::below("new-session", [x - 8.0, y, 24.0, 12.0]);
    list.sheet(place, 220.0, rows).into_any_element()
}
