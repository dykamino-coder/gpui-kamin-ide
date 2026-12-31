//! Модель модалки: данные и действия.

use gpui::SharedString;

/// Что показывает модалка: подтверждение или prompt (с текстовым полем).
#[derive(Clone)]
pub struct Modal {
    pub title: SharedString,
    pub body: SharedString,
    pub confirm_label: SharedString,
    pub danger: bool,
    /// Some(seed) → prompt-режим: инпут (создаёт overlay-окно), значение
    /// уезжает в ConfirmModalInput.
    pub prompt: Option<String>,
    /// Подпись кнопки отмены (`cancelLabel`; по умолчанию «Cancel»).
    pub cancel_label: Option<SharedString>,
    /// Подсказка инпута prompt-режима (`PromptModal placeholder`).
    pub placeholder: Option<SharedString>,
    /// Валидатор значения (`validate` оригинала): Some(текст) → строка ошибки
    /// под полем и заблокированный OK. Гоняется на каждый ввод.
    pub validate: Option<fn(&str) -> Option<&'static str>>,
    pub action: ModalAction,
}

impl Modal {
    /// Пустая модалка с этим действием: вызывающий задаёт только своё.
    pub(crate) fn of(action: ModalAction) -> Self {
        Self {
            title: SharedString::default(),
            body: SharedString::default(),
            confirm_label: "OK".into(),
            danger: false,
            prompt: None,
            cancel_label: None,
            placeholder: None,
            validate: None,
            action,
        }
    }

    pub(crate) fn default_button(&self) -> &'static str {
        match self.action {
            ModalAction::WorkspaceEdit(..)
            | ModalAction::QuitWithoutSaving
            | ModalAction::DiscardAndQuit(_)
            | ModalAction::DiscardOrphan(..)
            | ModalAction::DiscardEditorTabs(_)
            | ModalAction::TerminalPaste(..)
            | ModalAction::OverwriteEditor { .. } => "modal-cancel",
            _ => "modal-confirm",
        }
    }
}

/// Что сделать при подтверждении (маршрутизируется в RootView::run_modal_action).
#[derive(Clone, PartialEq)]
pub enum ModalAction {
    /// Демо-модалка Design-панели — подтверждение без побочных эффектов.
    Noop,
    WorkspaceEdit(u64, std::sync::Arc<super::modal::workspace::Question>),
    TerminalPaste(u64, std::sync::Arc<str>),
    QuitWithoutSaving,
    /// Выйти, отбросив несохранённые правки редактора.
    DiscardAndQuit(std::sync::Arc<[(gpui::EntityId, u64)]>),
    RecoverOwner(String),
    DiscardOrphan(String, u64),
    /// Снести старый Electron-Bridge (реимпорт сессий → uninstall).
    RemoveLegacyBridge,
    DiscardEditorTabs(std::sync::Arc<[(gpui::EntityId, u64)]>),
    OverwriteEditor {
        editor: (gpui::EntityId, u64),
        disk: Option<crate::editor_file::Revision>,
    },
    DeleteSession(String),
    CloseUnpinned,
    /// Новое имя — из prompt-инпута.
    RenameSession(String),
    DeleteProject(String),
    /// Создать файл/папку в dir (имя — из prompt-инпута).
    CreateEntry {
        dir: String,
        folder: bool,
    },
    /// Переименовать файл/папку (новое имя — из prompt-инпута).
    RenameFs {
        path: String,
    },
    /// Удалить файл/папку с диска.
    DeleteFs {
        path: String,
        is_dir: bool,
    },
    /// Сохранить текущий layout как пресет (имя — из prompt-инпута).
    SaveLayoutPreset,
    /// Переименовать пресет (новое имя — из prompt-инпута).
    RenamePreset {
        old: String,
    },
    DeletePreset(String),
    /// Записать текущую раскладку поверх сохранённой.
    OverwritePreset(String),
    /// Удалить НЕСКОЛЬКО путей (мультиселект дерева) — все в корзину.
    UninstallExtension(String),
    DeleteFsMany {
        paths: Vec<String>,
    },
}
