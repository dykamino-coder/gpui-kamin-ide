//! Секции файлового меню: встроенные пункты и вклады расширений.

use crate::events::EdEvent;
use crate::events::ShellEvent;
use crate::file_names::file_name_error;
pub(crate) use crate::ui::fmenu::contrib::contributed_items;
use crate::ui::fmenu::items::{
    FA_COPY, FA_CUT, FA_LINK, FA_NEW_FILE, FA_NEW_FOLDER, FA_PASTE, FA_PEN, FA_ROUTE, FA_TRASH,
    divider, item, item_owned,
};
use crate::ui::fmenu::model::FileMenu;
use crate::ui::fmenu::prompts;
use crate::ui::modal::{Modal, ModalAction};
use gpui::prelude::*;
use kamin_theme::Palette;
use smol::channel::Sender;

/// Встроенные пункты: New, буфер, переименование, удаление, пути.
pub(crate) fn builtin_items(
    mut rest: gpui::Stateful<gpui::Div>,
    p: &Palette,
    tx: &Sender<ShellEvent>,
    path: &str,
    is_dir: bool,
    paste_dir: String,
    menu: &FileMenu,
) -> gpui::Stateful<gpui::Div> {
    // ── New (только папка)
    if is_dir {
        let dir_nf = path.to_string();
        let dir_nd = path.to_string();
        rest = rest
            .child(item("fm-newfile", FA_NEW_FILE, "New File…", false, p, {
                let tx = tx.clone();
                move || {
                    let _ = tx.try_send(ShellEvent::Ed(EdEvent::CloseFileMenu));
                    let _ = tx.try_send(ShellEvent::OpenModal(Modal {
                        title: "New File".into(),
                        body: "".into(),
                        // `showPrompt` оригинала: кнопка всегда «OK»,
                        // плейсхолдер «name», валидатор — `nameError`
                        confirm_label: "OK".into(),
                        danger: false,
                        prompt: Some(String::new()),
                        placeholder: Some("name".into()),
                        validate: Some(file_name_error),
                        cancel_label: None,
                        action: ModalAction::CreateEntry {
                            dir: dir_nf.clone(),
                            folder: false,
                        },
                    }));
                }
            }))
            .child(item(
                "fm-newfolder",
                FA_NEW_FOLDER,
                "New Folder…",
                false,
                p,
                {
                    let tx = tx.clone();
                    move || {
                        let _ = tx.try_send(ShellEvent::Ed(EdEvent::CloseFileMenu));
                        let _ = tx.try_send(ShellEvent::OpenModal(Modal {
                            title: "New Folder".into(),
                            body: "".into(),
                            confirm_label: "OK".into(),
                            danger: false,
                            prompt: Some(String::new()),
                            placeholder: Some("name".into()),
                            validate: Some(file_name_error),
                            cancel_label: None,
                            action: ModalAction::CreateEntry {
                                dir: dir_nd.clone(),
                                folder: true,
                            },
                        }));
                    }
                },
            ))
            .child(divider(p));
    }

    // ── Clipboard (мультиселект → операция над всем выбором)
    let clip_paths: Vec<String> = if menu.multi.len() > 1 {
        menu.multi.clone()
    } else {
        vec![path.to_string()]
    };
    if !menu.is_root {
        rest = rest.child(item("fm-cut", FA_CUT, "Cut", false, p, {
            let tx = tx.clone();
            let paths = clip_paths.clone();
            move || {
                let _ = tx.try_send(ShellEvent::Ed(EdEvent::FsCut(paths.clone())));
                let _ = tx.try_send(ShellEvent::Ed(EdEvent::CloseFileMenu));
            }
        }));
    }
    rest = rest
        .child(item("fm-copy", FA_COPY, "Copy", false, p, {
            let tx = tx.clone();
            let paths = clip_paths;
            move || {
                let _ = tx.try_send(ShellEvent::Ed(EdEvent::FsCopy(paths.clone())));
                let _ = tx.try_send(ShellEvent::Ed(EdEvent::CloseFileMenu));
            }
        }))
        .child(item("fm-paste", FA_PASTE, "Paste", false, p, {
            let tx = tx.clone();
            move || {
                let _ = tx.try_send(ShellEvent::Ed(EdEvent::FsPaste(paste_dir.clone())));
                let _ = tx.try_send(ShellEvent::Ed(EdEvent::CloseFileMenu));
            }
        }))
        .child(divider(p));

    // ── Modify
    if !menu.is_root {
        let multi = menu.multi.clone();
        let label = if multi.len() > 1 {
            format!("Delete {} items", multi.len())
        } else {
            "Delete".to_owned()
        };
        rest = rest
            .child(item("fm-rename", FA_PEN, "Rename…", false, p, {
                let tx = tx.clone();
                let path = path.to_string();
                move || {
                    let _ = tx.try_send(ShellEvent::Ed(EdEvent::CloseFileMenu));
                    let _ = tx.try_send(ShellEvent::OpenModal(prompts::rename(path.clone())));
                }
            }))
            .child(item_owned("fm-delete", FA_TRASH, label, true, p, {
                let tx = tx.clone();
                let path = path.to_string();
                move || {
                    let _ = tx.try_send(ShellEvent::Ed(EdEvent::CloseFileMenu));
                    let prompt = prompts::delete(path.clone(), is_dir, multi.clone());
                    let _ = tx.try_send(ShellEvent::OpenModal(prompt));
                }
            }))
            .child(divider(p));
    }

    // ── Copy path
    rest = rest
        .child(item("fm-copypath", FA_LINK, "Copy Path", false, p, {
            let tx = tx.clone();
            let path = path.to_string();
            move || {
                let _ = tx.try_send(ShellEvent::Ed(EdEvent::CopyToClipboard(path.clone())));
                let _ = tx.try_send(ShellEvent::Ed(EdEvent::CloseFileMenu));
            }
        }))
        .child(item(
            "fm-copyrel",
            FA_ROUTE,
            "Copy Relative Path",
            false,
            p,
            {
                let tx = tx.clone();
                let path = path.to_string();
                move || {
                    let _ = tx.try_send(ShellEvent::Ed(EdEvent::CopyRelativePath(path.clone())));
                    let _ = tx.try_send(ShellEvent::Ed(EdEvent::CloseFileMenu));
                }
            },
        ));
    rest
}
