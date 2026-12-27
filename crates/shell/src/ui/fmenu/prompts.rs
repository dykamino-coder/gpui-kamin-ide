//! The tree key map and file menu share the confirmation and validation paths.
use crate::file_names::{base_name, file_name_error, is_reserved_name};
use crate::ui::modal::{Modal, ModalAction};

pub(crate) fn rename(path: String) -> Modal {
    Modal {
        title: "Rename".into(),
        body: "".into(),
        confirm_label: "OK".into(),
        danger: false,
        prompt: Some(base_name(&path)),
        placeholder: None,
        validate: Some(file_name_error),
        cancel_label: None,
        action: ModalAction::RenameFs { path },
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
        prompt: None,
        placeholder: None,
        validate: None,
        cancel_label: None,
        action,
    }
}
