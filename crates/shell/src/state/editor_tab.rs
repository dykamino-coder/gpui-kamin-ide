//! Таб редактора: файл, его буфер и признаки состояния.

use gpui::Entity;
use gpui_component::input::EditorState as CodeEditorState;

/// Таб редактора: файл + его code_editor-буфер.
pub struct EditorTab {
    pub path: String,
    pub(super) place: super::editor_names::Place,
    pub(crate) document_owner: String,
    pub(crate) ticket: u64,
    pub input: Entity<CodeEditorState>,
    /// Зеркало минимапы ЭТОГО таба (Zed: `minimap_editor` на редактор).
    pub minimap: Entity<CodeEditorState>,
    /// Буфер менялся после последней синхронизации зеркала.
    pub minimap_stale: bool,
    /// The size of a tab in the buffer and in everything drawn beside it.
    pub(crate) indent: gpui_component::input::TabSize,
    pub(crate) reload_error: Option<String>,
    pub dirty: bool,
    pub(crate) base: Option<crate::editor_file::Revision>,
    /// Подтверждение закрытия относится только к показанной версии буфера.
    pub(crate) edit_revision: u64,
    /// An extension edit is published before the queued input notification.
    pub(crate) reported_edit: Option<gpui_component::input::Rope>,
    /// EOL файла на момент открытия ("LF"|"CRLF") — статус-бар.
    pub eol: &'static str,
    /// Последняя активность таба — LRU-вытеснение при лимите 12.
    pub last_used: std::time::Instant,
    /// Pinned: всегда слева, LRU не выселяет.
    pub pinned: bool,
    pub(crate) _sub: gpui::Subscription,
}

impl EditorTab {
    pub(super) fn revision(&self) -> (gpui::EntityId, u64) {
        (self.input.entity_id(), self.edit_revision)
    }
}
