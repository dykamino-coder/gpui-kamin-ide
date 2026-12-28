//! The menu behind "Open In".

use crate::events::EdEvent;
use crate::events::ShellEvent;
use crate::ui::fmenu::model::FileMenu;
use crate::ui::popover::menu::Menu;
use crate::ui::popover::place::Place;
use crate::ui::popover::sheet::Sheet;
use smol::channel::Sender;

/// The row of the first menu this one stands beside.
pub(crate) const ROW: &str = "file-menu-openin-row";

pub(crate) fn open_in(menu: &FileMenu, tx: &Sender<ShellEvent>) -> Sheet {
    let list = Menu::new("file-submenu");
    let closes = {
        let tx = tx.clone();
        move || {
            let _ = tx.try_send(ShellEvent::Ed(EdEvent::CloseFileMenu));
        }
    };
    let reveal = list
        .item("fm-oi-reveal", "Reveal in File Explorer")
        .icon("folder-open")
        .click({
            let (tx, path, closes) = (tx.clone(), menu.path.clone(), closes.clone());
            move |_, _| {
                crate::os_open::reveal_from(path.clone(), &tx);
                closes();
            }
        });
    let path = menu.path.clone();
    let second = if menu.is_dir {
        let tx = tx.clone();
        list.item("fm-oi-terminal", "Open in Terminal")
            .icon("terminal")
            .click(move |_, _| {
                let _ = tx.try_send(ShellEvent::Ed(EdEvent::OpenInTerminal(path.clone())));
                closes();
            })
    } else {
        list.item("fm-oi-assoc", "Open in Associated Application")
            .icon("app-window")
            .click(move |_, _| {
                // Not through `cmd`: an `&` in a path would begin a new command.
                let _ = open::that_detached(path.replace('/', "\\"));
                closes();
            })
    };
    list.sheet(Place::cascade(ROW), 200.0, [reveal, second])
}
