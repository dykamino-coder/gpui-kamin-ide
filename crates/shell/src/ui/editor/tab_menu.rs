//! The menu of a file tab: closing, and the way to the menu of the file itself.

use crate::events::EdEvent;
use crate::host_link::ShellEvent;
use crate::ui::popover::menu::Menu;
use crate::ui::popover::place::Place;
use gpui::{AnyElement, prelude::*};
use smol::channel::Sender;

pub struct EditorTabMenu {
    pub index: usize,
    pub path: String,
    pub x: f32,
    pub y: f32,
    pub pinned: bool,
}

pub fn editor_tab_menu(menu: &EditorTabMenu, tx: &Sender<ShellEvent>) -> AnyElement {
    let list = Menu::new("editor-tab-menu");
    let i = menu.index;
    let pin = if menu.pinned { "Unpin Tab" } else { "Pin Tab" };
    let of_tab = [
        ("etm-pin", pin, EdEvent::TogglePinEditorTab(i)),
        ("etm-close", "Close", EdEvent::CloseEditorTab(i)),
        (
            "etm-others",
            "Close Others",
            EdEvent::CloseOtherEditorTabs(i),
        ),
        (
            "etm-right",
            "Close to the Right",
            EdEvent::CloseEditorTabsRight(i),
        ),
        ("etm-all", "Close All", EdEvent::CloseAllEditorTabs),
    ];
    let mut rows: Vec<_> = (of_tab.into_iter())
        .map(|(id, label, event)| {
            let tx = tx.clone();
            list.item(id, label).press(move |_, _| {
                let _ = tx.try_send(ShellEvent::Ed(event.clone()));
                let _ = tx.try_send(ShellEvent::Ed(EdEvent::CloseEditorTabMenu));
            })
        })
        .collect();
    rows.push(list.rule());
    let (tx, path, x, y) = (tx.clone(), menu.path.clone(), menu.x, menu.y);
    rows.push(list.item("etm-file", "File actions…").press(move |_, _| {
        let _ = tx.try_send(ShellEvent::Ed(EdEvent::CloseEditorTabMenu));
        let open = EdEvent::OpenFileMenu(path.clone(), false, x, y);
        let _ = tx.try_send(ShellEvent::Ed(open));
    }));
    let place = Place::pointer(menu.x, menu.y);
    list.sheet(place, 200.0, rows).into_any_element()
}
