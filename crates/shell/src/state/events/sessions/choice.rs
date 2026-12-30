//! A chat was chosen in the usual view, which has one page for all of them. The
//! tab, the head and the sidebar show it at once; the chat before stays on the
//! screen until the page has the new one, and gets nothing of what is typed.
use crate::host::webview_documents::CHAT_VIEW_ID;
use crate::root::RootView;
use std::time::Instant;

impl RootView {
    pub(crate) fn chat_comes(&mut self, chat: &str) {
        self.chat_cover = Some((Instant::now(), None));
        crate::web::held::begin(CHAT_VIEW_ID, chat);
        self.pending_keyboard_view = Some(CHAT_VIEW_ID.to_owned());
    }

    pub(super) fn chat_is_there(&mut self) {
        if let Some((_, there @ None)) = self.chat_cover.as_mut() {
            *there = Some(Instant::now());
            crate::web::held::release();
        }
    }

    /// It does not come, or it is shown elsewhere.
    pub(crate) fn chat_stays_away(&mut self) {
        self.chat_cover = None;
        crate::web::held::leave();
    }
}
