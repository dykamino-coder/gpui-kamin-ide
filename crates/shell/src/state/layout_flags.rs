//! Применение и сохранение флагов видимости окна.

impl crate::state::model::RootView {
    pub(crate) fn apply_layout_flags(&mut self, keys: &[&str], value: bool) {
        let patch = crate::layout_visibility::set_flags(&mut self.layout, keys, value);
        self.persist_layout_patch(patch);
    }

    pub(crate) fn persist_layout_patch(&mut self, patch: Option<serde_json::Value>) {
        if let Some(patch) = patch {
            crate::layout_store::save_patch(patch);
            self.persist_active_session_layout();
        }
    }
}
