//! Confirmation text for the two distinct reasons to keep the window open.
use crate::ui::modal::{Modal, ModalAction};
pub(super) fn save_warning() -> Modal {
    Modal {
        title: "Session save not confirmed".into(),
        body: "Recent layout or settings changes may be lost. Keep the window open and close it again to retry.".into(),
        confirm_label: "Quit without saving".into(),
        cancel_label: Some("Keep open".into()),
        danger: true, prompt: None, placeholder: None, validate: None,
        action: ModalAction::QuitWithoutSaving,
    }
}

/// `chats`: the names of those whose typed text is not in a draft yet.
pub(super) fn typed_warning(chats: &[String]) -> Modal {
    let Some(first) = chats.first() else {
        return save_warning();
    };
    let of = match (chats.len(), first.as_str()) {
        (1, "") => "a chat".to_owned(),
        (1, name) => format!("“{name}”"),
        (count, _) => format!("{count} chats"),
    };
    if crate::web::held::preview().is_some() {
        return Modal {
            title: "Your typed text is not saved yet".into(),
            body: "Closing now would lose text you typed. Keep the window open and copy the text from the notice.".into(),
            ..save_warning()
        };
    }
    let body = format!(
        "What you typed for {of} is not in its draft yet and would be lost. Keep the window open and close it again to retry."
    );
    Modal {
        title: "Your typed text is not saved yet".into(),
        body: body.into(),
        ..save_warning()
    }
}

pub(super) fn unsaved_warning(paths: &[&str]) -> Option<Modal> {
    let first = crate::file_names::basename_of(paths.first()?);
    let body = match paths.len() {
        1 => format!("“{first}” has unsaved changes. They will be lost."),
        count => {
            format!("{count} files, including “{first}”, have unsaved changes. They will be lost.")
        }
    };
    Some(Modal {
        title: "Quit without saving your edits?".into(),
        body: body.into(),
        confirm_label: "Discard and quit".into(),
        cancel_label: Some("Keep editing".into()),
        action: ModalAction::DiscardAndQuit(Default::default()),
        ..save_warning()
    })
}
