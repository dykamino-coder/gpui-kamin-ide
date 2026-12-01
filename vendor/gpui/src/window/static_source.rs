//! KaminIDE patch: the window side of `TaffyLayoutEngine::set_static_source`.

use super::*;

impl Window {
    /// Place out-of-flow `layout_id` at the static position read from in-flow `source.source`
    /// by its containing block's positioning pass, during layout: the bounds prepaint reads are
    /// final and the box adds its overflow to the containing block's scrollable overflow there.
    /// Call it in request_layout, after both nodes were requested.
    pub fn set_layout_static_source(&mut self, layout_id: LayoutId, source: Option<crate::StaticSource>) {
        let scale = self.scale_factor();
        self.layout_engine.as_mut().unwrap().set_static_source(layout_id, source, scale);
    }

    /// Whether the last layout placed `layout_id` at its static source.
    pub fn layout_static_source_applied(&self, layout_id: LayoutId) -> bool {
        self.layout_engine.as_ref().is_some_and(|engine| engine.static_source_applied(layout_id))
    }
}
