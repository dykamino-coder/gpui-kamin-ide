//! A chat was chosen in the usual view, which has one page for all of them. The
//! tab, the head and the sidebar show it at once; the chat before stays on the
//! screen until the page has the new one, and gets nothing of what is typed.
use crate::host::webview_documents::CHAT_VIEW_ID;
use crate::root::RootView;
use gpui::{Context, Window};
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
        }
    }

    /// The page is starting and shows no chat yet.
    pub(super) fn keys_wait_for(&self, chat: &str) {
        crate::web::held::begin(CHAT_VIEW_ID, chat);
    }

    /// The active chat is chosen: its page may not be there yet.
    pub(super) fn chat_again(&mut self, first: bool, chat: &str) {
        if first {
            self.keys_wait_for(chat);
        }
        if crate::web::held::waits() {
            self.pending_keyboard_view = Some(CHAT_VIEW_ID.to_owned());
        }
    }

    pub(super) fn keys_wait_for_active(&mut self) {
        let snap = self.sessions.as_ref();
        if let Some(chat) = snap.and_then(|snap| snap.active_session_id.as_ref()) {
            self.keys_wait_for(chat);
            self.ask_for_chat();
            self.session_select.opening = true;
        }
    }

    /// The program has started and nobody has pressed anything: the person types
    /// into the open chat as soon as its page is there. If the keyboard went to
    /// something else meanwhile, it stays there.
    pub(crate) fn open_chat_takes_keys(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.session_select.opening {
            let free = self.focus_handle.is_focused(window) && !self.zen_shown();
            let waits = free && !crate::web::focus_mounted_view(CHAT_VIEW_ID, window, cx);
            self.session_select.opening = waits;
        }
    }

    /// What is typed waits for the chat until the page answers for it.
    pub(crate) fn ask_for_chat(&self) {
        if self.session_select.idle() {
            crate::host::session_select::ask_page();
        }
    }

    /// It does not come, or it is shown elsewhere.
    pub(crate) fn chat_stays_away(&mut self) {
        self.chat_cover = None;
        crate::web::held::leave();
    }
}
