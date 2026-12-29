//! Вопросы списка сессий перед необратимым действием.

use crate::ui::modal::{Modal, ModalAction};

pub(super) fn delete_project(id: String, name: &str, count: usize) -> Modal {
    // Пустой проект — ОТДЕЛЬНЫЙ текст без «This cannot be undone»
    // (`sessions-ui.ts:28`)
    let body = if count == 0 {
        format!("Empty project “{name}” will be removed.")
    } else {
        format!(
            "Project “{name}” and its {count} session{} will be removed. This cannot be undone.",
            if count == 1 { "" } else { "s" }
        )
    };
    Modal {
        title: "Delete project?".into(),
        body: body.into(),
        confirm_label: "Delete".into(),
        danger: true,
        ..Modal::of(ModalAction::DeleteProject(id))
    }
}
