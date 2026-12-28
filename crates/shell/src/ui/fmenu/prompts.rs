//! The tree key map and file menu share the confirmation and validation paths.
use crate::file_names::{base_name, file_name_error, is_reserved_name};
use crate::ui::modal::{Modal, ModalAction};

/// `showPrompt` оригинала: кнопка «OK», плейсхолдер «name», проверка имени.
pub(crate) fn create(dir: String, folder: bool) -> Modal {
    Modal {
        title: if folder { "New Folder" } else { "New File" }.into(),
        prompt: Some(String::new()),
        placeholder: Some("name".into()),
        validate: Some(file_name_error),
        ..Modal::of(ModalAction::CreateEntry { dir, folder })
    }
}

pub(crate) fn rename(path: String) -> Modal {
    Modal {
        title: "Rename".into(),
        prompt: Some(base_name(&path)),
        validate: Some(file_name_error),
        ..Modal::of(ModalAction::RenameFs { path })
    }
}

pub(crate) fn delete(path: String, is_dir: bool, multi: Vec<String>) -> Modal {
    let n = multi.len();
    let (body, label, action) = if n > 1 {
        (
            format!("{n} items will be moved to the Recycle Bin (Ctrl+Z to undo)."),
            "Delete",
            ModalAction::DeleteFsMany { paths: multi },
        )
    } else {
        let name = base_name(&path);
        let action = ModalAction::DeleteFs { path, is_dir };
        if is_reserved_name(&name) {
            (
                format!(
                    "<b>{name}</b> is a reserved system name and can't go to the Recycle Bin. Delete it permanently?"
                ),
                "Delete permanently",
                action,
            )
        } else {
            (
                format!("Move <b>{name}</b> to the Recycle Bin?"),
                "Move to Recycle Bin",
                action,
            )
        }
    };
    Modal {
        title: "Delete".into(),
        body: body.into(),
        confirm_label: label.into(),
        danger: true,
        ..Modal::of(action)
    }
}
