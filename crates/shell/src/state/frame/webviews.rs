//! HTML принадлежит логическому id, а не видимости панели. Версии диска
//! принимает host; кадр UI только публикует уже принятые документы.

use crate::state::model::RootView;
use gpui::{Context, Window};

impl RootView {
    pub(crate) fn frame_webviews(&mut self, _window: &mut Window, _cx: &mut Context<Self>) {
        for (id, html) in self.pending_html.drain() {
            if !crate::host::webview_owner::active(&id) {
                continue;
            }
            crate::host::webview_documents::stage_html(&id, html);
            let id = crate::host::webview_owner::view_id(&id);
            if self.cz.customize_contrib.as_deref() == Some(id.as_str()) {
                self.cz.cz_nav_done = Some(id);
            }
        }
    }
}
