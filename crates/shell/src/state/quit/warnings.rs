//! The same quit decision for the files, typed text and layout.
use crate::ui::modal::{Modal, ModalAction};
pub(super) fn save_warning(typed: bool) -> Modal {
    let (title, body) = if typed {
        (
            "Your typed text is not saved yet",
            "Closing now would lose text you typed. Keep the window open to finish saving or copy the text.",
        )
    } else {
        (
            "Session save not confirmed",
            "Recent layout or settings changes may be lost. Keep the window open and close it again to retry.",
        )
    };
    Modal {
        title: title.into(),
        body: body.into(),
        confirm_label: "Quit without saving".into(),
        cancel_label: Some("Keep open".into()),
        danger: true,
        prompt: None,
        placeholder: None,
        validate: None,
        action: ModalAction::QuitWithoutSaving,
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
        ..save_warning(false)
    })
}
