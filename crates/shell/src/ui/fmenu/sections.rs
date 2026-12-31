//! The rows of the file menu that are always there.

use crate::events::EdEvent;
use crate::events::ShellEvent;
pub(crate) use crate::ui::fmenu::contrib::contributed_items;
use crate::ui::fmenu::model::FileMenu;
use crate::ui::fmenu::prompts;
use crate::ui::popover::menu::Menu;
use gpui::AnyElement;
use smol::channel::Sender;

/// Creating (in a folder), the clipboard, renaming and removal (not of the root),
/// paths. Several chosen files are cut, copied and removed together.
pub(crate) fn builtin_items(
    list: Menu,
    tx: &Sender<ShellEvent>,
    menu: &FileMenu,
) -> Vec<AnyElement> {
    let path = &menu.path;
    let close = || ShellEvent::Ed(EdEvent::CloseFileMenu);
    // Sends the events in order when it is chosen.
    let act = |events: Vec<ShellEvent>| {
        let tx = tx.clone();
        move |_: &mut gpui::Window, _: &mut gpui::App| {
            for event in &events {
                let _ = tx.try_send(event.clone());
            }
        }
    };
    let row = |id: &'static str, icon: &str, label: &'static str, events: Vec<ShellEvent>| {
        list.item(id, label).icon(icon).click(act(events))
    };
    let modal = |modal| vec![close(), ShellEvent::OpenModal(modal)];
    let edit = |event: EdEvent| vec![ShellEvent::Ed(event), close()];
    let mut rows = Vec::new();
    if menu.is_dir {
        let create = |folder| modal(prompts::create(path.clone(), folder));
        rows.push(row("fm-newfile", "file-plus", "New File…", create(false)));
        rows.push(row(
            "fm-newfolder",
            "folder-plus",
            "New Folder…",
            create(true),
        ));
        rows.push(list.rule());
    }
    let chosen = if menu.multi.len() > 1 {
        menu.multi.clone()
    } else {
        vec![path.clone()]
    };
    if !menu.is_root {
        let cut = edit(EdEvent::FsCut(chosen.clone()));
        rows.push(row("fm-cut", "scissors", "Cut", cut));
    }
    let copy = edit(EdEvent::FsCopy(chosen));
    rows.push(row("fm-copy", "copy", "Copy", copy));
    let paste = edit(EdEvent::FsPaste(folder_of(menu)));
    rows.push(row("fm-paste", "clipboard-paste", "Paste", paste));
    rows.push(list.rule());
    if !menu.is_root {
        let rename = modal(prompts::rename(path.clone()));
        rows.push(row("fm-rename", "pencil", "Rename…", rename));
        let label = match menu.multi.len() {
            0 | 1 => "Delete".to_owned(),
            count => format!("Delete {count} items"),
        };
        let delete = prompts::delete(path.clone(), menu.is_dir, menu.multi.clone());
        let item = list.item("fm-delete", label).red().icon("trash-2");
        rows.push(item.click(act(modal(delete))));
        rows.push(list.rule());
    }
    let whole = edit(EdEvent::CopyToClipboard(path.clone()));
    rows.push(row("fm-copypath", "link", "Copy Path", whole));
    let relative = edit(EdEvent::CopyRelativePath(path.clone()));
    rows.push(row("fm-copyrel", "route", "Copy Relative Path", relative));
    rows
}

/// Where a paste goes: the folder itself or the one the file is in.
fn folder_of(menu: &FileMenu) -> String {
    let parent = std::path::Path::new(&menu.path)
        .parent()
        .filter(|_| !menu.is_dir);
    parent.map_or_else(|| menu.path.clone(), |d| d.to_string_lossy().into_owned())
}
