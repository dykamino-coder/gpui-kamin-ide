//! A chat was chosen in the usual view, which has one page for all of them. The
//! tab, the head and the sidebar show it at once; the chat before stays on the
//! screen until the page has the new one, and gets nothing of what is typed.
use crate::host::webview_documents::{CHAT_VIEW_ID, chat_view_of};
use crate::root::RootView;
use crate::web::held;
use gpui::{Context, Window};
use std::time::Instant;

impl RootView {
    pub(crate) fn chat_comes(&mut self, chat: &str) {
        self.chat_cover = Some((Instant::now(), None));
        held::begin(CHAT_VIEW_ID, chat);
        self.pending_keyboard_view = Some(CHAT_VIEW_ID.to_owned());
    }

    pub(super) fn chat_is_there(&mut self) {
        if let Some((_, there @ None)) = self.chat_cover.as_mut() {
            *there = Some(Instant::now());
        }
    }

    /// The page is starting and shows no chat yet.
    pub(super) fn keys_wait_for(&self, chat: &str) {
        held::begin(CHAT_VIEW_ID, chat);
    }

    /// The active chat has become another one without a choice here: a new chat,
    /// one that was closed, an answer of the host. What is typed from now on is
    /// for the chat the person sees named.
    pub(super) fn keys_follow(&mut self, before: Option<&str>, cx: &mut Context<Self>) {
        let snap = self.sessions.as_ref();
        let now = snap.and_then(|snap| snap.active_session_id.clone());
        if now.as_deref() == before {
            return;
        }
        self.chat_cover = None;
        self.cover_target = None;
        self.reset_cover_retry();
        match now {
            // Each chat has a page of its own there: only what waits follows.
            Some(chat) if self.zen_shown() => {
                if held::waits() {
                    self.zen_front(&chat);
                }
            }
            Some(chat) => {
                held::follow(CHAT_VIEW_ID, &chat);
                self.chat_cover = Some((Instant::now(), None));
                self.cover_target = Some(chat);
                self.cover_expect_fresh = false;
                self.schedule_loader_tick(cx);
                self.watch_chat_cover(cx);
            }
            None => held::leave(),
        }
        self.ask_for_chat();
    }

    /// The active chat is chosen: its page may not be there yet.
    pub(super) fn chat_again(&mut self, first: bool, chat: &str) {
        if first {
            self.keys_wait_for(chat);
        }
        if held::waits() {
            self.pending_keyboard_view = Some(CHAT_VIEW_ID.to_owned());
        }
    }

    /// The chats are known: what was typed since the start is for the open one.
    pub(super) fn first_chat_takes_keys(&mut self) {
        let snap = self.sessions.as_ref();
        if let Some(chat) = snap.and_then(|snap| snap.active_session_id.as_ref()) {
            if self.zen_shown() {
                held::begin(&chat_view_of(chat), chat);
            } else {
                self.keys_wait_for(chat);
                self.ask_for_chat();
                self.session_select.opening = true;
            }
        } else {
            let number = held::await_recipient();
            held::first();
            self.accept_recipient(number, None);
            return;
        }
        held::first();
    }

    /// The program has started and nobody has pressed anything: the person types
    /// into the open chat as soon as its page is there. If the keyboard went to
    /// something else meanwhile, it stays there.
    pub(crate) fn open_chat_takes_keys(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.session_select.opening {
            let free = self.focus_handle.is_focused(window) && !self.zen_shown();
            let waits = free && !crate::web::focus_mounted_view(CHAT_VIEW_ID, window, cx);
            if free && !waits {
                held::has_keyboard(CHAT_VIEW_ID);
            }
            self.session_select.opening = waits;
        }
    }

    /// What is typed waits for the chat until the page answers for it.
    pub(crate) fn ask_for_chat(&self) {
        if self.session_select.idle() && !matches!(self.chat_cover, Some((_, None))) {
            held::ask();
        }
    }

    /// It does not come. The page may be on its way to it still.
    pub(super) fn chat_before_again(&mut self, cx: &mut Context<Self>) {
        self.chat_stays_away();
        self.keys_follow(None, cx);
    }

    /// It does not come, or it is shown elsewhere.
    pub(crate) fn chat_stays_away(&mut self) {
        self.chat_cover = None;
        held::leave();
    }
}

#[cfg(test)]
#[path = "choice_tests.rs"]
mod tests;
